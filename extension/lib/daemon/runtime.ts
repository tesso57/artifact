import { createHash } from "node:crypto";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { PACKAGE_VERSION } from "../../../lib/manifest.ts";
import { resolvePhysicalPath } from "../../../shared/node.ts";
import { PACKAGE_ROOT, runtimeDir } from "../../../shared/paths.ts";

function enclosingNodeModules(root: string): string | undefined {
	const parts = root.split(sep);
	const i = parts.lastIndexOf("node_modules");
	return i >= 0 ? parts.slice(0, i + 1).join(sep) : undefined;
}

const RUNTIME_PARTS = ["viewer", "shared", "lib", "package.json", "tsconfig.base.json", join("skills", "artifacts", "templates")];

function usableRuntimeDir(cwd: string): string {
	const configured = resolve(runtimeDir(cwd));
	const physical = resolvePhysicalPath(configured);
	if (!/[#?%]/.test(configured) && !/[#?%]/.test(physical)) return configured;
	const identity = `${process.getuid?.() ?? homedir()}\0${configured}\0${physical}`;
	const name = `pi-artifacts-runtime-${createHash("sha256").update(identity).digest("hex").slice(0, 20)}`;
	const parents = new Set([tmpdir()]);
	if (process.platform === "win32") {
		const systemRoot = process.env.SystemRoot;
		if (systemRoot) parents.add(join(systemRoot, "Temp"));
	} else {
		parents.add("/tmp");
	}
	for (const parent of parents) {
		try { if (/[#?%]/.test(parent) || /[#?%]/.test(resolvePhysicalPath(parent))) continue; } catch { continue; }
		const dir = join(parent, name);
		try {
			mkdirSync(dir, { recursive: true, mode: 0o700 });
			const stat = lstatSync(dir);
			if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid())) continue;
			if (process.platform !== "win32") chmodSync(dir, 0o700);
			return dir;
		} catch {}
	}
	throw new Error("Cannot create a safe temporary runtime directory; set PI_ARTIFACTS_RUNTIME to a path without #, ? or %");
}

function isRuntimeFile(name: string): boolean {
	return name !== "node_modules" && name !== ".npmignore" && !/\.(test|fixture)\.tsx?$/.test(name);
}

function walk(dir: string, out: string[] = []): string[] {
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (!isRuntimeFile(e.name)) continue;
		const p = join(dir, e.name);
		if (e.isDirectory()) walk(p, out);
		else out.push(p);
	}
	return out;
}

function sourceStamp(root: string, dependencyRoot: string): string {
	const hash = createHash("sha256");
	hash.update(resolve(root));
	for (const path of [join(root, "node_modules"), dependencyRoot]) {
		if (existsSync(path)) hash.update(realpathSync(path));
	}
	for (const part of RUNTIME_PARTS) {
		const p = join(root, part);
		if (!existsSync(p)) continue;
		for (const f of statSync(p).isDirectory() ? walk(p).sort() : [p]) hash.update(f.slice(root.length)).update(readFileSync(f));
	}
	return `${PACKAGE_VERSION}-${hash.digest("hex").slice(0, 12)}`;
}

export function runtimeRoot(root = PACKAGE_ROOT, cwd = process.cwd()): string {
	const physicalRoot = resolvePhysicalPath(root);
	const hoisted = enclosingNodeModules(physicalRoot) ?? enclosingNodeModules(root);
	if (!hoisted && !/[#?%]/.test(root) && !/[#?%]/.test(physicalRoot)) return root;
	let dependencies = hoisted;
	if (!dependencies) {
		try {
			dependencies = dirname(dirname(realpathSync(createRequire(join(root, "package.json")).resolve("vite/package.json"))));
		} catch (error) {
			throw new Error(`Cannot locate Vite dependencies for ${root}`, { cause: error });
		}
	}
	const stamp = sourceStamp(root, dependencies);
	const runtimeBase = usableRuntimeDir(cwd);
	const target = join(runtimeBase, stamp);
	if (existsSync(target)) {
		if (existsSync(join(target, ".ready"))) return target;
		throw new Error(`Could not finalize runtime at ${target}: path is already occupied`);
	}
	mkdirSync(runtimeBase, { recursive: true, mode: 0o700 });
	const tmp = mkdtempSync(`${target}.tmp-`);
	try {
		for (const part of RUNTIME_PARTS) {
			cpSync(join(root, part), join(tmp, part), { recursive: true, filter: (src) => isRuntimeFile(basename(src)) });
		}
		const link = (from: string, to: string) => existsSync(to) && symlinkSync(to, from, process.platform === "win32" ? "junction" : "dir");
		link(join(tmp, "viewer", "node_modules"), join(root, "node_modules"));
		link(join(tmp, "node_modules"), dependencies);
		cpSync(join(root, "package.json"), join(tmp, ".ready"));
		try {
			renameSync(tmp, target);
		} catch (error) {
			if (!existsSync(join(target, ".ready"))) throw new Error(`Could not finalize runtime at ${target}`, { cause: error });
			rmSync(tmp, { recursive: true, force: true });
		}
	} catch (error) {
		try { rmSync(tmp, { recursive: true, force: true }); }
		catch (cleanupError) { throw new AggregateError([error, cleanupError], `Could not clean up temporary runtime ${tmp}`); }
		throw error;
	}
	return target;
}
