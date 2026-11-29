import { describe, expect, it } from "vitest";
import { formatWriteResult } from "./write.ts";

const meta = { id: "x", instanceId: "test-instance", title: "X", createdAt: 1, updatedAt: 1, mcp: ["gh.*"] };
const base = { meta, created: true, path: "/p/x/index.tsx", url: "http://h/a/x", link: "http://h/__pi/login?t=1", runtimeErrors: [], observed: true };

describe("formatWriteResult", () => {
	it("gives the link, the allowlist, and errors to fix", () => {
		expect(formatWriteResult(base)).toMatch(/Open: http:\/\/h\/__pi\/login\?t=1[\s\S]*MCP allowlist: gh\.\*/);
		expect(formatWriteResult({ ...base, compileError: "Unexpected token" })).toMatch(/Compile error[\s\S]*Unexpected token/);
		expect(formatWriteResult({ ...base, runtimeErrors: [{ message: "x is undefined", at: 1 }] })).toMatch(/runtime errors[\s\S]*x is undefined/);
		expect(formatWriteResult({ ...base, observed: false })).toMatch(/not checked/);
	});
});
