import { Type } from "typebox";
import { z } from "zod";

export function toolParameters<T extends z.ZodType>(schema: T) {
	const parameters = z.toJSONSchema(schema, { target: "draft-07", io: "input" });
	delete parameters.$schema;
	return Type.Unsafe<z.output<T>>(parameters);
}
