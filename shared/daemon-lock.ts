import { lstatSync, mkdirSync, readFileSync, rmdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const MARKER = "pi-artifacts-directory-lock-v2\n";

export function readLockOwner(file: string): number | undefined {
	if (!isInitializedLock(file)) return undefined;
	const pidFile = join(file, "pid");
	try {
		if (!lstatSync(pidFile).isFile()) return undefined;
		const text = readFileSync(pidFile, "utf8").trim();
		const pid = /^\d+$/.test(text) ? Number(text) : 0;
		return Number.isSafeInteger(pid) && pid > 0 ? pid : undefined;
	} catch (error) {
		if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return undefined;
		throw error;
	}
}

export function isInitializedLock(file: string): boolean {
	try {
		if (!lstatSync(file).isDirectory()) return false;
		const marker = join(file, "format");
		return lstatSync(marker).isFile() && readFileSync(marker, "utf8") === MARKER;
	} catch (error) {
		if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return false;
		throw error;
	}
}

export function initializeDirectoryLock(file: string): void {
	try { mkdirSync(file, { mode: 0o700 }); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
		throw error;
	}
	try { writeFileSync(join(file, "format"), MARKER, { flag: "wx", mode: 0o600 }); }
	catch (error) { try { rmdirSync(file); } catch {} throw error; }
}
