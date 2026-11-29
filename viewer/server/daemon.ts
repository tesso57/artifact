import { chmodSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { dirname, join, resolve } from "node:path";
import { createServer } from "vite";
import { loadConfig } from "../../lib/config/index.ts";
import { PACKAGE_VERSION } from "../../lib/manifest.ts";
import { artifactsDir, BUNDLED_TEMPLATES_DIR, daemonStatePath, PACKAGE_ROOT, runtimeDir, stateDir, userTemplatesDir } from "../../shared/paths.ts";
import { type DaemonState, DaemonStateSchema } from "../../shared/daemon-state.ts";
import { PROTOCOL_VERSION } from "../../shared/protocol.ts";
import { openArtifactMemory } from "./artifact/index.ts";
import { DaemonContext } from "./context.ts";
import { VIEWER_DIR } from "./vite-shared.ts";
import { RuntimeAliases } from "./runtime-aliases.ts";
import { acquireLock, releaseLock, removePidLock } from "./daemon-lock.ts";

const foreground = process.argv.includes("--foreground");
const { PI_ARTIFACTS_IDLE_MS: idleMs, PI_ARTIFACTS_PORT: port } = loadConfig();

mkdirSync(stateDir(), { recursive: true, mode: 0o700 });
try {
	chmodSync(stateDir(), 0o700);
} catch {}
const lockFile = join(stateDir(), "viewer.lock");
if (!(await acquireLock(lockFile))) {
	console.log("pi-artifacts viewer lock is held by another live process");
	process.exit(0);
}

try {
	const runtimes = runtimeDir();
	const mine = resolve(PACKAGE_ROOT);
	if (dirname(mine) === resolve(runtimes)) {
		for (const name of readdirSync(runtimes)) {
			const dir = join(runtimes, name);
			if (dir !== mine && Date.now() - statSync(dir).mtimeMs > 3600_000) rmSync(dir, { recursive: true, force: true });
		}
	}
} catch {}

mkdirSync(artifactsDir(), { recursive: true });
mkdirSync(userTemplatesDir(), { recursive: true });
const aliases = new RuntimeAliases([artifactsDir(), userTemplatesDir(), BUNDLED_TEMPLATES_DIR]);
process.once("exit", () => aliases.cleanup());
const ctx = new DaemonContext(PACKAGE_VERSION, await openArtifactMemory(), aliases);
DaemonContext.install(ctx);

const server = await createServer({
	configFile: join(VIEWER_DIR, "vite.config.ts"),
	configLoader: "native",
	root: VIEWER_DIR,
	server: { port, strictPort: false },
	clearScreen: false,
	logLevel: foreground ? "info" : "warn",
});
await server.listen();
ctx.port = (server.httpServer?.address() as AddressInfo).port;

const statePath = daemonStatePath();
{
	const state: DaemonState = { protocol: PROTOCOL_VERSION, pid: process.pid, port: ctx.port, url: ctx.origin, secret: ctx.secret, version: ctx.version, startedAt: Date.now() };
	const temporaryStatePath = `${statePath}.tmp`;
	writeFileSync(temporaryStatePath, JSON.stringify(state), { mode: 0o600 });
	renameSync(temporaryStatePath, statePath);
}
console.log(`pi-artifacts viewer ${ctx.version} on ${ctx.origin} (pid ${process.pid})`);
if (foreground) console.log(`Open: ${ctx.link("/")}`);

let stopping = false;
async function stop(reason: string) {
	if (stopping) return;
	stopping = true;
	console.log(`stopping: ${reason}`);
	try {
		const current = DaemonStateSchema.parse(JSON.parse(readFileSync(statePath, "utf8")));
		if (current.pid === process.pid) rmSync(statePath, { force: true });
	} catch {}
	await server.close().catch(() => {});
	ctx.memory.close();
	try { removePidLock(lockFile); } catch {}
	releaseLock(lockFile);
	process.exit(0);
}
ctx.onShutdown = () => void stop("api");
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));

if (!foreground) {
	setInterval(() => {
		if (ctx.isIdle(idleMs)) void stop("idle");
	}, Math.min(30_000, idleMs)).unref();
}
