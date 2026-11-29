import { spawn } from "node:child_process";
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { PACKAGE_VERSION } from "../../../lib/manifest.ts";
import { type DaemonState, DaemonStateSchema, type ViewerHealth, ViewerHealthSchema } from "../../../shared/daemon-state.ts";
import { nodeBinary, nodeTsFlags, runtimeNeedsPreserveSymlinks } from "../../../shared/node.ts";
import { artifactsDir, daemonStatePath, PACKAGE_ROOT, projectRoot, runtimeDir, stateDir } from "../../../shared/paths.ts";
import { DAEMON_SECRET_HEADER, PROTOCOL_VERSION } from "../../../shared/protocol.ts";
import { readLockOwner } from "../../../shared/daemon-lock.ts";

import { runtimeRoot } from "./runtime.ts";

export class ViewerNotRunningError extends Error {
	constructor() { super("The artifact viewer is not running"); }
}

function readState(cwd: string): DaemonState | undefined {
	try {
		return DaemonStateSchema.parse(JSON.parse(readFileSync(daemonStatePath(cwd), "utf8")));
	} catch {
		return undefined;
	}
}

export function compatible(h: ViewerHealth | undefined): boolean {
	return h?.protocol === PROTOCOL_VERSION && h.version === PACKAGE_VERSION;
}

function lockOwnerAlive(cwd: string): boolean {
	try {
		const pid = readLockOwner(join(stateDir(cwd), "viewer.lock"));
		if (!pid) return false;
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

async function healthy(state: DaemonState): Promise<ViewerHealth | undefined> {
	try {
		const res = await fetch(`${state.url}/__pi/api/health`, {
			headers: { [DAEMON_SECRET_HEADER]: state.secret },
			signal: AbortSignal.timeout(1500),
		});
		if (!res.ok) return undefined;
		return ViewerHealthSchema.parse(await res.json());
	} catch {
		return undefined;
	}
}

async function findViewer(cwd: string): Promise<DaemonState | undefined> {
	const state = readState(cwd);
	if (!state) return undefined;
	const health = await healthy(state);
	if (!health) return undefined;
	if (!compatible(health)) {
		throw new Error(`Artifact viewer ${health.version} (protocol ${health.protocol}) is running. Stop it with /artifacts stop before starting pi-artifacts ${PACKAGE_VERSION} (protocol ${PROTOCOL_VERSION}).`);
	}
	return state;
}

function waitForStartup<T>(startup: Promise<T>, signal?: AbortSignal): Promise<T> {
	if (!signal) return startup;
	if (signal.aborted) return Promise.reject(signal.reason);
	return new Promise((resolve, reject) => {
		const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason); };
		signal.addEventListener("abort", abort, { once: true });
		startup.then(
			(value) => { signal.removeEventListener("abort", abort); resolve(value); },
			(error) => { signal.removeEventListener("abort", abort); reject(error); },
		);
	});
}

export class DaemonClient {
	private cwd = process.cwd();
	setProject(cwd: string): void {
		const next = resolve(cwd);
		if ((this.starting || this.state) && next !== this.cwd) throw new Error("Cannot change artifact project while a viewer is connected");
		this.cwd = next;
	}
	get artifactsRoot(): string { return artifactsDir(this.cwd); }
	private state: DaemonState | undefined;
	private starting: Promise<DaemonState> | undefined;
	onStarted: (() => void) | undefined;

	get url(): string | undefined {
		return this.state?.url;
	}

	async running(): Promise<boolean> {
		const state = readState(this.cwd);
		if (!state || !compatible(await healthy(state))) return false;
		this.state = state;
		return true;
	}

	ensure(): Promise<DaemonState> {
		this.starting ??= this.connect().finally(() => {
			this.starting = undefined;
		});
		return this.starting;
	}

	private async connect(): Promise<DaemonState> {
		const existing = await findViewer(this.cwd);
		if (existing) return (this.state = existing);
		for (let i = 0; i < 100 && lockOwnerAlive(this.cwd); i++) {
			const state = await findViewer(this.cwd);
			if (state) return (this.state = state);
			await new Promise((r) => setTimeout(r, 200));
		}
		this.state = await this.spawn();
		this.onStarted?.();
		return this.state;
	}

	private async spawn(): Promise<DaemonState> {
		mkdirSync(stateDir(this.cwd), { recursive: true, mode: 0o700 });
		if (stateDir(this.cwd) === join(projectRoot(this.cwd), ".pi", "_artifacts-state")) {
			try { writeFileSync(join(stateDir(this.cwd), ".gitignore"), "*\n", { flag: "wx", mode: 0o600 }); }
			catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
		}
		const logFile = join(stateDir(this.cwd), "viewer.log");
		const bin = nodeBinary();
		const child = (() => {
			const root = runtimeRoot(PACKAGE_ROOT, this.cwd);
			const environment: NodeJS.ProcessEnv = { ...process.env, PI_ARTIFACTS_DIR: this.artifactsRoot, PI_ARTIFACTS_STATE: stateDir(this.cwd), PI_ARTIFACTS_RUNTIME: runtimeDir(this.cwd), NODE_ENV: "development", FORCE_COLOR: "0" };
			for (const key of ["PI_ARTIFACTS_STATE", "PI_ARTIFACTS_RUNTIME", "PI_ARTIFACTS_DB", "PI_ARTIFACTS_TEMPLATES", "PI_ARTIFACTS_DESIGN"] as const) {
				if (environment[key]) environment[key] = resolve(this.cwd, environment[key]);
			}
			if (root !== PACKAGE_ROOT) environment.PI_ARTIFACTS_RUNTIME = dirname(root);
			const log = openSync(logFile, "a", 0o600);
			try {
				return spawn(bin, [...nodeTsFlags(bin), ...(runtimeNeedsPreserveSymlinks(root) ? ["--preserve-symlinks"] : []), join(root, "viewer", "server", "daemon.ts")], {
					cwd: join(root, "viewer"),
					detached: true,
					stdio: ["ignore", log, log],
					windowsHide: true,
					env: environment,
				});
			} finally { closeSync(log); }
		})();
		let spawnError: Error | undefined;
		child.once("error", (error) => { spawnError = error; });
		child.unref();
		const deadline = performance.now() + 60_000;
		while (performance.now() < deadline) {
			const state = await findViewer(this.cwd);
			if (state) return state;
			if (spawnError) throw new Error(`Could not start the artifact viewer with ${bin}: ${spawnError.message}`, { cause: spawnError });
			if ((child.exitCode !== null && child.exitCode !== 0) || child.signalCode !== null) break;
			if (child.exitCode !== null && !lockOwnerAlive(this.cwd) && !readState(this.cwd)) break;
			await new Promise((r) => setTimeout(r, 200));
		}
		const tail = (() => {
			try {
				return readFileSync(logFile, "utf8").split("\n").slice(-30).join("\n");
			} catch {
				return "";
			}
		})();
		throw new Error(`The artifact viewer did not start (log: ${logFile})\n${tail}`);
	}

	async api<T>(path: string, body?: unknown, { start = true, timeoutMs = 300_000, beforeSendSignal }: { start?: boolean; timeoutMs?: number; beforeSendSignal?: AbortSignal } = {}): Promise<T> {
		beforeSendSignal?.throwIfAborted();
		let state: DaemonState;
		if (start) state = await waitForStartup(this.ensure(), beforeSendSignal);
		else {
			const current = readState(this.cwd);
			if (!current || (path !== "/shutdown" && !compatible(current))) throw new ViewerNotRunningError();
			state = this.state = current;
		}
		beforeSendSignal?.throwIfAborted();
		let res: Response;
		try {
			res = await fetch(`${state.url}/__pi/api${path}`, {
				method: body === undefined ? "GET" : "POST",
				headers: { [DAEMON_SECRET_HEADER]: state.secret, "content-type": "application/json" },
				body: body === undefined ? undefined : JSON.stringify(body),
				signal: AbortSignal.timeout(timeoutMs),
			});
		} catch (error) {
			this.state = undefined;
			if (body !== undefined && start) {
				const reason = error instanceof Error && error.name === "TimeoutError" ? `timed out after ${timeoutMs} ms` : "lost its response";
				throw new Error(`Viewer API ${path} ${reason}; the operation may have completed. Check the result before retrying.`, { cause: error });
			}
			if (!start) throw error;
			await this.ensure();
			return this.api<T>(path, body, { start: false, timeoutMs, beforeSendSignal });
		}
		if (res.status === 401) this.state = undefined;
		const json = (await res.json().catch((error: unknown) => {
			if (res.ok) throw new Error(`Viewer API ${path} returned an unreadable response; the operation's outcome may be unknown. Check the result before retrying.`, { cause: error });
			return {};
		})) as T & { error?: string };
		if (!res.ok) throw new Error(json.error ?? `Viewer API ${path}: HTTP ${res.status}`);
		return json;
	}

	async link(next = "/"): Promise<string> {
		return (await this.api<{ url: string }>("/link", { next })).url;
	}
}
