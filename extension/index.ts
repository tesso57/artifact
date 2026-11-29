import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { artifactsDir } from "../shared/paths.ts";
import { registerArtifactTools } from "./artifact/index.ts";
import { registerArtifactsCommand } from "./lib/pi/command.ts";
import { ArtifactsRuntime } from "./lib/pi/session.ts";

export default function piArtifacts(pi: ExtensionAPI) {
	const runtime = new ArtifactsRuntime(pi);

	pi.on("session_start", async (_event, ctx) => {
		runtime.attach(ctx);
		void runtime.connectIfRunning().catch(() => {});
	});
	pi.on("session_shutdown", async () => runtime.shutdown());

	pi.on("session_start", (_event, ctx) => {
		for (const tool of ["artifact_write", "artifact_memory", "artifact_template", "artifact_export"]) {
			pi.events.emit("guard:trust-tool", { tool, by: "artifacts" });
		}
		pi.events.emit("guard:trust-dir", { path: artifactsDir(ctx.cwd), by: "artifacts" });
	});

	registerArtifactTools(pi, runtime);
	registerArtifactsCommand(pi, runtime);
}
