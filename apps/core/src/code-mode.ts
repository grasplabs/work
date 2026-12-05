import piDurable from "@earendil-works/pi-durable/package.json" with { type: "json" };
import { agentErrors } from "@grasp-os/shared/agent";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { redact } from "@grasp-os/shared/redact";
import { compatibilityDate } from "@grasp-os/shared/runtime";
import { unseenShown, unseenShownIn } from "@grasp-os/shared/unseen-shown";

import type { CodeRunStatus } from "./code-run-statuses.ts";
import type { OutsideTextNote } from "./outside-text.ts";

// Code Mode's limits, and what the model reads of a run: the agent acts by
// writing scripts against its capabilities (agent-capabilities.ts), which
// pi's code mode runs in a person's sandbox (codemode/sandbox-host.ts):
// no network (`globalOutbound: null`), no bindings, a CPU limit of its
// own (`codeLimits`), and a cap on its calls, which the chat's object
// counts (code-runs.ts). What a script outputs, returns or throws comes
// back as data, and is described here for the model as every result is:
// redacted, with the outside systems it was read from, within one budget.

/**
 * How far one run may go beyond App code's CPU limit: the source the
 * model may send, calls out of the isolate (its API calls, which the
 * chat's object counts on every call, `callFromCodeRun`; the runtime's
 * own cap too, where it enforces one: plain workerd doesn't), and
 * wall-clock time, which also ends a run that waits forever, counted from
 * before the code loads. Memory is the runtime's per-isolate limit; Worker
 * Loader has no setting for less.
 */
export const codeLimits = {
  sourceChars: platformLimits.codeModeSourceCharacters,
  subRequests: platformLimits.codeModeHostCalls,
  /** CPU time of one run, which the runtime (or the sandbox host) ends past it. */
  cpuMs: platformLimits.codeModeCpuMs,
  timeoutMs: platformLimits.codeModeWallMs,
  /**
   * Most UTF-8 bytes of output a run may have, shared by what it logs (as
   * the model reads it), what it returns and its error: one budget, so a
   * flood of one leaves no room unbounded for the others.
   */
  outputBytes: platformLimits.codeModeOutputBytes,
  /** Of {@link outputBytes}, kept for how the run ended, whatever it logged. */
  diagnosticBytes: 1024,
  /** Most log lines a run may send back. */
  logLines: 1000,
} as const;

/**
 * pi's bound on a chat tool's result (`outputLimits`): every tool bounds
 * its own result to a run's output budget, saying where it cut, so pi's
 * is that same budget in bytes and none in lines (its own default is
 * 50 KB and 2,000 lines). A result is never cut twice, nor shorter than
 * its tool kept it.
 */
export const resultLimits = {
  maxBytes: codeLimits.outputBytes,
  maxLines: Number.POSITIVE_INFINITY,
} as const;

/**
 * What a run ran on, kept with its record (`code_runs`): the agent
 * loop's exact version (pi-ai is pinned to the same one in the catalog,
 * and exports no version of its own to read), the runtime's compatibility
 * date, and whether the runtime enforces the isolate's CPU limit. Only a
 * deployment that says `RUNTIME_PROFILE=cloudflare` is taken to, or one
 * that binds `SANDBOX_HOST`, whose supervisor ends a run past its CPU time
 * (sandbox-session.ts): anything else (unset, plain workerd in tests,
 * local development, a typo) records `cpu_limit_unsupported`, so a record
 * never claims a limit nobody vouched for. On plain workerd without the
 * sandbox, a synchronous busy loop isn't even bounded by the wall clock:
 * it holds the thread the host's timer needs.
 */
export const codeRuntime = (
  env: Pick<Env, "RUNTIME_PROFILE" | "SANDBOX_HOST">
) => {
  const cloudflare = env.RUNTIME_PROFILE === "cloudflare";
  return {
    agent: `${piDurable.name}@${piDurable.version}`,
    compatibilityDate,
    runtime: cloudflare ? ("cloudflare" as const) : ("workerd" as const),
    // On-prem, the sandbox supervisor ends a run past its CPU time.
    cpuLimit:
      cloudflare || env.SANDBOX_HOST !== undefined
        ? ("enforced" as const)
        : ("cpu_limit_unsupported" as const),
  };
};

/** A module's SHA-256, in hex: what its run's record keeps of it. */
export const sourceHash = async (code: string): Promise<string> => {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(code)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

/**
 * A run's wall-clock limit: {@link codeLimits}' `timeoutMs`, or less where
 * tests set `CODE_RUN_TIMEOUT_MS`; it is never set in wrangler.jsonc, and
 * never by the model.
 */
export const codeTimeoutMs = (
  env: Pick<Env, "CODE_RUN_TIMEOUT_MS">
): number => {
  const set = Number(env.CODE_RUN_TIMEOUT_MS);
  return Number.isInteger(set) && set > 0 && set < codeLimits.timeoutMs
    ? set
    : codeLimits.timeoutMs;
};

const encoder = new TextEncoder();

/** The UTF-8 bytes of `text`. */
export const utf8Bytes = (text: string): number => encoder.encode(text).length;

/** `text` cut to at most `bytes` UTF-8 bytes, never inside a character. */
export const cutToBytes = (text: string, bytes: number): string => {
  if (bytes <= 0) {
    return "";
  }
  // Text no longer than this in characters can't be longer in bytes:
  // only longer text is measured, at most four bytes a character.
  if (text.length * 3 <= bytes) {
    return text;
  }
  const { read } = encoder.encodeInto(text, new Uint8Array(bytes));
  return text.slice(0, read);
};

/** The marker where output was cut, saying where. */
export const cutMarker = `\n… (cut: over ${codeLimits.outputBytes} bytes of output)`;

/** How a connection's own words a run handed over read to the model, beside what it read of it. */
const outsideTextNames: Record<"tools" | "account", string> = {
  tools: "its tools' names, descriptions and schemas",
  account: "its account's name",
};

/**
 * How what reached a run from a connection through something else it
 * read (an App's answer, the Brain's copy) reads to the model: named by
 * what carried it, never `connection <id>` first, which names a
 * connection the run read itself, as the person's "Read from" lists them
 * (apps/web's step-result.ts). Where the platform can't name the
 * connection, it still says it came from outside.
 */
const carriedNames: Record<"app" | "brain", (from: string) => string> = {
  app: (from) => `what an App returned, which may hold data from ${from}`,
  brain: (from) => `what the Brain kept from ${from}`,
};

/** Where carried data came from, when the platform can't name it. */
const unplaced = "a source Grasp can't place";

/**
 * The most connections named for each way data reached a run through
 * something else (an App granted many people's mailboxes): the rest are
 * counted, so other people's connections never crowd out what it returned.
 */
const carriedNamedMax = 5;

/**
 * An outside system a run read from: a connection, and the action of the
 * grant it read under (`null` for a read with no grant); or what a
 * connection gave that the run handed over without calling it, as an API
 * call noted it (`OutsideTextNote`), or what the Brain kept of it
 * (`brain`, from the run's pins: history-access.ts `outsideReadOf`), each
 * with no connection where the platform can't name one.
 */
export type OutsideRead =
  | { connectionId: string; action: string | null }
  | OutsideTextNote
  | { connectionId: string | null; told: "brain" };

/**
 * The outside systems a run read from, as the model reads them: each
 * connection it read once, with the actions it was read by and what of
 * its own words the run handed over; then those that reached it through
 * something else it read (`carriedNames`): up to `carriedNamedMax` named
 * for each way, the rest counted, and what the platform can't place.
 */
const outsideNames = (readFrom: readonly OutsideRead[]): string[] => {
  const actions = new Map<string, Set<string>>();
  const carried = {
    app: new Set<string | null>(),
    brain: new Set<string | null>(),
  };
  for (const read of readFrom) {
    if ("told" in read && (read.told === "app" || read.told === "brain")) {
      carried[read.told].add(read.connectionId);
      continue;
    }
    const connection = `connection ${read.connectionId}`;
    const of = actions.get(connection) ?? new Set();
    if ("told" in read) {
      of.add(outsideTextNames[read.told]);
    } else if (read.action !== null) {
      of.add(read.action);
    }
    actions.set(connection, of);
  }
  const carriedFrom = (["app", "brain"] as const).flatMap((way) => {
    const connections = [...carried[way]].filter(
      (id): id is string => id !== null
    );
    const more = connections.length - carriedNamedMax;
    return [
      ...connections
        .slice(0, carriedNamedMax)
        .map((id) => carriedNames[way](`connection ${id}`)),
      ...(more > 0
        ? [
            carriedNames[way](
              `${more} more ${more === 1 ? "connection" : "connections"}`
            ),
          ]
        : []),
      ...(carried[way].has(null) ? [carriedNames[way](unplaced)] : []),
    ];
  });
  return [
    ...[...actions].map(([connection, of]) =>
      of.size === 0 ? connection : `${connection} (${[...of].join(", ")})`
    ),
    ...carriedFrom,
  ];
};

/**
 * How a run, or a call run as one, ended, as {@link describeRun} reads it:
 * its result (the JSON text of what it returned) only when it completed,
 * its error only when it didn't.
 */
export interface RunEnd {
  status: CodeRunStatus;
  logs?: readonly string[];
  result?: string | undefined;
  error?: string | undefined;
  /** Whether part of it was cut or replaced before (`CodeRun.cut`). */
  cut?: boolean | undefined;
}

/** A result as the model reads it, by field (`describeRun`). */
interface RunResult {
  readFrom?: string[];
  logs?: string[];
  returned?: unknown;
  status?: CodeRunStatus;
  error?: string;
  /** The calls its step held for the person, each with how it ended. */
  held?: readonly object[];
  cut?: true;
}

/** The UTF-8 bytes of `value` written as JSON. */
const jsonBytes = (value: unknown): number => utf8Bytes(JSON.stringify(value));

/**
 * The longest start of `text` that takes at most `bytes` UTF-8 bytes
 * written as a JSON string, never half a character nor half the escape
 * of one nobody sees (unseen-shown.ts): JSON's escapes counted, so the
 * cut is the value's, never the JSON's.
 */
const cutForJson = (text: string, bytes: number): string => {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (jsonBytes(text.slice(0, mid)) <= bytes) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  // A character past U+FFFF starting at the last unit kept is cut in two.
  const split = (text.codePointAt(low - 1) ?? 0) > 0xff_ff;
  const kept = text.slice(0, split ? low - 1 : low);
  // An escape cut short, `\u{E00`, would read as another character: its
  // one backslash goes, and what of `u{` and its digits follows, never
  // the written backslashes before it.
  return kept.length === text.length
    ? kept
    : kept.replace(/\\(?:u(?:\{[0-9A-F]*)?)?$/u, "");
};

/**
 * What a run returned, as a JSON value with every text in it shown as
 * the model reads it (unseen-shown.ts): the value its JSON text is, or
 * the text itself when it is none (a value the isolate could only
 * describe, such as a function, or `[redacted]`). `text` comes from
 * `redact`, which hands on no JSON nested past its bound
 * (`jsonMaxDepth`), so walking and writing it back fit the stack.
 */
const returnedValue = (text: string): unknown => {
  try {
    const value = unseenShownIn(JSON.parse(text));
    JSON.stringify(value);
    return value;
  } catch {
    return unseenShown(text);
  }
};

/** `fields` as a result, without what is empty. */
const resultOf = ({
  readFrom = [],
  logs = [],
  returned,
  status,
  error,
  held = [],
  cut,
}: RunResult): RunResult => ({
  ...(readFrom.length === 0 ? {} : { readFrom }),
  ...(logs.length === 0 ? {} : { logs }),
  ...(returned === undefined ? {} : { returned }),
  ...(status === undefined || error === undefined ? {} : { status, error }),
  ...(held.length === 0 ? {} : { held }),
  ...(cut === true ? { cut } : {}),
});

/**
 * `held`, each answer's `output` within its share of half the result's
 * bytes: one past it becomes the start of its JSON text, and says so
 * (`cut`), so the answers never crowd out the rest and the result stays
 * whole JSON.
 */
const heldWithin = (held: readonly object[]): object[] => {
  const share = Math.floor(
    codeLimits.outputBytes / 2 / Math.max(held.length, 1)
  );
  return held.map((answer) => {
    // Its action's name and what it said are an outside system's words.
    const told = Object.fromEntries(
      Object.entries(answer).map(([key, value]: [string, unknown]) => [
        key,
        typeof value === "string" ? unseenShown(value) : value,
      ])
    );
    const said: unknown = Reflect.get(answer, "output");
    if (said === undefined) {
      return told;
    }
    // Redacted as what the run returned is: an outside system's answer.
    const output = returnedValue(redact(JSON.stringify(said)));
    return jsonBytes(output) <= share
      ? { ...told, output }
      : {
          ...told,
          output: cutForJson(
            typeof output === "string" ? output : JSON.stringify(output),
            share
          ),
          cut: true,
        };
  });
};

/**
 * `whole` within `outputBytes` UTF-8 bytes, cut where it passes them,
 * and saying so (`cut`): what it returned first (a value cut becomes the
 * start of its JSON text), then its logs, within everything but its
 * error's share, at most `diagnosticBytes`, so a flood of logs never
 * hides what a run returned nor how it ended; then its error in what is
 * left. Each part is measured as JSON writes it, so the result is always
 * whole JSON.
 */
const cutResult = (whole: RunResult): RunResult => {
  const { outputBytes, diagnosticBytes } = codeLimits;
  const { logs = [], returned, error } = whole;
  // The result with each part that may be cut an empty string: what a
  // part takes beyond that is its text's.
  const frame = jsonBytes(
    resultOf({
      ...whole,
      logs: [""],
      ...(returned === undefined ? {} : { returned: "" }),
      ...(error === undefined ? {} : { error: "" }),
      cut: true,
    })
  );
  const errorShare =
    error === undefined ? 0 : Math.min(jsonBytes(error) - 2, diagnosticBytes);
  let left = outputBytes - frame - errorShare;
  let returnedKept = returned;
  if (returned !== undefined) {
    if (jsonBytes(returned) - 2 > left) {
      const start = cutForJson(
        typeof returned === "string" ? returned : JSON.stringify(returned),
        Math.max(left, 0) + 2
      );
      returnedKept = start === "" ? undefined : start;
    }
    left -= returnedKept === undefined ? 0 : jsonBytes(returnedKept) - 2;
  }
  const logsKept: string[] = [];
  for (const line of logs) {
    // A line after the first takes its comma and its quotes too.
    const extra = logsKept.length === 0 ? 0 : 3;
    const takes = jsonBytes(line) - 2 + extra;
    if (takes > left) {
      if (left > extra) {
        logsKept.push(cutForJson(line, left - extra + 2));
      }
      break;
    }
    logsKept.push(line);
    left -= takes;
  }
  const kept = resultOf({
    ...whole,
    logs: logsKept,
    returned: returnedKept,
    ...(error === undefined ? {} : { error: "" }),
    cut: true,
  });
  return error === undefined
    ? kept
    : {
        ...kept,
        error: cutForJson(error, outputBytes - jsonBytes(kept) + 2),
      };
};

// The rule: a result that carries what a run read, from outside systems
// above all, reaches the model as one JSON object (`describeRun`); only a
// tool's text that read nothing from outside, such as a file's lines the
// agent edits by, reaches it as that text (`describeText`).

/**
 * A tool's text that read nothing from outside, such as a file's lines,
 * as the model reads it: itself, redacted, cut past {@link codeLimits}'
 * `outputBytes` UTF-8 bytes with {@link cutMarker}, so the agent quotes it
 * exactly as it is, unescaped.
 */
export const describeText = (text: string): string => {
  const shown = redact(text);
  const { outputBytes } = codeLimits;
  return utf8Bytes(shown) <= outputBytes
    ? shown
    : `${cutToBytes(shown, outputBytes - utf8Bytes(cutMarker))}${cutMarker}`;
};

/**
 * A run's result as the model reads it: one JSON object, whatever its
 * run read, so nothing in it can pass for anything but the value it is
 * (JSON escapes every string: no text can end its place early). What
 * tells the model how to take it is its instructions' (agent.ts), never
 * the result's own. Of a run that read from outside systems, `readFrom`
 * names them, from what the run's calls recorded, never from anything
 * it read; then what it logged (`logs`), and what it returned
 * (`returned`) or, for a run that didn't complete, how it ended and why
 * (`status`, `error`), redacted. Every character in it nobody sees as
 * text shows as an escape, but what text people read needs
 * (unseen-shown.ts): the person sees the step as the model reads it.
 * At most {@link codeLimits}' `outputBytes` UTF-8 bytes, cut by
 * `cutResult` past them. A run a revocation closed hands on nothing of
 * what it did: not what it returned, nor what it logged, which could
 * carry what return can't.
 */
export const describeRun = (
  run: RunEnd,
  readFrom: readonly OutsideRead[] = [],
  held: readonly object[] = []
): string => {
  const { status } = run;
  if (status === "revoked") {
    return JSON.stringify({
      status,
      error: agentErrors.create("agent.run_revoked").message,
    });
  }
  const completed = status === "completed";
  const whole = resultOf({
    readFrom: outsideNames(readFrom),
    logs:
      run.logs === undefined || run.logs.length === 0
        ? []
        : unseenShown(redact(run.logs.join("\n"))).split("\n"),
    ...(completed && run.result !== undefined
      ? { returned: returnedValue(redact(run.result)) }
      : {}),
    ...(completed
      ? {}
      : {
          status,
          error: unseenShown(redact(run.error ?? "The run failed.")),
        }),
    held: heldWithin(held),
    ...(run.cut === true ? { cut: true as const } : {}),
  });
  const text = JSON.stringify(whole);
  return utf8Bytes(text) <= codeLimits.outputBytes
    ? text
    : JSON.stringify(cutResult(whole));
};

/**
 * pi's block of what a script logged, after the rest of what it output
 * and before why it failed (`formatResult`): its `console` lines.
 */
const consoleBlock =
  /\n?<console_output>\n(?<lines>[\s\S]*?)\n<\/console_output>\n?/u;

/**
 * What pi puts around a script's output it cut to its token budget
 * (`formatResult`): how much there was before it, and where the whole of
 * it would be kept after it, which a sandbox here has nowhere to keep.
 */
const piCut =
  /^Warning: truncated output \(original token count: \d+\)\nTotal output lines: \d+\n\n(?<kept>[\s\S]*?)\n\n\[(?:Full output: |Could not save the full output: )[^\n]*\]$/u;

/**
 * A script's result as the model reads it, as every result is
 * (`describeRun`), from what pi says of it (`text`, after its header):
 * what it logged (pi's `console` block) apart, then the rest of what it
 * output and returned, as the value it is where it is one JSON value; or,
 * for a script that didn't complete, how it ended and why, in pi's
 * words; marked cut where pi cut it to its budget. Redacted, with what
 * it read from. `held` names the change it
 * made that waits for the person, whose outcome the chat's next turn
 * hears.
 */
export const describeScript = (
  { status, text }: { status: CodeRunStatus; text: string },
  readFrom: readonly OutsideRead[],
  held: readonly string[]
): string => {
  const cut = piCut.exec(text);
  const output = cut?.groups?.kept ?? text;
  const logged = consoleBlock.exec(output);
  const logs = logged?.groups?.lines?.split("\n") ?? [];
  const rest = (
    logged === null ? output : output.replace(logged[0], "\n")
  ).trim();
  const ended = cut === null ? {} : { cut: true };
  // Why it failed, without pi's lead: the result says it is an error.
  const why = rest.replace(/^Script error:\n/u, "");
  return describeRun(
    status === "completed"
      ? { status, logs, ...ended, ...(rest === "" ? {} : { result: rest }) }
      : { status, logs, ...ended, error: why },
    readFrom,
    held.map((id) => ({ held: id, status: "waiting" }))
  );
};
