import { z } from "zod";

export const LinkParameters = z.object({
	id: z.string().describe("Existing artifact id"),
});

export const ExportParameters = z.object({
	id: z.string().describe("Artifact id"),
	path: z.string().optional().describe("Output .html file; default <cwd>/<id>.html"),
	overwrite: z.boolean().optional().describe("Replace the file if it exists (only after the user agreed)"),
});

export const MemoryParameters = z.object({
	action: z.enum(["list", "get", "set", "delete"]),
	scope: z.string().describe('Artifact id, "shared", or "template-<name>" for a preview'),
	key: z.string().optional(),
	value: z.unknown().optional().describe("Required JSON value for set; use delete to remove a key"),
});

export const TemplateParameters = z.object({
	action: z.enum(["list", "get", "save", "delete"]),
	name: z.string().optional().describe("Template name (lowercase slug)"),
	title: z.string().optional(),
	description: z.string().optional().describe("What the template shows/does"),
	useCases: z.array(z.string()).optional().describe("Requests this template fits, for routing"),
	tags: z.array(z.string()).optional(),
	mcp: z.array(z.string()).optional().describe("MCP tools its preview may call (as in artifact_write)"),
	code: z.string().optional().describe("Template TSX (same contract as artifact_write)"),
});
