import {
	mcpCallFn,
	mcpListToolsFn,
	mcpStatusFn,
	memoryDeleteFn,
	memoryCompareSetFn,
	memoryGetFn,
	memoryListFn,
	memorySetFn,
} from "@/server/fns";
import type { ArtifactCaller } from "../../../shared/artifact.ts";
import type { McpCallResult, McpToolInfo, MemorySnapshot } from "../../../shared/protocol.ts";

export interface MemoryRow {
	key: string;
	value: unknown;
	updatedAt: number;
}

export interface Backend {
	mode: "live" | "static";
	memoryGet(scope: string, key: string, from?: ArtifactCaller): Promise<unknown>;
	memorySet(scope: string, key: string, value: unknown, from?: ArtifactCaller): Promise<void>;
	memoryCompareSet(scope: string, key: string, expected: MemorySnapshot, value: unknown, from?: ArtifactCaller): Promise<boolean>;
	memoryDelete(scope: string, key: string, from?: ArtifactCaller): Promise<boolean>;
	memoryList(scope: string, prefix?: string, from?: ArtifactCaller): Promise<MemoryRow[]>;
	mcpStatus(): Promise<{ connected: boolean; ready?: boolean }>;
	mcpTools(): Promise<McpToolInfo[]>;
	mcpCall(name: string, args: Record<string, unknown>, caller: ArtifactCaller): Promise<McpCallResult>;
}

async function memoryWrite<T>(run: () => Promise<T>): Promise<T> {
	try { return await run(); }
	catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		throw new Error(`Memory write failed or its response was lost; it may have completed. Refresh before retrying. ${detail}`, { cause: error });
	}
}

export const backend: Backend = {
	mode: "live",
	memoryGet: async (scope, key, from) => {
		const r = await memoryGetFn({ data: { scope, key, from } });
		return r.found ? r.value : undefined;
	},
	memorySet: async (scope, key, value, from) => {
		await memoryWrite(() => memorySetFn({ data: { scope, key, value, from } }));
	},
	memoryCompareSet: async (scope, key, expected, value, from) => (await memoryWrite(() => memoryCompareSetFn({ data: { scope, key, expected: expected as never, value: value as never, from } }))).updated,
	memoryDelete: async (scope, key, from) => (await memoryWrite(() => memoryDeleteFn({ data: { scope, key, from } }))).deleted,
	memoryList: (scope, prefix, from) => memoryListFn({ data: { scope, prefix, from } }),
	mcpStatus: () => mcpStatusFn(),
	mcpTools: () => mcpListToolsFn() as Promise<McpToolInfo[]>,
	mcpCall: (name, args, caller) => mcpCallFn({ data: { name, args, caller } }) as Promise<McpCallResult>,
};
