import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../lib/config/index.ts";

export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const BUNDLED_TEMPLATES_DIR = join(PACKAGE_ROOT, "skills", "artifacts", "templates");

export function projectRoot(cwd = process.cwd()): string {
	const start = resolve(cwd);
	let piRoot: string | undefined;
	for (let dir = start; dir !== homedir() && dirname(dir) !== dir; dir = dirname(dir)) {
		if (existsSync(join(dir, ".git"))) return dir;
		if (!piRoot && statSync(join(dir, ".pi"), { throwIfNoEntry: false })?.isDirectory()) piRoot = dir;
	}
	return piRoot ?? start;
}

export function artifactsDir(cwd = process.cwd()): string {
	const { PI_ARTIFACTS_DIR: dir } = loadConfig();
	return dir ? resolve(cwd, dir) : resolve(projectRoot(cwd), ".pi", "_artifacts");
}

export function stateDir(cwd = process.cwd()): string {
	const { PI_ARTIFACTS_STATE: state, PI_ARTIFACTS_DIR: dir } = loadConfig();
	if (state) return resolve(cwd, state);
	return dir ? resolve(cwd, dir, ".state") : resolve(projectRoot(cwd), ".pi", "_artifacts-state");
}

export function runtimeDir(cwd = process.cwd()): string {
	const { PI_ARTIFACTS_RUNTIME: runtime, PI_ARTIFACTS_DIR: dir } = loadConfig();
	if (runtime) return resolve(cwd, runtime);
	return dir ? resolve(cwd, dir, ".runtime") : join(stateDir(cwd), "runtime");
}

export function memoryDbPath(cwd = process.cwd()): string {
	const { PI_ARTIFACTS_DB: db } = loadConfig();
	return db ? resolve(cwd, db) : join(stateDir(cwd), "memory.sqlite");
}

export function daemonStatePath(cwd = process.cwd()): string {
	return join(stateDir(cwd), "viewer.json");
}

export function userTemplatesDir(): string {
	return loadConfig().PI_ARTIFACTS_TEMPLATES ?? join(artifactsDir(), ".templates");
}

export function designDir(): string {
	return loadConfig().PI_ARTIFACTS_DESIGN ?? join(artifactsDir(), ".design");
}

export function fsUrl(file: string): string {
	const posix = file.replace(/\\/g, "/");
	const encoded = encodeURI(posix).replaceAll("#", "%23").replaceAll("?", "%3F");
	return `/@fs${posix.startsWith("/") ? "" : "/"}${encoded}`;
}
