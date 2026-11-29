import { lstatSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initializeDirectoryLock, isInitializedLock, readLockOwner } from "../../shared/daemon-lock.ts";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";

const heldGates = new Map<string, DatabaseSync>();

function alive(pid: number): boolean {
	try { process.kill(pid, 0); return true; }
	catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
}

export async function acquireLock(file: string): Promise<boolean> {
	const gate = new DatabaseSync(`${file}.gate.sqlite`);
	let held = false;
	try {
		const deadline = performance.now() + 5000;
		for (;;) {
			try { gate.exec("BEGIN IMMEDIATE"); break; }
			catch (error) {
				if (((error as { errcode?: number }).errcode ?? 0) % 256 !== 5) throw error;
				const owner = readLockOwner(file);
				if (owner && alive(owner)) return false;
				if (performance.now() >= deadline) return false;
				await new Promise((resolve) => setTimeout(resolve, 25));
			}
		}
		if (!acquirePidLock(file)) return false;
		heldGates.set(file, gate);
		held = true;
		return true;
	} finally {
		if (!held) gate.close();
	}
}

export function releaseLock(file: string): void {
	const gate = heldGates.get(file);
	if (!gate) return;
	heldGates.delete(file);
	gate.close();
}

function acquirePidLock(file: string): boolean {
	initializeDirectoryLock(file);
	if (!isInitializedLock(file)) throw new Error(`Unrecognized viewer lock at ${file}; stop all pi sessions and viewers before inspecting it`);
	const owner = readLockOwner(file);
	if (owner && alive(owner)) return false;
	const entries = readdirSync(file);
	if (entries.some((entry) => entry !== "pid" && entry !== "format")) throw new Error(`Unexpected files in lock directory ${file}`);
	const pidFile = join(file, "pid");
	if (entries.includes("pid")) {
		if (!lstatSync(pidFile).isFile()) throw new Error(`Invalid PID file in lock directory ${file}`);
		unlinkSync(pidFile);
	}
	writeFileSync(pidFile, String(process.pid), { flag: "wx", mode: 0o600 });
	return true;
}

export function removePidLock(file: string): void {
	try {
		if (readLockOwner(file) !== process.pid) return;
		unlinkSync(join(file, "pid"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
}
