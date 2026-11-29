import type { ArtifactMeta } from "../../../../shared/artifact.ts";
import { mcpAllowed } from "../../../../shared/protocol.ts";
import type { ArtifactSnapshot } from "../model/export.ts";

export function snapshotOf(
	meta: ArtifactSnapshot["artifact"] & Pick<ArtifactMeta, "mcp">,
	own: ArtifactSnapshot["memory"],
	shared: ArtifactSnapshot["memory"],
	mcp: ArtifactSnapshot["mcp"],
	exportedAt: number,
	snapshotId: string,
): ArtifactSnapshot {
	const { id, title, description } = meta;
	return {
		artifact: { id, title, description },
		exportedAt,
		snapshotId,
		memory: [...own.map((entry) => ({ ...entry, scope: id })), ...shared],
		mcp: Object.fromEntries(Object.entries(mcp).filter(([key]) => {
			const separator = key.indexOf(" ");
			return separator > 0 && mcpAllowed(meta.mcp, key.slice(0, separator));
		})),
	};
}
