import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { assertArtifactId, isValidId, slugify } from "../../../../shared/ids.ts";
import { artifactsDir } from "../../../../shared/paths.ts";
import { type ArtifactMeta, ArtifactMetaSchema } from "../../../../shared/artifact.ts";
import { withPathLock } from "../../path-lock.ts";
import { assertRealDirectory, readExistingFile, writeSourceFile } from "../../safe-file.ts";
import { saveArtifact } from "../domain/artifact.ts";
import type { Artifact, WriteArtifactInput } from "../model/artifact.ts";

export function artifactPaths(id: string, root = artifactsDir()) {
	assertArtifactId(id);
	const dir = join(root, id);
	return { dir, entry: join(dir, "index.tsx"), meta: join(dir, "meta.json") };
}

async function writeAtomic(file: string, data: string) {
	const tmp = `${file}.${process.pid}.tmp`;
	const handle = await open(tmp, "wx");
	try {
		try { await handle.writeFile(data, "utf8"); } finally { await handle.close(); }
		await rename(tmp, file);
	} catch (error) {
		try { await rm(tmp, { force: true }); }
		catch (cleanupError) { throw new AggregateError([error, cleanupError], `Could not remove temporary metadata ${tmp}`); }
		throw error;
	}
}

export async function writeArtifact(
	input: WriteArtifactInput,
	root = artifactsDir(),
	hooks?: {
		beforeWrite?: (id: string) => void;
		pendingInstanceId?: (id: string) => string | undefined;
		afterWrite?: (artifact: Artifact) => Promise<void>;
	},
): Promise<{ meta: ArtifactMeta; created: boolean }> {
	const writeLocked = async (id: string, onCommitted?: () => void) => {
		const paths = artifactPaths(id, root);
		hooks?.beforeWrite?.(id);
		const previous = await readMeta(id, root);
		const created = previous === undefined;
		const artifact = saveArtifact(id, previous, input, Date.now(), () => hooks?.pendingInstanceId?.(id) ?? randomUUID());
		await mkdir(paths.dir, { recursive: true });
		await assertRealDirectory(paths.dir);
		if (created) {
			const present = async (path: string) => {
				try {
					const info = await lstat(path);
					if (info.isSymbolicLink()) throw new Error(`Refusing symbolic link file: ${path}`);
					return true;
				}
				catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
			};
			if (await present(paths.meta) || await present(paths.entry)) {
				throw new Error(`Cannot write artifact "${id}": existing metadata is missing or invalid; preserve and repair its files first`);
			}
		}
		{
			const oldCode = await readExistingFile(paths.entry);
			try {
				await writeSourceFile(paths.entry, artifact.code);
				await writeAtomic(paths.meta, `${JSON.stringify(artifact.meta, null, 2)}\n`);
			} catch (error) {
				try {
					if (oldCode === undefined) await rm(paths.entry, { force: true });
					else await writeSourceFile(paths.entry, oldCode);
				} catch (rollbackError) {
					throw new AggregateError([error, rollbackError], `Could not restore artifact code at ${paths.entry}`);
				}
				throw error;
			}
		}
		onCommitted?.();
		try { await hooks?.afterWrite?.(artifact); }
		catch (error) { throw new Error(`Artifact "${id}" was saved, but a post-save check failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); }
		return { meta: artifact.meta, created };
	};
	if (input.id !== undefined) {
		const { id } = input;
		return withPathLock(artifactPaths(id, root).dir, () => writeLocked(id));
	}
	await mkdir(root, { recursive: true });
	const base = slugify(input.title);
	for (let n = 1; ; n++) {
		const suffix = `-${n}`;
		const id = n === 1 ? base : `${base.slice(0, 64 - suffix.length)}${suffix}`;
		const { dir } = artifactPaths(id, root);
		const result = await withPathLock(dir, async () => {
			try {
				await mkdir(dir);
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code === "EEXIST") return undefined;
				throw error;
			}
			let committed = false;
			try {
				return await writeLocked(id, () => { committed = true; });
			} catch (error) {
				if (!committed) {
					try {
						await rm(dir, { recursive: true, force: true });
					} catch (cleanupError) {
						throw new AggregateError([error, cleanupError], `Could not remove failed artifact directory ${dir}`);
					}
				}
				throw error;
			}
		});
		if (result) return result;
	}
}

const StoredArtifactMetaSchema = ArtifactMetaSchema.loose().partial({ instanceId: true });

async function readStoredMeta(id: string, root: string) {
	if (!isValidId(id)) return undefined;
	const file = join(root, id, "meta.json");
	if (!existsSync(file)) return undefined;
	try {
		const data = await readExistingFile(file);
		if (!data) return undefined;
		const parsed = StoredArtifactMetaSchema.safeParse(JSON.parse(data.toString("utf8")));
		return parsed.success && parsed.data.id === id ? parsed.data : undefined;
	} catch {
		return undefined;
	}
}

export async function readMeta(id: string, root = artifactsDir()): Promise<ArtifactMeta | undefined> {
	const meta = await readStoredMeta(id, root);
	if (!meta?.instanceId) return undefined;
	return { ...meta, instanceId: meta.instanceId };
}

export async function assignMissingInstanceIds(root: string): Promise<void> {
	if (!existsSync(root)) return;
	for (const entry of await readdir(root, { withFileTypes: true })) {
		if (!entry.isDirectory() || !isValidId(entry.name) || entry.name === "shared" || entry.name.startsWith("template-")) continue;
		const path = artifactPaths(entry.name, root);
		await withPathLock(path.dir, async () => {
			const meta = await readStoredMeta(entry.name, root);
			if (meta && !meta.instanceId) await writeAtomic(path.meta, `${JSON.stringify({ ...meta, instanceId: randomUUID() }, null, 2)}\n`);
		});
	}
}

export async function readAvailableMeta(id: string, root = artifactsDir()): Promise<ArtifactMeta | undefined> {
	const paths = artifactPaths(id, root);
	try {
		await assertRealDirectory(paths.dir);
		if (!(await lstat(paths.entry)).isFile()) return undefined;
		return await readMeta(id, root);
	} catch { return undefined; }
}

export async function listArtifacts(root = artifactsDir()): Promise<ArtifactMeta[]> {
	if (!existsSync(root)) return [];
	const entries = await readdir(root, { withFileTypes: true });
	const metas = await Promise.all(entries.filter((e) => e.isDirectory()).map((e) => readMeta(e.name, root)));
	return metas.filter((m): m is ArtifactMeta => !!m).sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function deleteArtifact(
	id: string,
	root = artifactsDir(),
	hooks?: { beforeDelete?: (meta: ArtifactMeta) => void; afterDelete?: (deleted: boolean, meta?: ArtifactMeta) => void },
): Promise<boolean> {
	const { dir } = artifactPaths(id, root);
	return withPathLock(dir, async () => {
		const exists = existsSync(dir);
		const meta = exists ? await readMeta(id, root) : undefined;
		if (exists) {
			if (meta) hooks?.beforeDelete?.(meta);
			await rm(dir, { recursive: true, force: true });
		}
		try { hooks?.afterDelete?.(exists, meta); }
		catch (error) {
			if (!exists) throw error;
			throw new Error(`Artifact "${id}" files were deleted, but cleanup failed: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
		return exists;
	});
}
