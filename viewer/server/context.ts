import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { readFile } from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve as resolvePath, sep } from "node:path";
import { normalizePath, type ViteDevServer } from "vite";
import { assertArtifactId, isValidId, TEMPLATE_PREFIX } from "../../shared/ids.ts";
import { artifactsDir, BUNDLED_TEMPLATES_DIR, designDir, fsUrl, PACKAGE_ROOT, stateDir, userTemplatesDir } from "../../shared/paths.ts";
import type { ArtifactMeta } from "../../shared/artifact.ts";
import {
	SESSION_COOKIE,
	BRIDGE_TOKEN_HEADER,
	type McpToolInfo,
} from "../../shared/protocol.ts";
import { MEMORY_CHANGED_EVENT, TEMPLATE_CHANGED_EVENT } from "../src/lib/events.ts";
import { ArtifactMcp, ArtifactMemory, ArtifactService, artifactPaths, exportArtifact, type ExportResult, listArtifacts, type Memory, type McpCaller, readMeta } from "./artifact/index.ts";
import { SessionRegistry } from "./sessions.ts";
import { getTemplate } from "./templates.ts";
import { VIEWER_DIR } from "./vite-shared.ts";
import { needsVirtualModule, parseVirtualModuleUrl, virtualModuleUrl } from "./virtual-modules.ts";
import { RuntimeAliases } from "./runtime-aliases.ts";

const CONTEXT_KEY = Symbol.for("pi-artifacts.daemon");
function localPath(next: string): string {
	return /^\/(?![/\\])[^\s\\\u0000-\u001f\u007f]*$/.test(next) ? next : "/";
}

const BROWSER_SESSION_TTL_MS = 7 * 24 * 3600_000;

export class DaemonContext {
	readonly memory: Memory;
	readonly artifactMemory: ArtifactMemory;
	readonly artifacts: ArtifactService;
	readonly mcp: ArtifactMcp;
	readonly sessions = new SessionRegistry();
	readonly secret = randomBytes(24).toString("base64url");
	server: ViteDevServer | undefined;
	port = 0;
	lastActivity = performance.now();
	onShutdown: () => void = () => process.exit(0);
	private links = new Map<string, { next: string }>();
	private spentLinks = new Map<string, { exp: number; next: string }>();
	private browserSessions = new Map<string, number>();

	readonly version: string;
	readonly aliases: RuntimeAliases;

	constructor(version: string, memory: Memory, aliases = new RuntimeAliases([])) {
		this.version = version;
		this.memory = memory;
		this.aliases = aliases;
		this.artifactMemory = new ArtifactMemory(this.memory);
		this.mcp = new ArtifactMcp(this.memory, (id) => this.callerMeta(id), (preferred, name) => this.sessions.pick(preferred, name));
		this.artifacts = new ArtifactService(this.memory, {
			invalidateMcpCalls: (id) => this.mcp.invalidate(id),
			memoryChanged: (id) => this.memoryChanged(id),
			preparePreview: (meta) => this.prepareArtifactPreview(meta),
		});
	}

	static install(ctx: DaemonContext): void {
		(globalThis as Record<symbol, unknown>)[CONTEXT_KEY] = ctx;
	}

	static current(): DaemonContext {
		const ctx = (globalThis as Record<symbol, unknown>)[CONTEXT_KEY] as DaemonContext | undefined;
		if (!ctx) throw new Error("pi-artifacts daemon context is not installed");
		return ctx;
	}

	get origin(): string {
		return `http://127.0.0.1:${this.port}`;
	}

	touch(): void {
		this.lastActivity = performance.now();
	}

	isIdle(idleMs: number): boolean {
		const now = performance.now();
		this.pruneLinks(now);
		return this.sessions.size === 0 && this.links.size === 0 && now - this.lastActivity > idleMs;
	}


	get cookieName(): string {
		return `${SESSION_COOKIE}_${this.port}`;
	}

	private pruneLinks(now = performance.now()) {
		for (const [t, l] of this.spentLinks) if (l.exp < now) this.spentLinks.delete(t);
	}

	private spend(token: string): { next: string } | undefined {
		const link = this.links.get(token);
		if (!link) return undefined;
		this.links.delete(token);
		this.spentLinks.set(token, { ...link, exp: performance.now() + BROWSER_SESSION_TTL_MS });
		return link;
	}

	link(next = "/"): string {
		this.pruneLinks();
		const token = randomBytes(18).toString("base64url");
		this.links.set(token, { next: localPath(next) });
		return `${this.origin}/__pi/login?t=${token}`;
	}

	followLink(token: string | null): string | undefined {
		this.pruneLinks();
		if (!token) return undefined;
		return (this.spend(token) ?? this.spentLinks.get(token))?.next;
	}

	login(token: string | null): { session: string; next: string } | undefined {
		const now = performance.now();
		this.pruneLinks(now);
		const link = token ? this.spend(token) : undefined;
		if (!link) return undefined;
		const session = randomBytes(24).toString("base64url");
		this.browserSessions.set(session, now + BROWSER_SESSION_TTL_MS);
		return { session, next: link.next };
	}

	browserSession(value: string | undefined): boolean {
		if (!value) return false;
		const exp = this.browserSessions.get(value);
		if (exp === undefined) return false;
		if (exp < performance.now()) {
			this.browserSessions.delete(value);
			return false;
		}
		return true;
	}

	isSecret(value: unknown): boolean {
		if (typeof value !== "string") return false;
		const a = Buffer.from(value);
		const b = Buffer.from(this.secret);
		return a.length === b.length && timingSafeEqual(a, b);
	}


	listArtifacts(): Promise<ArtifactMeta[]> {
		return listArtifacts();
	}

	moduleUrl(kind: "a" | "t", name: string, file: string): string {
		const served = this.aliases.map(file);
		return needsVirtualModule(served) ? virtualModuleUrl(kind, name) : fsUrl(served);
	}

	async artifactView(id: string) {
		const meta = await readMeta(id);
		if (!meta) throw new Error(`Artifact "${id}" not found`);
		const file = artifactPaths(id).entry;
		return { ...meta, mcp: meta.mcp ?? [], moduleUrl: this.moduleUrl("a", id, file) };
	}

	async templateView(name: string) {
		const t = await getTemplate(name, BUNDLED_TEMPLATES_DIR);
		if (!t) throw new Error(`Template "${name}" not found`);
		const revision = t.revision ?? createHash("sha256").update(t.source).update("\0").update(t.code).digest("hex");
		return { id: `${TEMPLATE_PREFIX}${t.name}`, instanceId: revision, title: `Template: ${t.title}`, description: t.description, mcp: t.mcp ?? [], createdAt: 0, updatedAt: 0, moduleUrl: this.moduleUrl("t", t.name, t.path) };
	}

	async moduleFile(moduleUrl: string): Promise<string> {
		const virtual = parseVirtualModuleUrl(moduleUrl);
		let asked: string;
		if (virtual?.kind === "a") {
			if (!(await readMeta(virtual.name))) throw new Error(`Artifact "${virtual.name}" not found`);
			asked = artifactPaths(virtual.name).entry;
		} else if (virtual?.kind === "t") {
			const template = await getTemplate(virtual.name, BUNDLED_TEMPLATES_DIR);
			if (!template) throw new Error(`Template "${virtual.name}" not found`);
			asked = template.path;
		} else {
			asked = resolvePath(decodeURIComponent(moduleUrl.replace(/^\/@fs\/?/, "/")).replace(/^\/([A-Za-z]:)/, "$1"));
		}
		const file = await realpath(asked).catch(() => asked);
		const state = await realpath(stateDir()).catch(() => resolvePath(stateDir()));
		const fromState = relative(state, file);
		if (fromState === "" || (fromState !== ".." && !fromState.startsWith(`..${sep}`) && !isAbsolute(fromState))) throw new Error("Not an artifact module");
		const roots = await Promise.all([
			{ path: artifactsDir(), entry: "index.tsx", artifact: true },
			{ path: userTemplatesDir(), entry: "template.tsx", artifact: false },
			{ path: BUNDLED_TEMPLATES_DIR, entry: "template.tsx", artifact: false },
		].map(async (root) => ({ ...root, path: await realpath(root.path).catch(() => resolvePath(root.path)) })));
		const allowed = roots.some((root) => {
			const parts = relative(root.path, file).split(sep);
			if (parts.length !== 2 || parts[1] !== root.entry || !isValidId(parts[0])) return false;
			if (!root.artifact) return true;
			try { assertArtifactId(parts[0]); return true; } catch { return false; }
		});
		if (!allowed) throw new Error("Not an artifact module");
		return file;
	}

	async moduleSource(moduleUrl: string): Promise<string> {
		return readFile(await this.moduleFile(moduleUrl), "utf8");
	}

	async compileCheck(file: string, moduleUrl = fsUrl(file)): Promise<string | undefined> {
		const env = this.server?.environments.client;
		if (!env) return undefined;
		for (const m of env.moduleGraph.getModulesByFile(file) ?? []) env.moduleGraph.invalidateModule(m);
		const virtual = parseVirtualModuleUrl(moduleUrl) && env.moduleGraph.getModuleById(moduleUrl);
		if (virtual) env.moduleGraph.invalidateModule(virtual);
		try {
			const entryUrl = decodeURI(moduleUrl);
			await env.transformRequest(entryUrl);
			const entry = await env.moduleGraph.getModuleByUrl(entryUrl);
			const physical = (path: string) => realpath(path).catch(() => resolvePath(path));
			const [artifactRoot, templateRoot, bundledRoot, packageRoot] = await Promise.all([
				artifactsDir(), userTemplatesDir(), BUNDLED_TEMPLATES_DIR, PACKAGE_ROOT,
			].map(physical));
			const inside = (root: string, path: string) => {
				const local = relative(root, path);
				return local !== ".." && !local.startsWith(`..${sep}`) && !isAbsolute(local);
			};
			const pending = [...(entry?.importedModules ?? [])];
			const visited = new Set(pending);
			for (let i = 0; i < pending.length; i++) {
				const dependency = pending[i];
				if (!dependency.file || !/\.(?:[cm]?[jt]sx?|json)$/i.test(dependency.file) || /[?&](?:raw|url|inline)(?:&|$)/.test(dependency.url)) continue;
				const actual = await physical(dependency.file);
				const templates = inside(templateRoot, actual) || inside(bundledRoot, actual);
				const trustedPackage = packageRoot !== artifactRoot && inside(artifactRoot, packageRoot) && inside(packageRoot, actual);
				if (!templates && (!inside(artifactRoot, actual) || trustedPackage)) continue;
				env.moduleGraph.invalidateModule(dependency);
				await env.transformRequest(decodeURI(dependency.url));
				for (const child of dependency.importedModules) if (!visited.has(child)) { visited.add(child); pending.push(child); }
			}
			return undefined;
		} catch (error) {
			const e = error as { message?: string; frame?: string };
			// biome-ignore lint/suspicious/noControlCharactersInRegex: strip ANSI colors
			const plain = [e.message, e.frame].filter(Boolean).join("\n").replace(/\u001b\[[0-9;]*m/g, "");
			return plain.slice(0, 4000) || String(error);
		}
	}

	async refreshStyles(): Promise<void> {
		const env = this.server?.environments.client;
		if (!env || !this.server) return;
		const modules = env.moduleGraph.getModulesByFile(normalizePath(join(VIEWER_DIR, "src/styles.css")));
		if (!modules?.size) return;
		for (const module of modules) env.moduleGraph.invalidateModule(module);
		await env.transformRequest("/src/styles.css?direct");
		this.server.ws.send({ type: "update", updates: [{ type: "css-update", path: "/src/styles.css", acceptedPath: "/src/styles.css", timestamp: Date.now() }] });
	}

	private async prepareArtifactPreview(meta: ArtifactMeta) {
		const file = artifactPaths(meta.id).entry;
		const url = this.moduleUrl("a", meta.id, file);
		const compileError = await this.compileCheck(this.aliases.map(file), url);
		await this.refreshStyles();
		return {
			compileError,
			reload: async () => {
				const env = this.server?.environments.client;
				const module = await env?.moduleGraph.getModuleByUrl(decodeURI(url));
				if (env && module) await env.reloadModule(module);
			},
		};
	}

	forgetTemplatePreview(name: string, deleted = true): void {
		const id = `${TEMPLATE_PREFIX}${name}`;
		this.mcp.invalidate(id);
		if (!deleted) return;
		this.memory.forget(id);
		this.artifacts.previews.forgetViewing(id);
		this.memoryChanged(id);
		this.templateChanged(name);
	}

	invalidateTemplateMcp(name: string): void {
		const id = `${TEMPLATE_PREFIX}${name}`;
		this.mcp.invalidate(id);
		this.memory.clearArtifactMcp(id);
	}

	templateChanged(name: string): void {
		this.server?.ws.send({ type: "custom", event: TEMPLATE_CHANGED_EVENT, data: { name } });
	}

	memoryChanged(scope: string): void {
		this.server?.ws.send({ type: "custom", event: MEMORY_CHANGED_EVENT, data: { scope } });
	}

	async callerMeta(id: string): Promise<McpCaller | undefined> {
		if (id.startsWith(TEMPLATE_PREFIX)) {
			const t = await getTemplate(id.slice(TEMPLATE_PREFIX.length), BUNDLED_TEMPLATES_DIR);
			return t && { id, title: `Template: ${t.title}`, mcp: t.mcp };
		}
		return readMeta(id);
	}

	mcpStatus() {
		return { connected: this.sessions.size > 0, ready: this.sessions.anyReady };
	}

	async mcpTools(): Promise<McpToolInfo[]> {
		const session = this.sessions.pick();
		if (!session) throw new Error("No pi session is connected: start pi (or run /artifacts in pi)");
		const res = await fetch(new URL("/mcp/tools", session.bridgeUrl), {
			headers: { [BRIDGE_TOKEN_HEADER]: session.bridgeToken },
			signal: AbortSignal.timeout(10_000),
		});
		const json = (await res.json()) as { tools?: McpToolInfo[]; error?: string };
		if (!res.ok) throw new Error(json.error ?? `Bridge error ${res.status}`);
		return json.tools ?? [];
	}

	async exportArtifact(id: string, outFile?: string, overwrite = false): Promise<ExportResult> {
		const meta = await readMeta(id);
		if (!meta) throw new Error(`No artifact "${id}"`);
		const entry = await this.moduleFile(fsUrl(artifactPaths(id).entry));
		return exportArtifact(this.memory, meta, this.aliases.map(entry), { themeCss: await this.themeCss(), outFile, overwrite, aliasRoots: this.aliases.paths });
	}


	async themeCss(): Promise<string> {
		const file = join(designDir(), "theme.css");
		return existsSync(file) ? readFile(file, "utf8") : "";
	}
}
