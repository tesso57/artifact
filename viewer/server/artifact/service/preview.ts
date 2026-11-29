import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { isValidRuntimeId } from "../../../../shared/ids.ts";
import type { ArtifactMeta } from "../../../../shared/artifact.ts";
import type { RuntimeError } from "../../../../shared/protocol.ts";
import type { Artifact } from "../model/artifact.ts";

const VIEWING_TTL_MS = 90_000;

export interface PreviewObservation {
	artifact: Pick<ArtifactMeta, "id" | "instanceId" | "updatedAt">;
	token: string;
	code: string;
	errors: RuntimeError[];
}

export class ArtifactPreviews {
	private observations = new Map<string, PreviewObservation>();
	private sources = new Map<string, PreviewObservation>();
	private viewing = new Map<string, number>();

	noteViewing(id: string): void {
		if (isValidRuntimeId(id)) this.viewing.set(id, performance.now());
	}

	isViewing(id: string): boolean {
		const lastSeen = this.viewing.get(id);
		return lastSeen !== undefined && lastSeen > performance.now() - VIEWING_TTL_MS;
	}

	forgetViewing(id: string): void {
		this.viewing.delete(id);
	}

	invalidate(id: string): void {
		this.sources.delete(id);
	}

	observe({ meta, code }: Artifact): PreviewObservation {
		const { id, instanceId, updatedAt } = meta;
		const observation = { artifact: { id, instanceId, updatedAt }, token: randomUUID(), code, errors: [] };
		this.observations.set(observation.token, observation);
		this.sources.set(id, observation);
		return observation;
	}

	finish(observation: PreviewObservation): void {
		this.observations.delete(observation.token);
		if (this.sources.get(observation.artifact.id) === observation) this.sources.delete(observation.artifact.id);
	}

	async loadSource(id: string, read: () => Promise<string>): Promise<{ code: string; token?: string } | undefined> {
		const observation = this.sources.get(id);
		if (!observation) return;
		const code = await read();
		const token = observation.code === code && this.sources.get(id) === observation ? observation.token : undefined;
		return { code, token };
	}

	reportError(id: string, token: string, message: string, stack?: string): void {
		const observation = this.observations.get(token);
		if (observation?.artifact.id !== id) return;
		const errors = observation.errors;
		errors.push({ message: message.slice(0, 2000), stack: stack?.slice(0, 4000), at: Date.now() });
		if (errors.length > 10) errors.shift();
	}
}
