import { assertMemoryScope, SHARED_SCOPE, TEMPLATE_PREFIX } from "../../../../shared/ids.ts";
import type { ArtifactCaller } from "../../../../shared/artifact.ts";
import type { MemorySnapshot } from "../../../../shared/protocol.ts";
import { withPathLock } from "../../path-lock.ts";
import { artifactPaths, readMeta } from "../adapter/files.ts";
import type { Memory } from "../adapter/sqlite.ts";
import { artifactOwner } from "../domain/memory.ts";

export class ArtifactMemory {
	private readonly memory: Memory;

	constructor(memory: Memory) {
		this.memory = memory;
	}

	async get(scope: string, key: string, from?: ArtifactCaller): Promise<unknown> {
		if (scope === SHARED_SCOPE && from) {
			return this.withOwner(from.id, from, false, (owner) => {
				const value = this.memory.get(scope, key);
				if (owner && value !== undefined) this.memory.noteSharedRead(owner, key);
				return value;
			});
		}
		return this.withOwner(scope, from, false, (owner) => owner ? this.memory.get(owner, key) : undefined);
	}

	async list(scope: string, prefix?: string, from?: ArtifactCaller) {
		if (scope === SHARED_SCOPE && from) {
			return this.withOwner(from.id, from, false, (owner) => {
				const entries = this.memory.list(scope, prefix);
				if (owner) for (const entry of entries) this.memory.noteSharedRead(owner, entry.key);
				return entries;
			});
		}
		return this.withOwner(scope, from, false, (owner) => owner ? this.memory.list(owner, prefix) : []);
	}

	async set(scope: string, key: string, value: unknown, from?: ArtifactCaller) {
		return this.withOwner(scope, from, value !== undefined, (owner) => {
			if (owner) return this.memory.set(owner, key, value);
			return { scope, key, value, updatedAt: Date.now() };
		});
	}

	async compareAndSet(scope: string, key: string, expected: MemorySnapshot, value: unknown, from?: ArtifactCaller) {
		return this.withOwner(scope, from, value !== undefined && !expected.found, (owner) => {
			return owner ? this.memory.compareAndSet(owner, key, expected, value) : !expected.found;
		});
	}

	async delete(scope: string, key: string, from?: ArtifactCaller) {
		return this.withOwner(scope, from, false, (owner) => owner ? this.memory.delete(owner, key) : false);
	}

	private async withOwner<T>(scope: string, from: ArtifactCaller | undefined, reserve: boolean, operation: (owner?: string) => T): Promise<T> {
		assertMemoryScope(scope);
		if (scope === SHARED_SCOPE || scope.startsWith(TEMPLATE_PREFIX)) return operation(scope);
		return withPathLock(artifactPaths(scope).dir, async () => {
			const meta = await readMeta(scope);
			if (from?.id === scope && from.instanceId !== meta?.instanceId) {
				throw new Error(`Artifact "${scope}" has been replaced or deleted. Open it again to use its memory.`);
			}
			const instanceId = meta?.instanceId ?? (reserve ? this.memory.reserveInstanceId(scope) : this.memory.pendingInstanceId(scope));
			return operation(instanceId ? artifactOwner(instanceId) : undefined);
		});
	}
}
