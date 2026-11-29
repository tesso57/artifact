import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { artifactsDir, memoryDbPath } from "../../../../shared/paths.ts";
import type { ArtifactMeta } from "../../../../shared/artifact.ts";
import { artifactOwner } from "../domain/memory.ts";
import { assignMissingInstanceIds, listArtifacts } from "./files.ts";
import { hasMemoryTable, Memory, MEMORY_SCHEMA_VERSION, memorySchemaVersion } from "./sqlite.ts";

function assignMemoryOwners(db: DatabaseSync, artifacts: ArtifactMeta[]): void {
	const instanceIds = new Set(artifacts.map((artifact) => artifact.instanceId));
	if (instanceIds.size !== artifacts.length) throw new Error("Cannot assign artifact memory: multiple artifacts have the same instance ID");

	db.exec("PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE;");
	try {
		if (memorySchemaVersion(db) === 0 && hasMemoryTable(db)) {
			db.exec(`
				ALTER TABLE mcp_cache RENAME COLUMN artifact_id TO owner;
				ALTER TABLE mcp_cache ADD COLUMN artifact_updated_at INTEGER;
				ALTER TABLE shared_reads RENAME COLUMN artifact_id TO owner;
				CREATE TABLE pending_memory (id TEXT PRIMARY KEY, instance_id TEXT UNIQUE NOT NULL);
			`);
			const assignMemory = db.prepare("UPDATE memory SET scope = ? WHERE scope = ?");
			const assignReads = db.prepare("UPDATE shared_reads SET owner = ? WHERE owner = ?");
			for (const artifact of artifacts) {
				const owner = artifactOwner(artifact.instanceId);
				assignMemory.run(owner, artifact.id);
				assignReads.run(owner, artifact.id);
			}
			db.exec(`
				UPDATE memory SET scope = 'unassigned:' || scope
				WHERE scope <> 'shared' AND substr(scope, 1, 9) <> 'template-' AND substr(scope, 1, 9) <> 'artifact:';
				UPDATE shared_reads SET owner = 'unassigned:' || owner
				WHERE substr(owner, 1, 9) <> 'template-' AND substr(owner, 1, 9) <> 'artifact:';
				DELETE FROM mcp_cache WHERE substr(owner, 1, 9) <> 'template-';
				PRAGMA user_version = ${MEMORY_SCHEMA_VERSION};
			`);
		}
		db.exec("COMMIT");
	} catch (error) {
		try { db.exec("ROLLBACK"); }
		catch (rollbackError) { throw new AggregateError([error, rollbackError], "Could not roll back artifact memory conversion"); }
		throw error;
	}
}

export async function openArtifactMemory(path = memoryDbPath(), root = artifactsDir()): Promise<Memory> {
	if (!existsSync(path)) {
		await assignMissingInstanceIds(root);
		return new Memory(path);
	}
	const db = new DatabaseSync(path);
	try {
		if (memorySchemaVersion(db) === 0) {
			await assignMissingInstanceIds(root);
			if (hasMemoryTable(db)) assignMemoryOwners(db, await listArtifacts(root));
		}
	} finally {
		db.close();
	}
	return new Memory(path);
}
