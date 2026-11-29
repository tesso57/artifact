import { TemplateParameters } from "../model/tools.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { toolParameters } from "../../lib/pi/parameters.ts";
import type { ArtifactsRuntime } from "../../lib/pi/session.ts";

function need<T>(value: T | undefined, field: string, action: string): T {
	if (value === undefined || value === "") throw new Error(`"${field}" is required for ${action}`);
	return value;
}

const text = (v: unknown) => ({
	content: [{ type: "text" as const, text: typeof v === "string" ? v : JSON.stringify(v, null, 2) }],
	details: undefined,
});

export function registerArtifactTemplate(pi: ExtensionAPI, runtime: ArtifactsRuntime): void {
	pi.registerTool({
		name: "artifact_template",
		label: "Artifact template",
		description:
			"List, read, save or delete artifact templates (reusable TSX starting points with use cases). save compile-checks the code and returns a preview link. Deleting a user template also removes its preview memory and cached MCP results.",
		promptSnippet: "List, read and save reusable artifact templates",
		parameters: toolParameters(TemplateParameters),
		async execute(_toolCallId, p, _signal, _onUpdate, ctx) {
			runtime.captureToolContext(ctx);
			switch (p.action) {
				case "list":
					return text(await runtime.daemon.api("/templates"));
				case "get": {
					const t = await runtime.daemon.api<{ name: string; source: string; title: string; description: string; useCases: string[]; mcp?: string[]; code: string }>(
						`/templates/get?name=${encodeURIComponent(need(p.name, "name", "get"))}`,
					);
					const header = [`// template ${t.name} (${t.source}): ${t.title} — ${t.description}`, `// use cases: ${t.useCases.join("; ")}`];
					if (t.mcp?.length) header.push(`// mcp: ${t.mcp.join(", ")}`);
					return text(`${header.join("\n")}\n${t.code}`);
				}
				case "delete":
					return text(await runtime.daemon.api("/templates/delete", { name: need(p.name, "name", "delete") }));
				case "save": {
					await runtime.connect();
					const r = await runtime.daemon.api<{ info: { path: string }; compileError?: string; previewLink?: string }>("/templates/save", {
						name: need(p.name, "name", "save"),
						title: need(p.title, "title", "save"),
						description: need(p.description, "description", "save"),
						useCases: p.useCases ?? [],
						tags: p.tags,
						mcp: p.mcp,
						code: need(p.code, "code", "save"),
					});
					const lines = [`Saved template "${p.name}" to ${r.info.path}`];
					if (r.compileError) return { ...text([...lines, "", "Compile error — fix it and save again:", r.compileError].join("\n")), isError: true };
					lines.push(`Preview: ${r.previewLink}`);
					return text(lines.join("\n"));
				}
			}
		},
	});
}
