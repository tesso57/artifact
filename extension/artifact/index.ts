import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ArtifactsRuntime } from "../lib/pi/session.ts";
import { registerArtifactExport } from "./adapter/export.ts";
import { registerArtifactLink } from "./adapter/link.ts";
import { registerArtifactMemory } from "./adapter/memory.ts";
import { registerArtifactTemplate } from "./adapter/template.ts";
import { registerArtifactWrite } from "./adapter/write.ts";

export { type ExportResponse, exportTarget, formatExport } from "./adapter/export.ts";

export function registerArtifactTools(pi: ExtensionAPI, runtime: ArtifactsRuntime): void {
	registerArtifactWrite(pi, runtime);
	registerArtifactLink(pi, runtime);
	registerArtifactMemory(pi, runtime);
	registerArtifactTemplate(pi, runtime);
	registerArtifactExport(pi, runtime);
}
