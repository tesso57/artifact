import { type ToolCall, validateToolArguments } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { MemoryParameters } from "../../artifact/model/tools.ts";
import { toolParameters } from "./parameters.ts";

it("preserves optional JSON values and action choices through Pi's tool validation", () => {
	const tool = { name: "artifact_memory", description: "Memory tool", parameters: toolParameters(MemoryParameters) };
	const validate = (args: ToolCall["arguments"]) => validateToolArguments(tool, {
		type: "toolCall", id: "call", name: tool.name, arguments: args,
	});
	const storedNull = { action: "set", scope: "demo", key: "count", value: null };
	expect(validate(storedNull)).toEqual(storedNull);
	expect(validate({ action: "list", scope: "demo" })).toEqual({ action: "list", scope: "demo" });
	expect(() => validate({ action: "invalid", scope: "demo" })).toThrow(/action/);
});
