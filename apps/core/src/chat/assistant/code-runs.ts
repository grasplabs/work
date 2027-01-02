import { hook, ToolTask } from "@earendil-works/pi-durable";
import type {
  HookRegistration,
  ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { sha256Hex } from "@grasp-os/shared/encoding";

import type { CodeRunStatus } from "../../platform/code-run-statuses.ts";
import type { CodeRunEnd, CodeRuns, CodeStepDetails } from "./agent.ts";
import { callableBy } from "./capabilities.ts";
import { describeRun } from "./run-result.ts";
import { auditToolCall, isRunRefusal, requireOpenRun } from "./scope.ts";
import type { AgentApi, AgentScope } from "./scope.ts";

// A script's run (pi's code mode, agent.ts `codeParts`): one run per code
// tool call, opened before pi starts the script and closed with its
// result. Every call the script makes is a call of that run
// (tools.ts `callInScript`), which finds it by the script's call, so
// the run's lease bounds them as it bounds the model's own calls: open
// only while the script runs, closed by a revocation, at most
// `codeLimits.subRequests` calls. pi resumes a script after a restart
// without running its finished calls again; its run is opened again then
// (`CodeRuns.of`), as it was opened, so a revocation since still closes
// it. What the model reads of a script's result is pi's text, described
// as every result is (`describeRun`): redacted, cut, with what it read
// from, or nothing of a run a revocation closed. A script that made a
// change waiting for the person ends with it, and its turn's run waits on
// the person (chat/held/steps.ts `heldWaits`, chat/held/pending-write.ts): they
// decide, and the model hears what became of it in the same run, which goes on.

/** What a script's run needs: whom it acts for, and the chat's runs. */
export interface CodeRunDeps {
  env: Env;
  scope: Omit<AgentScope, "runId">;
  runs: CodeRuns;
  /** The chat's APIs, whose capabilities a script calls. */
  apis: readonly AgentApi[];
  /** How the script of a code tool call ended (`ChatSandbox.ended`). */
  ended: (toolCallId: string) => CodeRunStatus | undefined;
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

/**
 * How pi begins the error of a script it took up again after a restart,
 * which then went another way: what it says after quotes the calls the
 * script made, their arguments included (pi-durable's codemode.js
 * `diverge`), which may hold anything the script read.
 */
const divergedSaid =
  "The script took a different path when resumed after a restart";

/** `text`, with pi's words on a script that went another way cut to their start (`divergedSaid`). */
const undiverged = (text: string): string => {
  const at = text.indexOf(divergedSaid);
  return at === -1 ? text : `${text.slice(0, at)}${divergedSaid}.`;
};

/**
 * A script's `result` with no call's arguments in what pi says of a run
 * that went another way (`undiverged`), whichever way it is kept.
 */
const scrubbed = (result: ToolExecutionResult): ToolExecutionResult => ({
  ...result,
  ...(result.output === undefined
    ? {}
    : {
        output: result.output.map((part) =>
          part.type === "text" ? { ...part, text: undiverged(part.text) } : part
        ),
      }),
  ...(result.diagnostics === undefined
    ? {}
    : {
        diagnostics: result.diagnostics.map((diagnostic) => ({
          ...diagnostic,
          message: undiverged(diagnostic.message),
        })),
      }),
});

/** The text items of a script's result, images left out. */
const textsOf = (result: ToolExecutionResult): string[] =>
  (result.output ?? []).flatMap((part) =>
    part.type === "text" ? [part.text] : []
  );

/** What pi says of a call it ended itself (a stop, a restart), by its diagnostics. */
const piSaysOf = (result: ToolExecutionResult): string =>
  (result.diagnostics ?? []).map(({ message }) => message).join("\n");

/**
 * What a script output and returned, and why it failed, as pi says it,
 * after its header; or, for a call pi ended without the script's result
 * (it refused the script, say), what pi says of it.
 */
const textOf = (result: ToolExecutionResult): string =>
  textsOf(result)
    .filter((text, index) => index > 0 || !scriptHeader.test(text))
    .join("\n")
    .trim() || piSaysOf(result);

/**
 * How a script ended: as its sandbox said (`ChatSandbox.ended`), which
 * nothing the script prints can change. A stopped turn's call pi ends as
 * aborted. A call ended without its sandbox saying so was taken up again
 * after a restart: pi couldn't resume its script, found its deadline
 * passed, or answers with the result it kept before the restart.
 */
const statusOf = (
  result: ToolExecutionResult,
  ended: CodeRunStatus | undefined
): CodeRunStatus => {
  if ((result.diagnostics ?? []).some(({ code }) => code === "aborted")) {
    return "cancelled";
  }
  return ended ?? (result.isError === true ? "interrupted" : "completed");
};

/** Whether `diagnostics` say pi refused a call's arguments. */
const refusedInput = (result: ToolExecutionResult): boolean =>
  (result.diagnostics ?? []).some(({ code }) => code === "invalid_arguments");

/** Whether `name` is a capability of the turn's that a script alone calls. */
const onlyInScripts = (apis: readonly AgentApi[], name: string): boolean =>
  apis.some(({ capabilities }) =>
    capabilities.some(
      (each) =>
        each.name === name &&
        callableBy(each, "code") &&
        !callableBy(each, "model")
    )
  );

/**
 * pi's `result` of the model's own call of `name`, which a script alone
 * calls (`onlyInScripts`): still an error, which says where to make the call
 * in place of pi's words that it isn't available, as those read as access
 * the chat lacks.
 */
const toldWhere = (
  result: ToolExecutionResult,
  name: string
): ToolExecutionResult => ({
  ...result,
  diagnostics: (result.diagnostics ?? []).map((diagnostic) =>
    diagnostic.code === "tool_unavailable"
      ? {
          ...diagnostic,
          message: `Not run: \`${name}\` is called only in a \`${CODEMODE_TOOL_NAME}\` script, as \`await tools.${name}(input)\`. Make this call there.`,
        }
      : diagnostic
  ),
});

/**
 * The model's view of the script `result` of run `runId`, which ended as
 * `end`: pi's text, described as every result is, and nothing else of
 * pi's (its details list each call with its arguments, which quote what
 * the script read). A stopped script's words never reach the model, only
 * what pi says of the stop; nor are pi's words of a call it ended itself
 * ever what a completed run returned (a tool's call whose answer a
 * restart lost before pi kept it).
 */
const described = (
  result: ToolExecutionResult,
  runId: string,
  end: CodeRunEnd
): ToolExecutionResult => {
  const details: CodeStepDetails = { status: end.status, runId };
  const text =
    end.status === "cancelled"
      ? piSaysOf(scrubbed(result))
      : textOf(scrubbed(result));
  return {
    output: [
      {
        type: "text",
        text: describeRun(
          end.status === "completed"
            ? {
                status: end.status,
                ...(text === "" || result.isError === true
                  ? {}
                  : { result: text }),
              }
            : { status: end.status, error: text },
          end.readFrom,
          end.held === undefined ? [] : [{ held: end.held, status: "waiting" }]
        ),
      },
    ],
    details,
    isError: end.status !== "completed",
  };
};

/**
 * Whether `result` is the one a tool's own call built of run `runId` (tools.ts
 * `callAs`).
 */
const builtBy = (result: ToolExecutionResult, runId: string): boolean => {
  const { details } = result;
  return (
    typeof details === "object" &&
    details !== null &&
    !Array.isArray(details) &&
    details.runId === runId
  );
};

/**
 * Opens a script's run before pi starts it, and closes it with its
 * result, which it describes for the model (`described`); and counts and
 * records a script's call whose input pi refused, under the capability's
 * name, as any call of the run is. What the model reads of a step is
 * built from its run's record alone, whatever state that is in: the same
 * as pi first settles it and as pi takes it up again after a restart,
 * between the run's end and its result kept, where pi answers with the
 * script's result it kept and the run closed already keeps its end. A
 * tool's own call describes its result as its run ends (tools.ts
 * `callAs`); one pi ended itself (a stop, a restart) is described here
 * from its run's record too. pi's own result reaches the model only for a
 * call with no run: one pi refused or ended before its run opened.
 */
export const codeRunHooks = ({
  env,
  scope,
  runs,
  apis,
  ended,
}: CodeRunDeps): HookRegistration =>
  hook(ToolTask, {
    beforeTool: async (call) => {
      if (call.name === CODEMODE_TOOL_NAME && call.parent === undefined) {
        const { code: given } = call.arguments;
        const code = typeof given === "string" ? given : "";
        await runs.open({
          toolCallId: call.id,
          sourceHash: await sha256Hex(code),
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
      const runId = await runs.of(call.id);
      if (runId === undefined) {
        return scrubbed(
          onlyInScripts(apis, call.name) ? toldWhere(result, call.name) : result
        );
      }
      if (call.name !== CODEMODE_TOOL_NAME && builtBy(result, runId)) {
        return result;
      }
      // A run a revocation closed hands nothing on: the write it held is
      // declined in connect as far as it can be reached
      // (conversation.ts `#heldRevoked`).
      const end = await runs.close(runId, statusOf(result, ended(call.id)));
      return described(result, runId, end);
    },
  });
