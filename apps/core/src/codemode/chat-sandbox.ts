import { RemoteCodemodeSandbox } from "@earendil-works/pi-codemode/portable";
import type {
  CodemodeErrorKind,
  CodemodeResult,
  CodemodeRun,
  CodemodeRunOptions,
  RemoteCodemodeSandboxOptions,
} from "@earendil-works/pi-codemode/portable";

import type { CodeRunStatus } from "../platform/code-run-statuses.ts";
import { scriptCall } from "./sandbox-host.ts";

/**
 * How a script that failed ended, by how its sandbox says it did: a
 * sandbox's failure is `cpu_exceeded` where the runtime ended it for its
 * CPU time (`statusOf`). None where its sandbox was aborted: a stopped
 * turn's call pi ends as aborted (chat/assistant/code-runs.ts `statusOf`), and
 * otherwise pi stopped the script itself, having ended its call another way.
 */
const failures: Record<CodemodeErrorKind, CodeRunStatus | undefined> = {
  script: "threw",
  timeout: "wall_expired",
  sandbox: "crashed",
  aborted: undefined,
};

/**
 * How a script ended, by its sandbox's own result, before pi formats
 * anything a script could also print.
 */
const statusOf = (result: CodemodeResult): CodeRunStatus | undefined => {
  if (result.ok) {
    return "completed";
  }
  const { kind, message } = result.error;
  return kind === "sandbox" && /exceeded CPU time limit/u.test(message)
    ? "cpu_exceeded"
    : failures[kind];
};

/**
 * pi's remote sandbox (`RemoteCodemodeSandbox`), held to the chat's own
 * bounds: at most `timeoutMs` a run, which pi's start leaves to its
 * caller. And with no store: a script's `load()` finds nothing and its
 * `store()` keeps nothing, as nothing it keeps would pass the chat's
 * redaction, erasure or revocation of what it read. It tells how each
 * script ended (`ended`), by the code tool call that ran it.
 */
export class ChatSandbox extends RemoteCodemodeSandbox {
  readonly #wallMs: number;
  readonly #ended = new Map<string, CodeRunStatus>();

  constructor(options: RemoteCodemodeSandboxOptions & { timeoutMs: number }) {
    super(options);
    this.#wallMs = options.timeoutMs;
  }

  /** How the script of code tool call `callId` ended, told once. */
  ended(callId: string): CodeRunStatus | undefined {
    const status = this.#ended.get(callId);
    this.#ended.delete(callId);
    return status;
  }

  override start(code: string, options: CodemodeRunOptions): CodemodeRun {
    const callId = scriptCall.getStore();
    const run = super.start(code, {
      ...options,
      store: {},
      timeoutMs: Math.min(options.timeoutMs ?? this.#wallMs, this.#wallMs),
    });
    return {
      get finished() {
        return run.finished;
      },
      deliver: (...args) => {
        run.deliver(...args);
      },
      result: (async () => {
        const result = await run.result;
        const status = statusOf(result);
        if (callId !== undefined && status !== undefined) {
          this.#ended.set(callId, status);
        }
        return result.ok
          ? { ...result, storeWrites: { set: {}, delete: [] } }
          : result;
      })(),
    };
  }
}
