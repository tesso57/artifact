import type { ArtifactSnapshot } from "../../server/artifact/model/export.ts";

declare global {
	interface Window {
		__PI_ARTIFACT__?: ArtifactSnapshot;
	}
}
