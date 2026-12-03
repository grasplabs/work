/**
 * What a build hands the process it runs in (child.ts), and what that
 * process answers (build.ts reads it): checked both ways, as each side is
 * a program of its own.
 */
import { z } from "zod";

/** The process's task, as a JSON file: where the lock's App is laid out, where to write, the target, and each entry with the names taken of it, sorted. */
export const childTaskSchema = z.strictObject({
  appDir: z.string(),
  outDir: z.string(),
  target: z.enum(["browser", "worker"]),
  entries: z.array(z.tuple([z.string(), z.array(z.string())])),
});
export type ChildTask = z.infer<typeof childTaskSchema>;

/** The process's answer, its one line: built, the names an entry turned out not to export, or why it can't build. */
export const childAnswerSchema = z.union([
  z.strictObject({ ok: z.literal(true), commonJs: z.array(z.string()) }),
  z.strictObject({
    ok: z.literal(false),
    missing: z.array(z.tuple([z.string(), z.string()])),
  }),
  z.strictObject({ ok: z.literal(false), refusal: z.string() }),
]);
export type ChildAnswer = z.infer<typeof childAnswerSchema>;
