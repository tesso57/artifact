import { randomUUID } from "node:crypto";
import { SHARED_SCOPE } from "../../../../shared/ids.ts";
import type { ArtifactMeta } from "../../../../shared/artifact.ts";
import { writeExportFile } from "../../export-file.ts";
import { withPathLock } from "../../path-lock.ts";
import { artifactPaths, readMeta } from "../adapter/files.ts";
import { bundleInWorker, renderHtml } from "../adapter/html.ts";
import type { Memory } from "../adapter/sqlite.ts";
import { artifactOwner } from "../domain/memory.ts";
import { snapshotOf } from "../domain/snapshot.ts";
import type { ExportResult } from "../model/export.ts";

export function collectSnapshot(memory: Memory, meta: Pick<ArtifactMeta, "id" | "instanceId" | "updatedAt" | "title" | "description" | "mcp">) {
	const data = memory.readExportData(artifactOwner(meta.instanceId), meta.updatedAt);
	return snapshotOf(meta, data.own, data.shared, data.mcp, Date.now(), randomUUID());
}

export async function exportArtifact(
	memory: Memory,
	meta: ArtifactMeta,
	entry: string,
	opts: { themeCss?: string; outFile?: string; overwrite?: boolean; aliasRoots?: string[] } = {},
): Promise<ExportResult> {
	const bundle = await bundleInWorker(entry, [entry], opts.aliasRoots ?? []);
	const snapshot = await withPathLock(artifactPaths(meta.id).dir, async () => {
		const current = await readMeta(meta.id);
		if (current?.instanceId !== meta.instanceId || current.updatedAt !== meta.updatedAt) {
			throw new Error(`Artifact "${meta.id}" changed during export. Export it again.`);
		}
		return collectSnapshot(memory, current);
	});
	const css = [bundle.css, opts.themeCss ?? ""].filter(Boolean).join("\n");
	const html = renderHtml({ title: meta.title, css, js: bundle.js, snapshot });
	const result: ExportResult = {
		html,
		bytes: Buffer.byteLength(html),
		embedded: {
			memoryKeys: snapshot.memory.filter((m) => m.scope === meta.id).map((m) => m.key),
			sharedKeys: snapshot.memory.filter((m) => m.scope === SHARED_SCOPE).map((m) => m.key),
			mcpCalls: Object.keys(snapshot.mcp),
		},
	};
	if (opts.outFile) {
		await writeExportFile(opts.outFile, html, opts.overwrite === true);
		result.file = opts.outFile;
	}
	return result;
}
