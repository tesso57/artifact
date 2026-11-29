import type { ArtifactMeta } from "../../../../shared/artifact.ts";
import type { Artifact, WriteArtifactInput } from "../model/artifact.ts";

export function saveArtifact(
	id: string,
	previous: ArtifactMeta | undefined,
	input: WriteArtifactInput,
	now: number,
	newInstanceId: () => string,
): Artifact {
	return {
		code: input.code,
		meta: {
			id,
			instanceId: previous?.instanceId ?? newInstanceId(),
			title: input.title,
			description: input.description ?? previous?.description,
			cwd: input.cwd ?? previous?.cwd,
			sessionId: input.sessionId ?? previous?.sessionId,
			mcp: input.mcp ?? previous?.mcp,
			createdAt: previous?.createdAt ?? now,
			updatedAt: previous ? Math.max(now, previous.updatedAt + 1) : now,
		},
	};
}
