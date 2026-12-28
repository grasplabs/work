import { chatIdSchema } from "@grasp-os/shared/ids";
import type { ChatId } from "@grasp-os/shared/ids";
import { z } from "zod";

// What a person reads of what a step of an answer gave back. Core hands
// the model a code step's result, and a tool's that read from outside, as
// one JSON object (core's `describeRun`): the outside systems it read from
// (`readFrom`), what it logged and returned, or how it ended and why
// (`status`, `error`). Any other tool's result is its text (core's
// `describeText`). Of all that, the thread shows only where a step read
// from and, for one that didn't complete, how it ended: never the JSON,
// what it logged or returned, nor the code or arguments that went in.

/** What a step gave back, as far as the thread shows it. */
export type StepResult =
  | { kind: "text" }
  | {
      kind: "run";
      /** The connections it read from, by ID, each once. */
      readFrom: string[];
      /**
       * How it ended (core's `CodeRunStatus`) and why, in core's words,
       * when it didn't complete.
       */
      ended: { status: string; error: string } | undefined;
    };

/**
 * A run's result as core writes it (core's `RunResult`): only these
 * fields, each of its own kind, `status` and `error` together; `{}` for a
 * run that returned, logged and read nothing.
 */
const runSchema = z
  .strictObject({
    readFrom: z.array(z.string()).optional(),
    logs: z.array(z.string()).optional(),
    returned: z.unknown().optional(),
    status: z.string().optional(),
    error: z.string().optional(),
    cut: z.literal(true).optional(),
  })
  .refine(
    ({ status, error }) => (status === undefined) === (error === undefined)
  );

/** How core names a connection a run read from: `connection <id>`, then its actions. */
const connectionName = /^connection (?<id>\S+)/u;

/** `text` as a run's result, if it is one, and whether it returned anything. */
const runOf = (
  text: string
): { run: z.infer<typeof runSchema>; returns: boolean } | undefined => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const run = runSchema.safeParse(parsed);
  return run.success
    ? {
        run: run.data,
        returns:
          typeof parsed === "object" && parsed !== null && "returned" in parsed,
      }
    : undefined;
};

/**
 * What the step whose result core gave as `text` gave back; `from` a code
 * step, or a tool. A code step's result is always a run's. A tool's is a
 * run's only where it returned something other than words, read from
 * outside, or failed (core's chat/assistant/tools.ts, `callAs`), so it says
 * what it returned or why it failed: words it returned (a file's, which may
 * hold `{}` or look like a run's in any other way) stay words.
 */
export const stepResultOf = (
  text: string,
  from: "code" | "tool"
): StepResult => {
  const parsed = runOf(text);
  const read =
    from === "tool" &&
    parsed !== undefined &&
    !parsed.returns &&
    parsed.run.error === undefined
      ? undefined
      : parsed;
  if (read === undefined) {
    return { kind: "text" };
  }
  const { run } = read;
  const readFrom = (run.readFrom ?? []).flatMap(
    (name) => connectionName.exec(name)?.groups?.id ?? []
  );
  return {
    kind: "run",
    readFrom: [...new Set(readFrom)],
    ended:
      run.status === undefined || run.error === undefined
        ? undefined
        : { status: run.status, error: run.error },
  };
};

const askedSchema = z.object({
  returned: z.object({ soul: z.string(), chat: chatIdSchema }),
});

/** The Soul that was asked, and the chat it worked in (core's `askSoul`), which holds what it was asked and all it said. */
export const soulAskedOf = (
  tool: string,
  result: { text: string } | undefined
): { soul: string; chat: ChatId } | undefined => {
  if (tool !== "askSoul" || result === undefined) {
    return undefined;
  }
  try {
    return askedSchema.safeParse(JSON.parse(result.text)).data?.returned;
  } catch {
    return undefined;
  }
};
