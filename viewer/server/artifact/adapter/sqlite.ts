import { chmodSync, mkdirSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import { SHARED_SCOPE } from "../../../../shared/ids.ts";
import { memoryDbPath } from "../../../../shared/paths.ts";
import { memoryMatches, type McpCallResult, type MemorySnapshot } from "../../../../shared/protocol.ts";

const require = createRequire(import.meta.url);
export const MEMORY_SCHEMA_VERSION = 1;

export function memorySchemaVersion(db: DatabaseSyncType): number {
	return (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
}

export function hasMemoryTable(db: DatabaseSyncType): boolean {
	return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'memory'").get();
}

interface MemoryEntry {
	scope: string;
	key: string;
	value: unknown;
	updatedAt: number;
}

export class Memory {
	private db: DatabaseSyncType;

	constructor(path = memoryDbPath()) {
		if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
		this.db = new DatabaseSync(path);
		try {
			const version = memorySchemaVersion(this.db);
			if (version !== MEMORY_SCHEMA_VERSION && (version !== 0 || hasMemoryTable(this.db))) {
				throw new Error(`Unsupported artifact memory schema ${version} at ${path}`);
			}
			if (path !== ":memory:") {
				for (const f of [path, `${path}-wal`, `${path}-shm`]) {
					try {
						chmodSync(f, 0o600);
					} catch {}
				}
			}
			this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL;");
			if (version === 0) this.db.exec(`
			BEGIN IMMEDIATE;
			CREATE TABLE IF NOT EXISTS memory (
				scope TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL,
				PRIMARY KEY (scope, key)
			);
			CREATE TABLE IF NOT EXISTS mcp_cache (
				owner TEXT NOT NULL, call TEXT NOT NULL, result TEXT NOT NULL, updated_at INTEGER NOT NULL,
				artifact_updated_at INTEGER,
				PRIMARY KEY (owner, call)
			);
			CREATE TABLE IF NOT EXISTS shared_reads (
				owner TEXT NOT NULL, key TEXT NOT NULL,
				PRIMARY KEY (owner, key)
			);
			CREATE TABLE IF NOT EXISTS pending_memory (
				id TEXT PRIMARY KEY, instance_id TEXT UNIQUE NOT NULL
			);
			PRAGMA user_version = ${MEMORY_SCHEMA_VERSION};
			COMMIT;
			`);
		} catch (error) {
			this.db.close();
			throw error;
		}
	}

	pendingInstanceId(id: string): string | undefined {
		const row = this.db.prepare("SELECT instance_id FROM pending_memory WHERE id = ?").get(id) as { instance_id: string } | undefined;
		return row?.instance_id;
	}

	reserveInstanceId(id: string): string {
		const existing = this.pendingInstanceId(id);
		if (existing) return existing;
		this.db.prepare("INSERT INTO pending_memory (id, instance_id) VALUES (?, ?) ON CONFLICT(id) DO NOTHING").run(id, randomUUID());
		return this.pendingInstanceId(id)!;
	}

	consumePending(id: string, instanceId: string): void {
		this.db.prepare("DELETE FROM pending_memory WHERE id = ? AND instance_id = ?").run(id, instanceId);
	}

	get<T = unknown>(scope: string, key: string): T | undefined {
		const row = this.db.prepare("SELECT value FROM memory WHERE scope = ? AND key = ?").get(scope, key) as
			| { value: string }
			| undefined;
		return row ? (JSON.parse(row.value) as T) : undefined;
	}

	set(scope: string, key: string, value: unknown): MemoryEntry {
		const updatedAt = Date.now();
		if (value === undefined) {
			this.delete(scope, key);
		} else {
			this.db
				.prepare(
					`INSERT INTO memory (scope, key, value, updated_at) VALUES (?, ?, ?, ?)
					 ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
				)
				.run(scope, key, JSON.stringify(value), updatedAt);
		}
		return { scope, key, value, updatedAt };
	}

	delete(scope: string, key: string): boolean {
		return this.db.prepare("DELETE FROM memory WHERE scope = ? AND key = ?").run(scope, key).changes > 0;
	}

	compareAndSet(scope: string, key: string, expected: MemorySnapshot, value: unknown): boolean {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			const matches = memoryMatches(this.get(scope, key), expected);
			if (matches) this.set(scope, key, value);
			this.db.exec("COMMIT");
			return matches;
		} catch (error) {
			try { this.db.exec("ROLLBACK"); }
			catch (rollbackError) { throw new AggregateError([error, rollbackError], "Could not roll back memory update"); }
			throw error;
		}
	}

	list(scope: string, prefix = ""): MemoryEntry[] {
		const rows = this.db
			.prepare("SELECT CAST(key AS BLOB) AS key, value, updated_at FROM memory WHERE scope = ? AND substr(CAST(key AS BLOB), 1, length(CAST(? AS BLOB))) = CAST(? AS BLOB) ORDER BY key")
			.all(scope, prefix, prefix) as { key: Uint8Array; value: string; updated_at: number }[];
		return rows.map((r) => ({ scope, key: Buffer.from(r.key).toString("utf8"), value: JSON.parse(r.value), updatedAt: r.updated_at }));
	}

	noteSharedRead(owner: string, key: string): void {
		this.db.prepare("INSERT OR IGNORE INTO shared_reads (owner, key) VALUES (?, ?)").run(owner, key);
	}

	listReadShared(owner: string): MemoryEntry[] {
		const rows = this.db.prepare(`
			SELECT CAST(memory.key AS BLOB) AS key, memory.value, memory.updated_at
			FROM shared_reads AS reads
			CROSS JOIN memory
			WHERE reads.owner = ? AND memory.scope = ? AND memory.key = reads.key
			ORDER BY reads.key
		`).all(owner, SHARED_SCOPE) as { key: Uint8Array; value: string; updated_at: number }[];
		return rows.map((r) => ({ scope: SHARED_SCOPE, key: Buffer.from(r.key).toString("utf8"), value: JSON.parse(r.value), updatedAt: r.updated_at }));
	}

	cacheMcp(owner: string, call: string, result: McpCallResult, artifactUpdatedAt?: number): void {
		this.db
			.prepare(
				`INSERT INTO mcp_cache (owner, call, result, updated_at, artifact_updated_at) VALUES (?, ?, ?, ?, ?)
				 ON CONFLICT(owner, call) DO UPDATE SET result = excluded.result, updated_at = excluded.updated_at, artifact_updated_at = excluded.artifact_updated_at`,
			)
			.run(owner, call, JSON.stringify({ isError: false, text: result.text, data: result.data }), Date.now(), artifactUpdatedAt ?? null);
	}

	clearMcp(owner: string, call: string): void {
		this.db.prepare("DELETE FROM mcp_cache WHERE owner = ? AND call = ?").run(owner, call);
	}

	clearArtifactMcp(owner: string): void {
		this.db.prepare("DELETE FROM mcp_cache WHERE owner = ?").run(owner);
	}

	mcpCache(owner: string, artifactUpdatedAt?: number): Record<string, McpCallResult> {
		const rows = this.db.prepare("SELECT call, result FROM mcp_cache WHERE owner = ? AND (? IS NULL OR artifact_updated_at = ?)")
			.all(owner, artifactUpdatedAt ?? null, artifactUpdatedAt ?? null) as {
			call: string;
			result: string;
		}[];
		return Object.fromEntries(rows.map((r) => [r.call, JSON.parse(r.result) as McpCallResult]));
	}

	readExportData(owner: string, artifactUpdatedAt: number) {
		this.db.exec("BEGIN");
		try {
			const data = {
				own: this.list(owner),
				shared: this.listReadShared(owner),
				mcp: this.mcpCache(owner, artifactUpdatedAt),
			};
			this.db.exec("COMMIT");
			return data;
		} catch (error) {
			try { this.db.exec("ROLLBACK"); }
			catch (rollbackError) { throw new AggregateError([error, rollbackError], "Could not end the artifact export read transaction"); }
			throw error;
		}
	}

	forget(owner: string): void {
		this.db.exec("BEGIN IMMEDIATE");
		try {
			this.db.prepare("DELETE FROM memory WHERE scope = ?").run(owner);
			this.db.prepare("DELETE FROM mcp_cache WHERE owner = ?").run(owner);
			this.db.prepare("DELETE FROM shared_reads WHERE owner = ?").run(owner);
			this.db.exec("COMMIT");
		} catch (error) {
			try { this.db.exec("ROLLBACK"); }
			catch (rollbackError) { throw new AggregateError([error, rollbackError], "Could not roll back artifact memory cleanup"); }
			throw error;
		}
	}

	close(): void {
		this.db.close();
	}
}
