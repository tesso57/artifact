import { z } from "zod";

export const ArtifactMetaSchema = z.object({
	id: z.string(),
	instanceId: z.string(),
	title: z.string(),
	description: z.string().optional(),
	cwd: z.string().optional(),
	sessionId: z.string().optional(),
	mcp: z.array(z.string()).optional(),
	createdAt: z.number(),
	updatedAt: z.number(),
});

export type ArtifactMeta = z.infer<typeof ArtifactMetaSchema>;
export type ArtifactCaller = Pick<ArtifactMeta, "id"> & Partial<Pick<ArtifactMeta, "instanceId" | "updatedAt">>;

export const ArtifactWriteParameters = z.object({
	title: z.string({ error: "title and code are required" }).describe("Short human-readable title"),
	code: z.string({ error: "title and code are required" }).describe("Complete TSX module with `export default function …`"),
	id: z.string({ error: "Artifact id must be a string" }).optional().describe("Id of an existing artifact to replace; omit to create a new one"),
	description: z.string({ error: "description must be a string" }).optional().describe("One sentence shown in the gallery"),
	mcp: z.array(z.string({ error: "mcp must be an array of strings" }), { error: "mcp must be an array of strings" })
		.optional().describe('MCP tools the artifact may call: "server.tool" or "server.*". Calls outside this list fail.'),
});
