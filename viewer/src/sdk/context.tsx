import { createContext, useContext } from "react";
import type { ArtifactCaller } from "../../../shared/artifact.ts";

export interface ArtifactInfo {
	id: string;
	instanceId?: string;
	updatedAt?: number;
	title: string;
	description?: string;
	mcp?: readonly string[];
}

export const ArtifactContext = createContext<ArtifactInfo | null>(null);

export function useArtifact(): ArtifactInfo {
	const info = useContext(ArtifactContext);
	if (!info) throw new Error("useArtifact() must be used inside an artifact");
	return info;
}

let current: ArtifactCaller | undefined;

export function setCurrentArtifact(artifact: ArtifactCaller | undefined): void {
	current = artifact;
}

export function currentArtifact(): ArtifactCaller | undefined {
	return current;
}
