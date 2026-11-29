import { isValidRuntimeId } from "../../../../shared/ids.ts";
import type { ArtifactCaller, ArtifactMeta } from "../../../../shared/artifact.ts";
import {
	BRIDGE_TOKEN_HEADER,
	type BridgeCallRequest,
	type McpCallResult,
	mcpAllowed,
	mcpCallKey,
	normalizeMcpArgs,
	normalizeMcpToolName,
	type SessionRegistration,
} from "../../../../shared/protocol.ts";
import type { Memory } from "../adapter/sqlite.ts";
import { artifactOwner } from "../domain/memory.ts";

export type McpCaller = ArtifactCaller & Pick<ArtifactMeta, "title" | "mcp" | "sessionId">;

export class ArtifactMcp {
	private pending = new Set<{ id: string; key: string; from?: ArtifactCaller; valid: boolean }>();
	private readonly memory: Memory;
	private readonly callerMeta: (id: string) => Promise<McpCaller | undefined>;
	private readonly pickSession: (preferred: string | undefined, name: string) => SessionRegistration | undefined;

	constructor(
		memory: Memory,
		callerMeta: (id: string) => Promise<McpCaller | undefined>,
		pickSession: (preferred: string | undefined, name: string) => SessionRegistration | undefined,
	) {
		this.memory = memory;
		this.callerMeta = callerMeta;
		this.pickSession = pickSession;
	}

	invalidate(id: string): void {
		for (const call of this.pending) if (call.id === id) call.valid = false;
	}

	async call(id: unknown, rawName: unknown, args: unknown, from?: ArtifactCaller): Promise<McpCallResult> {
		if (!isValidRuntimeId(id)) throw new Error("MCP calls need the calling artifact's id");
		if (typeof rawName !== "string") throw new Error("MCP tool name must be a string");
		const name = normalizeMcpToolName(rawName);
		const callArgs = normalizeMcpArgs(args);
		const pending = { id, key: mcpCallKey(name, callArgs), from, valid: true };
		for (const call of this.pending) {
			if (call.id === id && call.key === pending.key && call.from?.instanceId === from?.instanceId && call.from?.updatedAt === from?.updatedAt) {
				call.valid = false;
			}
		}
		this.pending.add(pending);
		try {
			const meta = await this.callerMeta(id);
			if (!meta) throw new Error(`Unknown artifact "${id}"`);
			if (from && meta.instanceId && (from.instanceId !== meta.instanceId || from.updatedAt !== meta.updatedAt)) {
				throw new Error(`Artifact "${id}" has changed. Reload it before calling MCP tools.`);
			}
			if (!mcpAllowed(meta.mcp, name)) {
				throw new Error(`${rawName} is not in this artifact's MCP allowlist (${meta.mcp?.join(", ") || "empty"}). Ask the agent to add it to the "mcp" list of artifact_write.`);
			}
			const owner = meta.instanceId ? artifactOwner(meta.instanceId) : id;
			const body: BridgeCallRequest = { name, args: callArgs, artifactId: id, artifactTitle: meta.title };
			if (pending.valid) this.memory.clearMcp(owner, pending.key);
			const session = this.pickSession(meta.sessionId, name);
			if (!session) throw new Error("No pi session is connected: start pi (or run /artifacts in pi)");
			const res = await fetch(new URL("/mcp/call", session.bridgeUrl), {
				method: "POST",
				headers: { [BRIDGE_TOKEN_HEADER]: session.bridgeToken, "content-type": "application/json" },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(180_000),
			});
			const json = (await res.json()) as McpCallResult & { error?: string };
			if (!res.ok) throw new Error(json.error ?? `Bridge error ${res.status}`);
			const result: McpCallResult = { isError: json.isError, text: json.text, data: json.data };
			if (!result.isError && pending.valid) this.memory.cacheMcp(owner, pending.key, result, meta.updatedAt);
			return result;
		} finally {
			this.pending.delete(pending);
		}
	}
}
