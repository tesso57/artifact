import type { ArtifactMeta } from "../../../../shared/artifact.ts";
import { artifactPaths, deleteArtifact, writeArtifact } from "../adapter/files.ts";
import type { Memory } from "../adapter/sqlite.ts";
import { artifactOwner } from "../domain/memory.ts";
import type { ArtifactWriteResult, WriteArtifactInput } from "../model/artifact.ts";
import { ArtifactPreviews, type PreviewObservation } from "./preview.ts";

type ArtifactEffects = {
	invalidateMcpCalls(id: string): void;
	memoryChanged(id: string): void;
	preparePreview(meta: ArtifactMeta): Promise<{ compileError?: string; reload(): Promise<void> }>;
};

export class ArtifactService {
	readonly previews = new ArtifactPreviews();
	private readonly memory: Memory;
	private readonly effects: ArtifactEffects;

	constructor(memory: Memory, effects: ArtifactEffects) {
		this.memory = memory;
		this.effects = effects;
	}

	async write(input: WriteArtifactInput, waitForRuntimeMs = 2500): Promise<ArtifactWriteResult> {
		let observation: PreviewObservation | undefined;
		try {
			let compileError: string | undefined;
			const { meta, created } = await writeArtifact(input, undefined, {
				beforeWrite: (id) => this.previews.invalidate(id),
				pendingInstanceId: (id) => this.memory.pendingInstanceId(id),
				afterWrite: async (artifact) => {
					const { id, instanceId } = artifact.meta;
					this.effects.invalidateMcpCalls(id);
					this.memory.consumePending(id, instanceId);
					this.memory.clearArtifactMcp(artifactOwner(instanceId));
					const preview = await this.effects.preparePreview(artifact.meta);
					compileError = preview.compileError;
					if (compileError || !this.previews.isViewing(id)) return;
					observation = this.previews.observe(artifact);
					await preview.reload();
				},
			});
			if (observation && waitForRuntimeMs > 0) await new Promise((resolve) => setTimeout(resolve, waitForRuntimeMs));
			return { meta, created, path: artifactPaths(meta.id).entry, compileError, runtimeErrors: observation?.errors ?? [], observed: !!observation };
		} finally {
			if (observation) this.previews.finish(observation);
		}
	}

	async delete(id: string): Promise<boolean> {
		return deleteArtifact(id, undefined, {
			beforeDelete: ({ instanceId }) => {
				if (this.memory.pendingInstanceId(id) === instanceId) this.memory.consumePending(id, instanceId);
			},
			afterDelete: (deleted, meta) => {
				this.effects.invalidateMcpCalls(id);
				if (!deleted) return;
				this.previews.invalidate(id);
				try {
					if (meta) this.memory.forget(artifactOwner(meta.instanceId));
				} finally {
					this.effects.memoryChanged(id);
				}
			},
		});
	}
}
