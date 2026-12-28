import { z } from "zod";

/** What the compiler's `connector` target answers (@grasp-os/compiler). */
export const connectorBuildSchema = z.discriminatedUnion("ok", [
  z.object({ ok: z.literal(true), code: z.string() }),
  z.object({ ok: z.literal(false), refusals: z.array(z.string()) }),
]);
