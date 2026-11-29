import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeBinary, nodeTsFlags, runtimeNeedsPreserveSymlinks } from "./node.ts";

describe("node", () => {
	it("picks a Node binary and type-stripping flags", () => {
		process.env.PI_ARTIFACTS_NODE = process.execPath;
		expect(nodeBinary()).toBe(process.execPath);
		delete process.env.PI_ARTIFACTS_NODE;
		expect(Array.isArray(nodeTsFlags())).toBe(true);
		expect(() => nodeTsFlags("/definitely/not/node")).toThrow(/Node\.js 22\.19/);
	});

	it.skipIf(process.platform === "win32")("enforces the declared minimum and selects flags for Node 23", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-node-version-"));
		const binary = join(dir, "fake-node");
		const version = (value: string) => {
			writeFileSync(binary, `#!/bin/sh\nprintf '%s\\n' '${value}'\n`);
			chmodSync(binary, 0o755);
			return () => nodeTsFlags(binary);
		};
		try {
			expect(version("22.18.0")).toThrow(/22\.19/);
			expect(version("22.19.0")()).not.toContain("--experimental-strip-types");
			expect(version("23.0.0")()).toEqual(expect.arrayContaining(["--experimental-strip-types", "--experimental-sqlite"]));
			expect(version("23.4.0")()).toContain("--experimental-strip-types");
			expect(version("23.4.0")()).not.toContain("--experimental-sqlite");
			expect(version("23.6.0")()).not.toContain("--experimental-strip-types");
		} finally { rmSync(dir, { recursive: true, force: true }); }
	});

	it.skipIf(process.platform === "win32")("does not wait indefinitely for an unresponsive Node binary", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-node-timeout-"));
		try {
			const binary = join(dir, "unresponsive-node");
			writeFileSync(binary, "#!/bin/sh\ntrap '' TERM\nexec /bin/sleep 9\n");
			chmodSync(binary, 0o755);
			const start = performance.now();
			expect(() => nodeTsFlags(binary)).toThrow(/Cannot run/);
			expect(performance.now() - start).toBeLessThan(7500);
		} finally { rmSync(dir, { recursive: true, force: true }); }
	}, 15_000);

	it.skipIf(process.platform === "win32")("does not accept version output from a failed probe", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-node-failure-"));
		try {
			const binary = join(dir, "failing-node");
			writeFileSync(binary, "#!/bin/sh\nprintf '99.0.0\\n'\nexit 1\n");
			chmodSync(binary, 0o755);
			expect(() => nodeTsFlags(binary)).toThrow(/Cannot run/);
		} finally { rmSync(dir, { recursive: true, force: true }); }
	});

	it("detects dependencies whose real path contains URL delimiters", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-node-deps-"));
		const runtime = join(dir, "runtime");
		const target = join(dir, "dependencies # %");
		mkdirSync(runtime);
		mkdirSync(target);
		try {
			expect(runtimeNeedsPreserveSymlinks(runtime)).toBe(false);
			try { symlinkSync(target, join(runtime, "node_modules"), process.platform === "win32" ? "junction" : "dir"); }
			catch (error) { if (["EPERM", "EACCES", "ENOSYS"].includes((error as NodeJS.ErrnoException).code ?? "")) return; throw error; }
			expect(runtimeNeedsPreserveSymlinks(runtime)).toBe(true);
		} finally { rmSync(dir, { recursive: true, force: true }); }
	});
});
