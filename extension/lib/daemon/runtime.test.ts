import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runtimeRoot } from "./runtime.ts";

describe("runtimeRoot", () => {
	it("runs in place outside node_modules", () => {
		expect(runtimeRoot("/workspace/fixtures/pi-artifacts")).toBe("/workspace/fixtures/pi-artifacts");
	});

	it("copies the daemon sources out of node_modules and links the dependencies", () => {
		const npmDir = mkdtempSync(join(tmpdir(), "pi-npm-"));
		const pkg = join(npmDir, "node_modules", "pi-artifacts");
		for (const d of ["viewer/server", "viewer/node_modules/junk", "shared", "lib/config", "skills/artifacts/templates/t", "node_modules/nested"]) mkdirSync(join(pkg, d), { recursive: true });
		writeFileSync(join(pkg, "package.json"), '{"version":"9.9.9"}');
		writeFileSync(join(pkg, "tsconfig.base.json"), "{}");
		writeFileSync(join(pkg, "lib/config/index.ts"), "export {};");
		writeFileSync(join(pkg, "lib/config/config.test.ts"), "// colocated test");
		writeFileSync(join(pkg, "viewer/server/daemon.ts"), "// daemon");
		process.env.PI_ARTIFACTS_RUNTIME = join(npmDir, "runtime");
		try {
			const root = runtimeRoot(pkg);
			expect(existsSync(join(root, "lib/config/index.ts"))).toBe(true);
			expect(existsSync(join(root, "lib/config/config.test.ts"))).toBe(false);
			expect(root.startsWith(join(npmDir, "runtime"))).toBe(true);
			expect(readFileSync(join(root, "viewer/server/daemon.ts"), "utf8")).toBe("// daemon");
			expect(lstatSync(join(root, "node_modules")).isSymbolicLink()).toBe(true);
			expect(lstatSync(join(root, "viewer", "node_modules")).isSymbolicLink()).toBe(true);
			expect(runtimeRoot(pkg)).toBe(root);
		} finally {
			delete process.env.PI_ARTIFACTS_RUNTIME;
		}
	});

	it("places runtime copies in a Vite-safe path when the configured runtime path contains URL delimiters", () => {
		const npmDir = mkdtempSync(join(tmpdir(), "pi-npm-#%-"));
		const pkg = join(npmDir, "node_modules", "pi-artifacts");
		for (const d of ["viewer/server", "shared", "lib/config", "skills/artifacts/templates/t"]) mkdirSync(join(pkg, d), { recursive: true });
		writeFileSync(join(pkg, "package.json"), '{"version":"9.9.9"}');
		writeFileSync(join(pkg, "tsconfig.base.json"), "{}");
		writeFileSync(join(pkg, "viewer/server/daemon.ts"), "// daemon");
		process.env.PI_ARTIFACTS_RUNTIME = join(npmDir, "runtime #%");
		let copied: string | undefined;
		try {
			copied = runtimeRoot(pkg);
			expect(copied).not.toMatch(/[#?%]/);
			expect(readFileSync(join(copied, "viewer/server/daemon.ts"), "utf8")).toBe("// daemon");
			expect(runtimeRoot(pkg)).toBe(copied);
		} finally {
			delete process.env.PI_ARTIFACTS_RUNTIME;
			const parent = copied && dirname(copied);
			if (parent && dirname(parent) === resolve(tmpdir()) && basename(parent).startsWith("pi-artifacts-runtime-")) rmSync(parent, { recursive: true, force: true });
			rmSync(npmDir, { recursive: true, force: true });
		}
	});

	it("does not reuse a runtime linked to a different installation", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-two-installs-"));
		const makePackage = (name: string) => {
			const pkg = join(dir, name, "node_modules", "pi-artifacts");
			for (const d of ["viewer/server", "shared", "lib/config", "skills/artifacts/templates/t"]) mkdirSync(join(pkg, d), { recursive: true });
			writeFileSync(join(pkg, "package.json"), '{"version":"9.9.9"}');
			writeFileSync(join(pkg, "tsconfig.base.json"), "{}");
			writeFileSync(join(pkg, "viewer/server/daemon.ts"), "// daemon");
			return pkg;
		};
		const first = makePackage("first");
		const second = makePackage("second");
		process.env.PI_ARTIFACTS_RUNTIME = join(dir, "runtime");
		try {
			const a = runtimeRoot(first);
			const b = runtimeRoot(second);
			expect(a).not.toBe(b);
			expect(realpathSync(join(a, "node_modules"))).toBe(realpathSync(join(first, "..")));
			expect(realpathSync(join(b, "node_modules"))).toBe(realpathSync(join(second, "..")));
		} finally {
			delete process.env.PI_ARTIFACTS_RUNTIME;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("links hoisted dependencies for a source checkout under a special path", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-workspace-"));
		const root = join(dir, "source #");
		const dependencies = join(dir, "node_modules");
		for (const part of ["viewer/server", "shared", "lib/config", "skills/artifacts/templates/t"]) mkdirSync(join(root, part), { recursive: true });
		mkdirSync(join(dependencies, "vite"), { recursive: true });
		writeFileSync(join(dependencies, "vite", "package.json"), '{"name":"vite","version":"1.0.0"}');
		writeFileSync(join(root, "package.json"), '{"version":"9.9.9"}');
		writeFileSync(join(root, "tsconfig.base.json"), "{}");
		writeFileSync(join(root, "viewer/server/daemon.ts"), "// daemon");
		process.env.PI_ARTIFACTS_RUNTIME = join(dir, "runtime");
		try {
			const runtime = runtimeRoot(root);
			expect(existsSync(join(runtime, "node_modules"))).toBe(true);
			expect(realpathSync(join(runtime, "node_modules"))).toBe(realpathSync(dependencies));
		} finally {
			delete process.env.PI_ARTIFACTS_RUNTIME;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("reports a failed runtime finalization instead of returning an unusable path", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-runtime-obstruction-"));
		const pkg = join(dir, "node_modules", "pi-artifacts");
		for (const part of ["viewer/server", "shared", "lib/config", "skills/artifacts/templates/t"]) mkdirSync(join(pkg, part), { recursive: true });
		writeFileSync(join(pkg, "package.json"), '{"version":"9.9.9"}');
		writeFileSync(join(pkg, "tsconfig.base.json"), "{}");
		writeFileSync(join(pkg, "viewer/server/daemon.ts"), "// daemon");
		process.env.PI_ARTIFACTS_RUNTIME = join(dir, "runtime");
		try {
			const target = runtimeRoot(pkg);
			rmSync(target, { recursive: true, force: true });
			writeFileSync(target, "obstruction");
			expect(() => runtimeRoot(pkg)).toThrow(/runtime/i);
			expect(readFileSync(target, "utf8")).toBe("obstruction");
		} finally {
			delete process.env.PI_ARTIFACTS_RUNTIME;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("removes its temporary copy when a required runtime source is missing", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-runtime-copy-fail-"));
		const pkg = join(dir, "node_modules", "pi-artifacts");
		for (const part of ["viewer/server", "shared", "lib/config"]) mkdirSync(join(pkg, part), { recursive: true });
		writeFileSync(join(pkg, "package.json"), '{"version":"9.9.9"}');
		writeFileSync(join(pkg, "tsconfig.base.json"), "{}");
		process.env.PI_ARTIFACTS_RUNTIME = join(dir, "runtime");
		try {
			expect(() => runtimeRoot(pkg)).toThrow();
			expect(readdirSync(join(dir, "runtime"))).toEqual([]);
		} finally {
			delete process.env.PI_ARTIFACTS_RUNTIME;
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("checks the real parent when a safe-looking runtime path is a symlink", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-runtime-link-"));
		const special = join(dir, "physical # %");
		const alias = join(dir, "alias");
		const pkg = join(dir, "node_modules", "pi-artifacts");
		mkdirSync(special);
		for (const d of ["viewer/server", "shared", "lib/config", "skills/artifacts/templates/t"]) mkdirSync(join(pkg, d), { recursive: true });
		writeFileSync(join(pkg, "package.json"), '{"version":"9.9.9"}');
		writeFileSync(join(pkg, "tsconfig.base.json"), "{}");
		writeFileSync(join(pkg, "viewer/server/daemon.ts"), "// daemon");
		try { symlinkSync(special, alias, process.platform === "win32" ? "junction" : "dir"); }
		catch (error) { if (["EPERM", "EACCES", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) { rmSync(dir, { recursive: true, force: true }); return; } throw error; }
		process.env.PI_ARTIFACTS_RUNTIME = join(alias, "runtime");
		let copied: string | undefined;
		try {
			copied = runtimeRoot(pkg);
			expect(realpathSync(copied)).not.toMatch(/[#?%]/);
		} finally {
			delete process.env.PI_ARTIFACTS_RUNTIME;
			const parent = copied && dirname(copied);
			if (parent && dirname(parent) === resolve(tmpdir()) && basename(parent).startsWith("pi-artifacts-runtime-")) rmSync(parent, { recursive: true, force: true });
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
