import { z } from "zod";

export const ViewerHealthSchema = z.object({
	protocol: z.number().int(),
	version: z.string().regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/),
});

export type ViewerHealth = z.infer<typeof ViewerHealthSchema>;

export const DaemonStateSchema = ViewerHealthSchema.extend({
	pid: z.number(),
	port: z.number(),
	url: z.string(),
	secret: z.string(),
	startedAt: z.number(),
});

export type DaemonState = z.infer<typeof DaemonStateSchema>;
