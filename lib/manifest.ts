import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { PACKAGE_ROOT } from "../shared/paths.ts";

const Manifest = z.object({ version: z.string() });

export const { version: PACKAGE_VERSION } = Manifest.parse(JSON.parse(readFileSync(join(PACKAGE_ROOT, "package.json"), "utf8")));
