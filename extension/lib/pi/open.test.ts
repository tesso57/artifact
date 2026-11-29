import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openInBrowser, openerCommand } from "./open.ts";
import { registerArtifactsCommand } from "./command.ts";
import { createMockPi } from "./mock-pi.fixture.ts";

describe("openerCommand", () => {
	it("passes the whole URL (with &) as one argument on every platform", () => {
		const url = "http://127.0.0.1:5178/__pi/login?t=abc&next=%2Fa%2Fx";
		expect(openerCommand(url, "win32")).toEqual(["rundll32", ["url.dll,FileProtocolHandler", url]]);
		expect(openerCommand(url, "darwin")).toEqual(["open", [url]]);
		expect(openerCommand(url, "linux")).toEqual(["xdg-open", [url]]);
	});

	it.skipIf(process.platform === "win32")("reports when the browser opener executable is unavailable", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-no-opener-"));
		const previous = process.env.PATH;
		try {
			process.env.PATH = dir;
			expect(await openInBrowser("http://127.0.0.1:1234/__pi/login?t=test")).toBe(false);
		} finally {
			if (previous === undefined) delete process.env.PATH;
			else process.env.PATH = previous;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it.skipIf(process.platform === "win32")("reports an opener that exits with an error", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-bad-opener-"));
		const previous = process.env.PATH;
		try {
			const binary = join(dir, process.platform === "darwin" ? "open" : "xdg-open");
			writeFileSync(binary, "#!/bin/sh\nexit 1\n");
			chmodSync(binary, 0o755);
			process.env.PATH = dir;
			expect(await openInBrowser("http://127.0.0.1:1234/__pi/login?t=test")).toBe(false);
		} finally {
			if (previous === undefined) delete process.env.PATH;
			else process.env.PATH = previous;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it.skipIf(process.platform === "win32")("shows the usable link if the browser opener cannot start", async () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-no-opener-"));
		const previous = process.env.PATH;
		const link = "http://127.0.0.1:1234/__pi/login?t=test";
		const mock = createMockPi();
		mock.context.hasUI = false;
		const runtime = { attach: () => {}, connect: async () => {}, daemon: { url: "http://127.0.0.1:1234", link: async () => link } };
		try {
			process.env.PATH = dir;
			registerArtifactsCommand(mock.pi, runtime as never);
			await mock.runCommand("artifacts");
			expect(mock.notifications).toContainEqual({ message: link, type: "info" });
		} finally {
			if (previous === undefined) delete process.env.PATH;
			else process.env.PATH = previous;
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
