import { createServerFn } from "@tanstack/react-start";
import type { DaemonContext } from "../../server/context.ts";
import { assertMemoryKey, isValidId, isValidRuntimeId } from "../../../shared/ids.ts";
import type { ArtifactCaller } from "../../../shared/artifact.ts";
import type { MemorySnapshot } from "../../../shared/protocol.ts";

const ctx = () => {
	const c = (globalThis as Record<symbol, unknown>)[Symbol.for("pi-artifacts.daemon")] as DaemonContext | undefined;
	if (!c) throw new Error("The viewer must run inside the pi-artifacts daemon");
	return c;
};

function id(v: unknown): string {
	if (!isValidId(v)) throw new Error(`Invalid id ${JSON.stringify(v)}`);
	return v;
}

function runtimeId(v: unknown): string {
	if (!isValidRuntimeId(v)) throw new Error(`Invalid id ${JSON.stringify(v)}`);
	return v;
}


export const listArtifactsFn = createServerFn({ method: "GET" }).handler(() => ctx().listArtifacts());

export const getArtifactFn = createServerFn({ method: "GET" })
	.validator(id)
	.handler(({ data }) => ctx().artifactView(data));

export const getTemplatePreviewFn = createServerFn({ method: "GET" })
	.validator(id)
	.handler(({ data }) => ctx().templateView(data));

export const getCodeFn = createServerFn({ method: "GET" })
	.validator((d: { moduleUrl: string }) => ({ moduleUrl: String(d.moduleUrl) }))
	.handler(({ data }) => ctx().moduleSource(data.moduleUrl));

export const exportArtifactFn = createServerFn({ method: "POST" })
	.validator(id)
	.handler(async ({ data }) => {
		const r = await ctx().exportArtifact(data);
		return { html: r.html, bytes: r.bytes, fileName: `${data}.html`, embedded: r.embedded };
	});


export const pingFn = createServerFn({ method: "POST" })
	.validator(runtimeId)
	.handler(({ data }) => {
		ctx().artifacts.previews.noteViewing(data);
		return null;
	});

export const reportErrorFn = createServerFn({ method: "POST" })
	.validator((d: { id: string; token: string; message: string; stack?: string }) => ({
		id: runtimeId(d.id), token: String(d.token), message: String(d.message), stack: typeof d.stack === "string" ? d.stack : undefined,
	}))
	.handler(({ data }) => {
		ctx().artifacts.previews.reportError(data.id, data.token, data.message, data.stack);
		return null;
	});


type Scoped = { scope: string; key: string; from?: ArtifactCaller };

function scoped<T extends { key: unknown }>(d: T, forWrite = false): T & { key: string } {
	assertMemoryKey(d.key, forWrite);
	return d as T & { key: string };
}

export const memoryGetFn = createServerFn({ method: "POST" })
	.validator((d: Scoped) => scoped(d))
	.handler(async ({ data }) => {
		const value = await ctx().artifactMemory.get(data.scope, data.key, data.from);
		return { found: value !== undefined, value: (value ?? null) as never };
	});

export const memorySetFn = createServerFn({ method: "POST" })
	.validator((d: Scoped & { value: unknown }) => scoped(d, d.value !== undefined))
	.handler(async ({ data }) => {
		const c = ctx();
		const entry = await c.artifactMemory.set(data.scope, data.key, data.value, data.from);
		c.memoryChanged(data.scope);
		return { updatedAt: entry.updatedAt };
	});

export const memoryCompareSetFn = createServerFn({ method: "POST" })
	.validator((d: Scoped & { expected: MemorySnapshot; value?: unknown }) => {
		scoped(d, d.value !== undefined);
		if (!d.expected || typeof d.expected.found !== "boolean" || (d.expected.found && d.expected.value === undefined)) throw new Error("Invalid expected memory value");
		return d;
	})
	.handler(async ({ data }) => {
		const c = ctx();
		const updated = await c.artifactMemory.compareAndSet(data.scope, data.key, data.expected, data.value, data.from);
		if (updated) c.memoryChanged(data.scope);
		return { updated };
	});

export const memoryDeleteFn = createServerFn({ method: "POST" })
	.validator((d: Scoped) => scoped(d))
	.handler(async ({ data }) => {
		const c = ctx();
		const deleted = await c.artifactMemory.delete(data.scope, data.key, data.from);
		c.memoryChanged(data.scope);
		return { deleted };
	});

export const memoryListFn = createServerFn({ method: "POST" })
	.validator((d: { scope: string; prefix?: string; from?: ArtifactCaller }) => d)
	.handler(async ({ data }) => {
		const entries = await ctx().artifactMemory.list(data.scope, data.prefix, data.from);
		return entries.map((e) => ({ key: e.key, value: e.value as never, updatedAt: e.updatedAt }));
	});


export const mcpStatusFn = createServerFn({ method: "GET" }).handler(() => ctx().mcpStatus());

export const mcpListToolsFn = createServerFn({ method: "GET" }).handler(async () =>
	(await ctx().mcpTools()).map((t) => ({ ...t, inputSchema: t.inputSchema as never })),
);

export const mcpCallFn = createServerFn({ method: "POST" })
	.validator((d: { name: string; args?: Record<string, unknown>; caller: ArtifactCaller }) => d)
	.handler(async ({ data }) => {
		const r = await ctx().mcp.call(data.caller.id, data.name, data.args ?? {}, data.caller);
		const { data: resultData, ...rest } = r;
		return resultData === undefined ? rest : { ...rest, data: resultData as never };
	});
