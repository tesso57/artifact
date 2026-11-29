import { z } from "zod";

const optionalPath = z.string().min(1).optional().catch(undefined);

const Config = z.object({
	PI_ARTIFACTS_DIR: optionalPath,
	PI_ARTIFACTS_STATE: optionalPath,
	PI_ARTIFACTS_RUNTIME: optionalPath,
	PI_ARTIFACTS_DB: optionalPath,
	PI_ARTIFACTS_TEMPLATES: optionalPath,
	PI_ARTIFACTS_DESIGN: optionalPath,
	PI_ARTIFACTS_NODE: optionalPath,
	PI_ARTIFACTS_PORT: z.coerce.number().int().min(1).max(65535).catch(5178),
	PI_ARTIFACTS_IDLE_MS: z.coerce.number().positive().catch(15 * 60_000),
	PI_ARTIFACTS_MCP_APPROVAL: z.enum(["ask", "allow", "deny"]).catch("ask"),
});

export function loadConfig(env: NodeJS.ProcessEnv = process.env) {
	return Config.parse(env);
}
