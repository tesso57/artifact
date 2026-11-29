import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { build, type Plugin, type Rollup } from "vite";
import { runtimeNeedsPreserveSymlinks } from "../../../../shared/node.ts";
import { PACKAGE_ROOT } from "../../../../shared/paths.ts";
import type { ArtifactSnapshot } from "../model/export.ts";
import { piArtifactsPlugin } from "../../plugin.ts";
import { filesystemPolicy, sharedResolve, VIEWER_DIR } from "../../vite-shared.ts";
import { needsVirtualModule } from "../../virtual-modules.ts";

const ENTRY = "virtual:pi-artifact-export";
const VIRTUAL_ARTIFACT = "/__pi_virtual_export__/artifact.tsx";

export function escapeInlineScript(code: string): string {
	return code.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
}

export function renderHtml(opts: { title: string; css: string; js: string; snapshot: ArtifactSnapshot }): string {
	const data = JSON.stringify(JSON.stringify(opts.snapshot)).replace(/</g, "\\u003c");
	const title = opts.title.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<meta name="generator" content="pi-artifacts" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; form-action 'none'; base-uri 'none'" />
<title>${title}</title>
<style>${opts.css.replace(/<\/(style)/gi, "<\\/$1")}</style>
<script>window.__PI_ARTIFACT__ = JSON.parse(${data});</script>
</head>
<body class="min-h-dvh">
<div id="root"></div>
<script type="module">${escapeInlineScript(opts.js)}</script>
</body>
</html>
`;
}

function entryPlugin(artifactEntry: string): Plugin {
	return {
		name: "pi-artifact-export-entry",
		resolveId: (id) => id === ENTRY ? `\0${ENTRY}` : id === VIRTUAL_ARTIFACT ? VIRTUAL_ARTIFACT : undefined,
		load: async (id) => {
			if (id === VIRTUAL_ARTIFACT) return readFile(artifactEntry, "utf8");
			if (id === `\0${ENTRY}`) return `import { mount } from ${JSON.stringify(join(VIEWER_DIR, "src/export/entry.tsx"))};
import Artifact from ${JSON.stringify(needsVirtualModule(artifactEntry) ? VIRTUAL_ARTIFACT : artifactEntry)};
mount(Artifact);`;
		},
	};
}

export async function bundleArtifact(entry: string, sources: string[], aliasRoots: string[] = []): Promise<{ js: string; css: string }> {
	const output = (await build({
		configFile: false,
		root: VIEWER_DIR,
		mode: "production",
		logLevel: "warn",
		server: { fs: filesystemPolicy(aliasRoots) },
		resolve: { ...sharedResolve([
			{ find: /^@\/sdk\/backend$/, replacement: join(VIEWER_DIR, "src/export/static-backend.ts") },
		]), preserveSymlinks: aliasRoots.length > 0 || runtimeNeedsPreserveSymlinks(PACKAGE_ROOT) },
		plugins: [entryPlugin(entry), piArtifactsPlugin({ sources, virtualSource: needsVirtualModule(entry) ? { id: VIRTUAL_ARTIFACT, file: entry } : undefined }), tailwindcss(), viteReact()],
		build: {
			write: false,
			outDir: join(dirname(entry), ".export"),
			emptyOutDir: false,
			cssCodeSplit: false,
			modulePreload: false,
			assetsInlineLimit: Number.MAX_SAFE_INTEGER,
			reportCompressedSize: false,
			rollupOptions: {
				input: ENTRY,
				output: { codeSplitting: false, format: "es" } as Rollup.OutputOptions,
			},
		},
	})) as Rollup.RollupOutput | Rollup.RollupOutput[];

	const files = (Array.isArray(output) ? output : [output]).flatMap((o) => o.output);
	const js = files
		.filter((f): f is Rollup.OutputChunk => f.type === "chunk")
		.map((c) => c.code)
		.join("\n");
	const css = files
		.filter((f): f is Rollup.OutputAsset => f.type === "asset" && f.fileName.endsWith(".css"))
		.map((a) => String(a.source))
		.join("\n");
	if (!js) throw new Error("Export produced no JavaScript");
	return { js, css };
}

export function bundleInWorker(entry: string, sources: string[], aliasRoots: string[]): Promise<{ js: string; css: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [...process.execArgv, join(VIEWER_DIR, "server", "export-worker.ts")], {
			cwd: VIEWER_DIR,
			env: { ...process.env, NODE_ENV: "production" },
			stdio: ["pipe", "pipe", "pipe"],
		});
		let out = "";
		let err = "";
		child.stdout.on("data", (d: Buffer) => (out += d));
		child.stderr.on("data", (d: Buffer) => (err += d));
		child.on("error", reject);
		child.on("close", (code) => {
			if (code === 0) {
				try {
					return resolve(JSON.parse(out) as { js: string; css: string });
				} catch {}
			}
			reject(new Error(err.trim().split("\n").slice(-15).join("\n") || `Export worker exited with code ${code}`));
		});
		child.stdin.end(JSON.stringify({ entry, sources, aliasRoots }));
	});
}
