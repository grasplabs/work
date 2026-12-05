import { hook, ToolTask } from "@earendil-works/pi-durable";
import type {
  HookRegistration,
  ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";

import { auditToolCall, isRunRefusal, requireOpenRun } from "./agent-scope.ts";
import type { AgentApi, AgentScope } from "./agent-scope.ts";
import type { CodeRunEnd, CodeRuns, CodeStepDetails } from "./agent.ts";
import { describeRun, sourceHash } from "./code-mode.ts";
import type { CodeRunStatus } from "./code-run-statuses.ts";
import { declineWaiting } from "./held-steps.ts";

// A script's run (pi's code mode, agent.ts `codeParts`): one run per code
// tool call, opened before pi starts the script and closed with its
// result. Every call the script makes is a call of that run
// (agent-tools.ts `callInScript`), which finds it by the script's call, so
// the run's lease bounds them as it bounds the model's own calls: open
// only while the script runs, closed by a revocation, at most
// `codeLimits.subRequests` calls. pi resumes a script after a restart
// without running its finished calls again; its run is opened again then
// (`CodeRuns.of`), as it was opened, so a revocation since still closes
// it. What the model reads of a script's result is pi's text, described
// as every result is (`describeRun`): redacted, cut, with what it read
// from, or nothing of a run a revocation closed. A script that made a
// change waiting for the person ends the turn with it (`terminate`, and
// chat-harness.ts `#keepWaiting`): the person decides, and the model
// hears of it in the chat's next message.

/** What a script's run needs: whom it acts for, and the chat's runs. */
export interface CodeRunDeps {
  env: Env;
  scope: Omit<AgentScope, "runId">;
  runs: CodeRuns;
  /** The chat's APIs, whose capabilities a script calls. */
  apis: readonly AgentApi[];
}

/**
 * The method a call of capability `name` is recorded under, as its API's
 * own calls are: `connections.call` for `connectionsCall`, which the
 * chat's step line reads by its API.
 */
const methodOf = (apis: readonly AgentApi[], name: string): string => {
  const api = apis.find(({ capabilities }) =>
    capabilities.some((each) => each.name === name)
  );
  if (api === undefined) {
    return name;
  }
  const rest = name.startsWith(api.name) ? name.slice(api.name.length) : name;
  return `${api.name}.${rest.charAt(0).toLowerCase()}${rest.slice(1)}`;
};

/** pi's header of a script's result: whether it completed, its wall time. */
const scriptHeader = /^Script (?:completed|failed)\n/u;

/** The text items of a script's result, images left out. */
const textsOf = (result: ToolExecutionResult): string[] =>
  (result.output ?? []).flatMap((part) =>
    part.type === "text" ? [part.text] : []
  );

/**
 * What a script output and returned, and why it failed, as pi says it,
 * after its header; or, for a call pi ended without the script's result
 * (it refused the script, say), what pi says of it.
 */
const textOf = (result: ToolExecutionResult): string =>
  textsOf(result)
    .filter((text, index) => index > 0 || !scriptHeader.test(text))
    .join("\n")
    .trim() ||
  (result.diagnostics ?? []).map(({ message }) => message).join("\n");

/**
 * How pi ended a script that failed, by the lead of its own last item
 * (`formatError`), which follows whatever the script output: a script's
 * own error never leads with these (code-mode.ts `ChatSandbox`).
 */
const endings: readonly [RegExp, CodeRunStatus][] = [
  [
    /^Script error:\nScript sandbox failed: .*exceeded CPU time limit/u,
    "cpu_exceeded",
  ],
  [/^Script error:\nScript timed out/u, "wall_expired"],
  [/^Script error:\nScript sandbox failed/u, "crashed"],
];

/** How a script ended, by pi's result. */
const statusOf = (result: ToolExecutionResult): CodeRunStatus => {
  if (result.isError !== true) {
    return "completed";
  }
  // Stopped with its turn: pi ends the call with its own words.
  if ((result.diagnostics ?? []).some(({ code }) => code === "aborted")) {
    return "cancelled";
  }
  const last = textsOf(result).at(-1) ?? "";
  return endings.find(([lead]) => lead.test(last))?.[1] ?? "threw";
};

/** Whether `diagnostics` say pi refused a call's arguments. */
const refusedInput = (result: ToolExecutionResult): boolean =>
  (result.diagnostics ?? []).some(({ code }) => code === "invalid_arguments");

/** Whether a script's run ended with a change that waits for its person. */
const waits = (end: CodeRunEnd): boolean =>
  end.held.length > 0 && end.status !== "revoked";

/**
 * The model's view of the script `result` of run `runId`, which ended as
 * `end`: pi's text, described as every result is, and nothing else of
 * pi's (its details list each call with its arguments, which quote what
 * the script read); the turn ends where it held a change for the person.
 */
const described = (
  result: ToolExecutionResult,
  runId: string,
  end: CodeRunEnd
): ToolExecutionResult => {
  const details: CodeStepDetails = { status: end.status, runId };
  const text = textOf(result);
  return {
    output: [
      {
        type: "text",
        text: describeRun(
          end.status === "completed"
            ? { status: end.status, ...(text === "" ? {} : { result: text }) }
            : { status: end.status, error: text },
          end.readFrom,
          end.held.map((id) => ({ held: id, status: "waiting" }))
        ),
      },
    ],
    details,
    isError: end.status !== "completed",
    ...(waits(end) ? { control: { terminate: true } } : {}),
  };
};

/**
 * Opens a script's run before pi starts it, and closes it with its
 * result, which it describes for the model (`described`); and counts and
 * records a script's call whose input pi refused, under the capability's
 * name, as any call of the run is.
 */
export const codeRunHooks = ({
  env,
  scope,
  runs,
  apis,
}: CodeRunDeps): HookRegistration =>
  hook(ToolTask, {
    beforeTool: async (call) => {
      if (call.name === CODEMODE_TOOL_NAME && call.parent === undefined) {
        const { code: given } = call.arguments;
        const code = typeof given === "string" ? given : "";
        await runs.open({
          toolCallId: call.id,
          sourceHash: await sourceHash(code),
          sourceChars: code.length,
        });
      }
      return {};
    },
    afterTool: async (call, result) => {
      if (call.parent !== undefined) {
        const runId = refusedInput(result)
          ? await runs.of(call.parent.callId)
          : undefined;
        if (runId !== undefined) {
          const inRun = { ...scope, runId };
          try {
            const method = methodOf(apis, call.name);
            await requireOpenRun(env, inRun, method);
            await auditToolCall(
              env,
              inRun,
              { method },
              { outcome: "refused", reason: "agent.input_invalid" }
            );
          } catch (error) {
            // A run that closed meanwhile records its own refusal.
            if (!isRunRefusal(error)) {
              throw error;
            }
          }
        }
        return result;
      }
      const runId =
        call.name === CODEMODE_TOOL_NAME ? await runs.of(call.id) : undefined;
      if (runId === undefined) {
        return result;
      }
      const end = await runs.close(runId, statusOf(result));
      // A run a revocation closed waits on nothing: what it held is
      // declined in connect, where nothing would answer it any more.
      if (end.status === "revoked" && end.held.length > 0) {
        await declineWaiting(
          env,
          scope.personId,
          end.held.map((id) => ({ id, key: id, reason: null, answer: null }))
        );
      }
      // A stopped script's call ends as pi ends it: nothing of the script
      // reaches the model.
      if (end.status === "cancelled") {
        return result;
      }
      return described(result, runId, end);
    },
  });
