import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

export default defineConfig({
	resolve: { alias: { "@": fileURLToPath(new URL("./viewer/src", import.meta.url)) } },
	test: {
		include: ["{extension,lib,shared,viewer,integration}/**/*.test.{ts,tsx}"],
		environment: "node",
	},
});
