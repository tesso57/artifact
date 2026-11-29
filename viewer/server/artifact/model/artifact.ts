import { z } from "zod";
import { type ArtifactMeta, ArtifactWriteParameters } from "../../../../shared/artifact.ts";
import type { RuntimeError } from "../../../../shared/protocol.ts";

export const WriteArtifactInputSchema = ArtifactWriteParameters.extend({
	cwd: z.string({ error: "cwd must be a string" }).optional(),
	sessionId: z.string({ error: "sessionId must be a string" }).optional(),
});

export type WriteArtifactInput = z.infer<typeof WriteArtifactInputSchema>;

export interface Artifact {
	meta: ArtifactMeta;
	code: string;
}

export interface ArtifactWriteResult {
	meta: ArtifactMeta;
	created: boolean;
	path: string;
	compileError?: string;
	runtimeErrors: RuntimeError[];
	observed: boolean;
}
