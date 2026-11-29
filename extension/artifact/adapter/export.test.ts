import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { exportTarget, formatExport } from "./export.ts";

describe("exports", () => {
	it("resolves targets and lists what an export embeds", () => {
		const cwd = resolve("w");
		const absolute = resolve("abs", "x.html");
		expect(exportTarget(cwd, "demo")).toBe(join(cwd, "demo.html"));
		expect(exportTarget(cwd, "demo", "@out/x.html")).toBe(join(cwd, "out", "x.html"));
		expect(exportTarget(cwd, "demo", absolute)).toBe(absolute);
		const text = formatExport({ file: "/w/d.html", bytes: 2048, embedded: { memoryKeys: ["notes"], sharedKeys: [], mcpCalls: ['mcp__example__read {"project":"alpha"}', 'mcp__example__read {"project":"beta"}'] } });
		expect(text).toMatch(/2 KB[\s\S]*1 memory key\(s\) \(notes\)[\s\S]*2 MCP result/);
		expect(text).toContain('mcp__example__read {"project":"alpha"}');
		expect(text).toContain('mcp__example__read {"project":"beta"}');
	});
});
