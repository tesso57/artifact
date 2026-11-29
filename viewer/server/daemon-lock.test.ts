import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { pathToFileURL } from "node:url";
import { expect, it } from "vitest";
import { acquireLock, releaseLock, removePidLock } from "./daemon-lock.ts";
import { nodeTsFlags } from "../../shared/node.ts";
import { initializeDirectoryLock } from "../../shared/daemon-lock.ts";

it("reports filesystem errors during lock initialization", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-lock-disk-full-"));
	const file = join(dir, "viewer.lock");
	const module = pathToFileURL(resolve("viewer/server/daemon-lock.ts")).href;
	const script = `
		import fs from "node:fs";
		import { syncBuiltinESMExports } from "node:module";
		import { basename } from "node:path";
		const write = fs.writeFileSync;
		fs.writeFileSync = (path, ...args) => {
			if (basename(String(path)) === "format") throw Object.assign(new Error("simulated disk full"), { code: "ENOSPC" });
			return write(path, ...args);
		};
		syncBuiltinESMExports();
		const { acquireLock } = await import(${JSON.stringify(module)});
		try { await acquireLock(${JSON.stringify(file)}); process.exitCode = 1; }
		catch (error) { console.log(JSON.stringify({ code: error.code, message: error.message })); }
	`;
	try {
		const child = spawnSync(process.execPath, [...nodeTsFlags(), "--input-type=module", "-e", script], { encoding: "utf8" });
		expect(child.status, child.stderr).toBe(0);
		expect(JSON.parse(child.stdout)).toEqual({ code: "ENOSPC", message: "simulated disk full" });
	} finally {
		await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
});

it("initializes the lock directory and reuses it after shutdown", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-lock-init-"));
	const file = join(dir, "viewer.lock");
	try {
		expect(await acquireLock(file)).toBe(true);
		removePidLock(file);
		releaseLock(file);
		await expect(readFile(join(file, "pid"), "utf8")).rejects.toMatchObject({ code: "ENOENT" });
		expect(await acquireLock(file)).toBe(true);
	} finally {
		removePidLock(file);
		releaseLock(file);
		await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
});

it("rejects a file at the lock path and preserves its contents", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-lock-test-"));
	const file = join(dir, "viewer.lock");
	try {
		await writeFile(file, String(process.pid));
		await expect(acquireLock(file)).rejects.toThrow(/Unrecognized viewer lock/);
		expect(await readFile(file, "utf8")).toBe(String(process.pid));
	} finally { releaseLock(file); await rm(dir, { recursive: true, force: true }); }
});

it("does not reclaim an old lock while its owner is alive but not answering", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-lock-test-"));
	const file = join(dir, "viewer.lock");
	const pidFile = join(file, "pid");
	try {
		initializeDirectoryLock(file);
		await writeFile(pidFile, String(process.pid));
		const old = new Date(Date.now() - 120_000);
		await utimes(pidFile, old, old);
		expect(await acquireLock(file)).toBe(false);
		expect(await readFile(pidFile, "utf8")).toBe(String(process.pid));
	} finally { releaseLock(file); await rm(dir, { recursive: true, force: true }); }
});

it("does not remove an unrecognized lock directory", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-lock-unknown-"));
	const file = join(dir, "viewer.lock");
	try {
		await mkdir(file);
		await writeFile(join(file, "keep"), "user data");
		await expect(acquireLock(file)).rejects.toThrow(/Unrecognized viewer lock/);
		expect(await readFile(join(file, "keep"), "utf8")).toBe("user data");
	} finally { releaseLock(file); await rm(dir, { recursive: true, force: true }); }
});

it("holds the gate until shutdown even if the PID file is removed", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-lock-gate-held-"));
	const file = join(dir, "viewer.lock");
	const module = pathToFileURL(resolve("viewer/server/daemon-lock.ts")).href;
	initializeDirectoryLock(file);
	const script = `import { acquireLock } from ${JSON.stringify(module)}; if (!(await acquireLock(${JSON.stringify(file)}))) throw new Error("lock not acquired"); console.log("acquired"); setInterval(() => {}, 1000);`;
	const owner = spawn(process.execPath, [...nodeTsFlags(process.execPath), "--input-type=module", "-e", script]);
	try {
		const [data] = await once(owner.stdout, "data");
		expect(String(data)).toContain("acquired");
		await rm(join(file, "pid"));
		expect(await acquireLock(file)).toBe(false);
		const exited = once(owner, "exit");
		owner.kill();
		await exited;
		expect(await acquireLock(file)).toBe(true);
	} finally {
		if (owner.exitCode === null && owner.signalCode === null) {
			const exited = once(owner, "exit");
			owner.kill();
			await exited;
		}
		removePidLock(file);
		releaseLock(file);
		await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}, 20_000);

it("allows only one process to recover an abandoned lock", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-lock-race-"));
	const file = join(dir, "viewer.lock");
	const start = join(dir, "start");
	const workers: ChildProcessWithoutNullStreams[] = [];
	try {
		const previous = spawnSync(process.execPath, ["-e", ""]);
		expect(previous.status).toBe(0);
		initializeDirectoryLock(file);
		await writeFile(join(file, "pid"), String(previous.pid));
		const module = pathToFileURL(resolve("viewer/server/daemon-lock.ts")).href;
		const script = `import { acquireLock } from ${JSON.stringify(module)}; import { existsSync } from "node:fs"; console.log("ready"); while (!existsSync(${JSON.stringify(start)})) await new Promise(r => setTimeout(r, 2)); const acquired = await acquireLock(${JSON.stringify(file)}); console.log(acquired ? "acquired" : "rejected"); if (acquired) await new Promise(r => setTimeout(r, 1500));`;
		let ready = 0;
		const results = Array.from({ length: 12 }, () => new Promise<string>((done, fail) => {
			const child = spawn(process.execPath, [...nodeTsFlags(process.execPath), "--input-type=module", "-e", script]);
			workers.push(child);
			let stdout = "";
			let stderr = "";
			let announced = false;
			child.stdout.on("data", (chunk) => {
				stdout += chunk;
				if (!announced && stdout.includes("ready\n")) {
					announced = true;
					if (++ready === 12) void writeFile(start, "go").catch(fail);
				}
			});
			child.stderr.on("data", (chunk) => { stderr += chunk; });
			child.on("error", fail);
			child.on("exit", (code) => code === 0 ? done(stdout) : fail(new Error(stderr || `child exited ${code}`)));
		}));
		const output = await Promise.all(results);
		expect(output.filter((text) => text.includes("acquired"))).toHaveLength(1);
		expect(output.filter((text) => text.includes("rejected"))).toHaveLength(11);
	} finally {
		for (const worker of workers) if (worker.exitCode === null) worker.kill();
		await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}, 20_000);

it("recovers when a process dies while holding the recovery gate", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-lock-gate-crash-"));
	const file = join(dir, "viewer.lock");
	const script = `import { DatabaseSync } from "node:sqlite"; const db = new DatabaseSync(${JSON.stringify(file)} + ".gate.sqlite"); db.exec("BEGIN IMMEDIATE"); console.log("ready"); setInterval(() => {}, 1000);`;
	const child = spawn(process.execPath, [...nodeTsFlags(process.execPath), "--input-type=module", "-e", script]);
	try {
		const [data] = await once(child.stdout, "data");
		expect(String(data)).toContain("ready");
		initializeDirectoryLock(file);
		await writeFile(join(file, "pid"), String(child.pid));
		const exited = once(child, "exit");
		child.kill();
		await exited;
		expect(await acquireLock(file)).toBe(true);
		expect(await readFile(join(file, "pid"), "utf8")).toBe(String(process.pid));
	} finally {
		if (child.exitCode === null && child.signalCode === null) child.kill();
		removePidLock(file);
		releaseLock(file);
		await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}, 20_000);

it("waits for the recovery gate owner to finish publishing its PID", async () => {
	const dir = await mkdtemp(join(tmpdir(), "pi-lock-gate-wait-"));
	const file = join(dir, "viewer.lock");
	const pidFile = join(file, "pid");
	initializeDirectoryLock(file);
	const script = `import { DatabaseSync } from "node:sqlite"; import { writeFileSync } from "node:fs"; const db = new DatabaseSync(${JSON.stringify(file)} + ".gate.sqlite"); db.exec("BEGIN IMMEDIATE"); console.log("ready"); setTimeout(() => { writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); db.close(); setTimeout(() => {}, 1000); }, 300);`;
	const child = spawn(process.execPath, [...nodeTsFlags(process.execPath), "--input-type=module", "-e", script]);
	try {
		const [data] = await once(child.stdout, "data");
		expect(String(data)).toContain("ready");
		expect(await acquireLock(file)).toBe(false);
		expect(await readFile(pidFile, "utf8")).toBe(String(child.pid));
	} finally {
		if (child.exitCode === null && child.signalCode === null) {
			const exited = once(child, "exit");
			child.kill();
			await exited;
		}
		await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	}
}, 20_000);
