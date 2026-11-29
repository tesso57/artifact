import { chmodSync, fstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it, vi } from "vitest";
import { nodeTsFlags } from "../../../shared/node.ts";
import { PROTOCOL_VERSION } from "../../../shared/protocol.ts";
import { compatible, DaemonClient } from "./client.ts";
import { registerArtifactWrite } from "../../artifact/adapter/write.ts";

describe("DaemonClient", () => {
	it.skipIf(process.platform === "win32")("reports a spawn error instead of crashing when Node disappears after validation", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-spawn-error-"));
		try {
			const binary = join(dir, "node-once");
			writeFileSync(binary, '#!/bin/sh\n/bin/rm "$0"\nprintf "26.0.0\\n"\n');
			chmodSync(binary, 0o755);
			const moduleUrl = pathToFileURL(resolve("extension/lib/daemon/client.ts")).href;
			const script = `import { DaemonClient } from ${JSON.stringify(moduleUrl)}; try { await new DaemonClient().ensure(); process.exitCode = 2; } catch (error) { console.log("caught:", error.message); }`;
			const child = spawnSync(process.execPath, [...nodeTsFlags(process.execPath), "--input-type=module", "-e", script], {
				env: { ...process.env, PI_ARTIFACTS_STATE: join(dir, "state"), PI_ARTIFACTS_NODE: binary }, encoding: "utf8", timeout: 8000,
			});
			expect(child.status, child.stderr).toBe(0);
			expect(child.stdout).toMatch(/caught:.*(start|spawn)/i);
		} finally { rmSync(dir, { recursive: true, force: true }); }
	}, 15_000);
	it.skipIf(process.platform === "win32")("closes the log descriptor when the configured Node binary cannot start", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-state-"));
		process.env.PI_ARTIFACTS_STATE = dir;
		process.env.PI_ARTIFACTS_NODE = join(dir, "missing-node");
		try {
			await expect(new DaemonClient().ensure()).rejects.toThrow(/Cannot run/);
			const log = statSync(join(dir, "viewer.log"));
			const fdDir = process.platform === "linux" ? "/proc/self/fd" : "/dev/fd";
			const openLogs = readdirSync(fdDir).filter((name) => {
				try { const fd = fstatSync(Number(name)); return fd.dev === log.dev && fd.ino === log.ino; }
				catch { return false; }
			});
			expect(openLogs).toEqual([]);
		} finally {
			delete process.env.PI_ARTIFACTS_STATE;
			delete process.env.PI_ARTIFACTS_NODE;
			rmSync(dir, { recursive: true, force: true });
		}
	});
	it("background calls never start a viewer", async () => {
		process.env.PI_ARTIFACTS_STATE = mkdtempSync(join(tmpdir(), "pi-state-"));
		try {
			const client = new DaemonClient();
			expect(await client.running()).toBe(false);
			await expect(client.api("/sessions/register", {}, { start: false })).rejects.toThrow(/not running/);
		} finally {
			delete process.env.PI_ARTIFACTS_STATE;
		}
	});
});

describe("daemon compatibility", () => {
	const ours = (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version;

	it("requires a mismatched viewer to be stopped explicitly", async () => {
		const state = mkdtempSync(join(tmpdir(), "pi-version-test-"));
		const health = { protocol: PROTOCOL_VERSION - 1, version: ours };
		const requests: (string | undefined)[] = [];
		const server = createServer((req, res) => {
			requests.push(req.url);
			res.setHeader("content-type", "application/json");
			res.end(JSON.stringify(req.url === "/__pi/api/health" ? health : {}));
		});
		await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
		const port = (server.address() as AddressInfo).port;
		process.env.PI_ARTIFACTS_STATE = state;
		const viewer = { ...health, pid: 1, port, url: `http://127.0.0.1:${port}`, secret: "secret", startedAt: 0 };
		writeFileSync(join(state, "viewer.json"), JSON.stringify(viewer));
		try {
			const client = new DaemonClient();
			const spawn = vi.spyOn(client as unknown as { spawn: () => Promise<typeof viewer> }, "spawn").mockResolvedValue(viewer);
			await expect(client.ensure()).rejects.toThrow(/Stop it with \/artifacts stop/);
			await expect(client.api("/sessions/register", {}, { start: false })).rejects.toThrow(/not running/);
			expect(spawn).not.toHaveBeenCalled();
			expect(requests).toEqual(["/__pi/api/health"]);
			await client.api("/shutdown", {}, { start: false });
			expect(requests).toEqual(["/__pi/api/health", "/__pi/api/shutdown"]);
		} finally {
			delete process.env.PI_ARTIFACTS_STATE;
			await new Promise<void>((done) => server.close(() => done()));
			rmSync(state, { recursive: true, force: true });
		}
	});

	it("requires matching package and protocol versions", () => {
		expect(compatible({ protocol: PROTOCOL_VERSION, version: ours })).toBe(true);
		expect(compatible({ protocol: PROTOCOL_VERSION, version: "999.0.0" })).toBe(false);
		expect(compatible({ protocol: PROTOCOL_VERSION, version: "0.0.1" })).toBe(false);
		expect(compatible({ protocol: PROTOCOL_VERSION + 1, version: ours })).toBe(false);
		expect(compatible(undefined)).toBe(false);
	});

	it("does not reuse a prerelease viewer for the corresponding release", () => {
		expect(compatible({ protocol: PROTOCOL_VERSION, version: `${ours}-rc.1` })).toBe(false);
	});

	it("rejects incomplete and malformed daemon health responses", () => {
		for (const response of [{ protocol: PROTOCOL_VERSION }, { protocol: PROTOCOL_VERSION, version: null }, { protocol: PROTOCOL_VERSION, version: "999broken" }]) {
			expect(compatible(response as never)).toBe(false);
		}
	});

	it("treats a daemon with malformed health JSON as unavailable", async () => {
		const state = mkdtempSync(join(tmpdir(), "pi-state-"));
		const server = createServer((_req, res) => {
			res.setHeader("content-type", "application/json");
			res.end(JSON.stringify({ protocol: PROTOCOL_VERSION, version: null }));
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as AddressInfo).port;
		process.env.PI_ARTIFACTS_STATE = state;
		writeFileSync(join(state, "viewer.json"), JSON.stringify({ protocol: PROTOCOL_VERSION, pid: 1, port, url: `http://127.0.0.1:${port}`, secret: "secret", version: ours, startedAt: 0 }));
		try {
			expect(await new DaemonClient().running()).toBe(false);
		} finally {
			delete process.env.PI_ARTIFACTS_STATE;
			await new Promise<void>((resolve) => server.close(() => resolve()));
			rmSync(state, { recursive: true, force: true });
		}
	});

	it("does not repeat a POST after the server receives it and the connection drops", async () => {
		const state = mkdtempSync(join(tmpdir(), "pi-state-"));
		let writes = 0;
		const server = createServer((req, res) => {
			if (req.url === "/__pi/api/health") {
				res.setHeader("content-type", "application/json");
				return res.end(JSON.stringify({ protocol: PROTOCOL_VERSION, version: ours }));
			}
			writes++;
			if (writes === 1) return req.socket.destroy();
			res.setHeader("content-type", "application/json");
			res.end(JSON.stringify({ ok: true }));
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as AddressInfo).port;
		process.env.PI_ARTIFACTS_STATE = state;
		writeFileSync(join(state, "viewer.json"), JSON.stringify({ protocol: PROTOCOL_VERSION, pid: 1, port, url: `http://127.0.0.1:${port}`, secret: "secret", version: ours, startedAt: 0 }));
		try {
			await expect(new DaemonClient().api("/artifacts/write", { title: "test" })).rejects.toThrow(/outcome|result/i);
			expect(writes).toBe(1);
		} finally {
			delete process.env.PI_ARTIFACTS_STATE;
			await new Promise<void>((resolve) => server.close(() => resolve()));
			rmSync(state, { recursive: true, force: true });
		}
	});

	it("does not report success for an unreadable response after a POST", async () => {
		const state = mkdtempSync(join(tmpdir(), "pi-state-"));
		const server = createServer((req, res) => {
			res.setHeader("content-type", "application/json");
			res.end(req.url === "/__pi/api/health" ? JSON.stringify({ protocol: PROTOCOL_VERSION, version: ours }) : "{");
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as AddressInfo).port;
		process.env.PI_ARTIFACTS_STATE = state;
		writeFileSync(join(state, "viewer.json"), JSON.stringify({ protocol: PROTOCOL_VERSION, pid: 1, port, url: `http://127.0.0.1:${port}`, secret: "secret", version: ours, startedAt: 0 }));
		try {
			await expect(new DaemonClient().api("/artifacts/write", { title: "test" })).rejects.toThrow(/outcome|result/i);
		} finally {
			delete process.env.PI_ARTIFACTS_STATE;
			await new Promise<void>((resolve) => server.close(() => resolve()));
			rmSync(state, { recursive: true, force: true });
		}
	});

	it("still retries a GET when the connection drops", async () => {
		const state = mkdtempSync(join(tmpdir(), "pi-state-"));
		let reads = 0;
		const server = createServer((req, res) => {
			if (req.url !== "/__pi/api/health" && ++reads === 1) return req.socket.destroy();
			res.setHeader("content-type", "application/json");
			res.end(JSON.stringify(req.url === "/__pi/api/health" ? { protocol: PROTOCOL_VERSION, version: ours } : { ok: true }));
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as AddressInfo).port;
		process.env.PI_ARTIFACTS_STATE = state;
		writeFileSync(join(state, "viewer.json"), JSON.stringify({ protocol: PROTOCOL_VERSION, pid: 1, port, url: `http://127.0.0.1:${port}`, secret: "secret", version: ours, startedAt: 0 }));
		try {
			expect(await new DaemonClient().api("/artifacts")).toEqual({ ok: true });
			expect(reads).toBe(2);
		} finally {
			delete process.env.PI_ARTIFACTS_STATE;
			await new Promise<void>((resolve) => server.close(() => resolve()));
			rmSync(state, { recursive: true, force: true });
		}
	});

	it("honors a shorter timeout for a session registration", async () => {
		const state = mkdtempSync(join(tmpdir(), "pi-state-"));
		const server = createServer((req, res) => {
			res.setHeader("content-type", "application/json");
			if (req.url === "/__pi/api/health") return res.end(JSON.stringify({ protocol: PROTOCOL_VERSION, version: ours }));
			setTimeout(() => res.end(JSON.stringify({ ok: true })), 250);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as AddressInfo).port;
		process.env.PI_ARTIFACTS_STATE = state;
		writeFileSync(join(state, "viewer.json"), JSON.stringify({ protocol: PROTOCOL_VERSION, pid: 1, port, url: `http://127.0.0.1:${port}`, secret: "secret", version: ours, startedAt: 0 }));
		try {
			await expect(new DaemonClient().api("/sessions/register", {}, { start: false, timeoutMs: 40 })).rejects.toThrow();
		} finally {
			delete process.env.PI_ARTIFACTS_STATE;
			await new Promise<void>((resolve) => server.close(() => resolve()));
			rmSync(state, { recursive: true, force: true });
		}
	});

	it("identifies a timed-out POST while preserving the unknown-outcome warning", async () => {
		const state = mkdtempSync(join(tmpdir(), "pi-state-"));
		const timeoutMs = 1000;
		let writes = 0;
		const server = createServer((req, res) => {
			res.setHeader("content-type", "application/json");
			if (req.url === "/__pi/api/health") return res.end(JSON.stringify({ protocol: PROTOCOL_VERSION, version: ours }));
			writes++;
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const port = (server.address() as AddressInfo).port;
		process.env.PI_ARTIFACTS_STATE = state;
		writeFileSync(join(state, "viewer.json"), JSON.stringify({ protocol: PROTOCOL_VERSION, pid: 1, port, url: `http://127.0.0.1:${port}`, secret: "secret", version: ours, startedAt: 0 }));
		try {
			let execute!: (id: string, params: { title: string; code: string }, signal: undefined, update: undefined, context: unknown) => Promise<{ isError: boolean; content: { text: string }[] }>;
			const client = new DaemonClient();
			registerArtifactWrite({ registerTool: (tool: { execute: typeof execute }) => { execute = tool.execute; } } as never, {
				captureToolContext: () => {}, connect: async () => {}, id: "session",
				daemon: { api: (path: string, body: unknown) => client.api(path, body, { timeoutMs }) },
			} as never);
			const result = await execute("call", { title: "test", code: "" }, undefined, undefined, { cwd: state });
			expect(result.isError).toBe(true);
			expect(result.content[0].text).toMatch(/timed out.*1000.*may have completed/i);
			expect(writes).toBe(1);
		} finally {
			delete process.env.PI_ARTIFACTS_STATE;
			await new Promise<void>((resolve) => server.close(() => resolve()));
			rmSync(state, { recursive: true, force: true });
		}
	});

	it("finds a running daemon through the state file, and re-reads it for background calls", async () => {
		const state = mkdtempSync(join(tmpdir(), "pi-state-"));
		let secret = "s1";
		const server = createServer((req, res) => {
			if (req.headers["x-pi-artifacts-secret"] !== secret) {
				res.statusCode = 401;
				return res.end("{}");
			}
			res.setHeader("content-type", "application/json");
			res.end(JSON.stringify(req.url === "/__pi/api/health" ? { protocol: PROTOCOL_VERSION, version: ours } : { ok: true }));
		});
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		const writeState = () => writeFileSync(join(state, "viewer.json"), JSON.stringify({ protocol: PROTOCOL_VERSION, pid: 1, port: 0, url, secret, version: ours, startedAt: 0 }));
		process.env.PI_ARTIFACTS_STATE = state;
		try {
			writeState();
			const client = new DaemonClient();
			expect(await client.running()).toBe(true);
			expect(await client.api("/sessions/register", {}, { start: false })).toEqual({ ok: true });
			secret = "s2";
			writeState();
			expect(await client.api("/sessions/register", {}, { start: false })).toEqual({ ok: true });
		} finally {
			delete process.env.PI_ARTIFACTS_STATE;
			await new Promise((r) => server.close(r));
		}
	});
});
