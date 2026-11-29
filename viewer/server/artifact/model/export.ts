import type { ArtifactMeta } from "../../../../shared/artifact.ts";
import type { McpCallResult } from "../../../../shared/protocol.ts";

export interface ArtifactSnapshot {
	artifact: Pick<ArtifactMeta, "id" | "title" | "description">;
	exportedAt: number;
	snapshotId: string;
	memory: { scope: string; key: string; value: unknown; updatedAt: number }[];
	mcp: Record<string, McpCallResult>;
}

export interface ExportResult {
	html: string;
	bytes: number;
	file?: string;
	embedded: { memoryKeys: string[]; sharedKeys: string[]; mcpCalls: string[] };
}
