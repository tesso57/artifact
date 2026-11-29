import { expect, it } from "vitest";
import { loadConfig } from "./index.ts";

it("parses viewer settings and preserves paths for project-relative resolution", () => {
	expect(loadConfig({
		PI_ARTIFACTS_DIR: "./artifacts #?%",
		PI_ARTIFACTS_DB: "./private/memory.sqlite",
		PI_ARTIFACTS_PORT: "5400",
		PI_ARTIFACTS_IDLE_MS: "250",
		PI_ARTIFACTS_MCP_APPROVAL: "deny",
	})).toMatchObject({
		PI_ARTIFACTS_DIR: "./artifacts #?%",
		PI_ARTIFACTS_DB: "./private/memory.sqlite",
		PI_ARTIFACTS_PORT: 5400,
		PI_ARTIFACTS_IDLE_MS: 250,
		PI_ARTIFACTS_MCP_APPROVAL: "deny",
	});
});

it("uses defaults for empty or invalid environment settings", () => {
	const config = loadConfig({
		PI_ARTIFACTS_DIR: "",
		PI_ARTIFACTS_PORT: "65536",
		PI_ARTIFACTS_IDLE_MS: "0",
		PI_ARTIFACTS_MCP_APPROVAL: "invalid",
	});
	expect(config.PI_ARTIFACTS_DIR).toBeUndefined();
	expect(config.PI_ARTIFACTS_PORT).toBe(5178);
	expect(config.PI_ARTIFACTS_IDLE_MS).toBe(15 * 60_000);
	expect(config.PI_ARTIFACTS_MCP_APPROVAL).toBe("ask");
});
