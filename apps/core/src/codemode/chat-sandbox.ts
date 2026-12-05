import { RemoteCodemodeSandbox } from "@earendil-works/pi-codemode/portable";
import type {
  CodemodeError,
  CodemodeRun,
  CodemodeRunOptions,
  RemoteCodemodeSandboxOptions,
} from "@earendil-works/pi-codemode/portable";

/** pi's own leads of how it ended a script (`formatError`). */
const piLead = /^Script (?:timed out|sandbox failed|aborted):/u;

/**
 * `error` as pi reports it, but a script's own never leading as pi's do,
 * so no script passes its error off as its sandbox's end (code-runs.ts
 * `statusOf`).
 */
const ownError = (error: CodemodeError): CodemodeError => {
  if (error.kind !== "script") {
    return error;
  }
  const head = error.stack ?? `${error.name ?? "Error"}: ${error.message}`;
  return piLead.test(head) ? { ...error, stack: `Error: ${head}` } : error;
};

/**
 * pi's remote sandbox (`RemoteCodemodeSandbox`), held to the chat's own
 * bounds whatever a script's options ask (`// @options`): at most
 * `timeoutMs` a run, which pi's start leaves to its caller. And with no
 * store: a script's `load()` finds nothing and its `store()` keeps
 * nothing, as nothing it keeps would pass the chat's redaction, erasure
 * or revocation of what it read.
 */
export class ChatSandbox extends RemoteCodemodeSandbox {
  readonly #wallMs: number;

  constructor(options: RemoteCodemodeSandboxOptions & { timeoutMs: number }) {
    super(options);
    this.#wallMs = options.timeoutMs;
  }

  override start(code: string, options: CodemodeRunOptions): CodemodeRun {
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
        return result.ok
          ? { ...result, storeWrites: { set: {}, delete: [] } }
          : { ...result, error: ownError(result.error) };
      })(),
    };
  }
}
