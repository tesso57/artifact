import { MemoryParameters } from "../model/tools.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { toolParameters } from "../../lib/pi/parameters.ts";
import { assertMemoryKey } from "../../../shared/ids.ts";
import type { ArtifactsRuntime } from "../../lib/pi/session.ts";

function memoryResult(value: unknown) {
	return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }], details: undefined };
}

export function registerArtifactMemory(pi: ExtensionAPI, runtime: ArtifactsRuntime): void {
	pi.registerTool({
		name: "artifact_memory",
		label: "Artifact memory",
		description: 'Read or write the SQLite memory artifacts use via useMemory(). scope is an artifact id, "shared", or "template-<name>" for a template preview.',
		promptSnippet: "Read or write the persistent memory of artifacts",
		parameters: toolParameters(MemoryParameters),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			runtime.captureToolContext(ctx);
			if (params.action === "set") {
				if (params.value === undefined) throw new Error('A value is required for set; use the "delete" action to remove a key');
				let json: string | undefined;
				try { json = JSON.stringify(params.value); }
				catch (error) { throw new Error("Memory values must be JSON serializable", { cause: error }); }
				if (json === undefined) throw new Error("Memory values must be JSON serializable");
				return memoryResult(await runtime.daemon.api("/memory", { ...params, value: JSON.parse(json) }));
			}
			if (params.action === "get") {
				assertMemoryKey(params.key);
				const result = await runtime.daemon.api<{ found: boolean; value?: unknown }>("/memory", { ...params, action: "get-with-presence" });
				if (!result.found) return { content: [{ type: "text", text: `No value found for key ${JSON.stringify(params.key)}.` }], details: undefined };
				return memoryResult(result.value);
			}
			return memoryResult(await runtime.daemon.api("/memory", params));
		},
	});
}
