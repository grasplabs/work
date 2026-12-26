import { describe, expect, it } from "vite-plus/test";

import { quietLoader } from "../src/quiet-loader.ts";
import type { QuietableCode, QuietableStub } from "../src/quiet-loader.ts";

// What the quiet Loader hands back of a call the runtime itself ended: the
// runtime's own error, untouched. Only what the isolate's code threw
// crosses rebuilt and bounded; a Worker stopped for its CPU time or memory
// rejects the call from outside the isolate, and core's platform sandbox
// tells the two limits apart by exactly that message
// (sandbox/platform-sandbox.ts).

const code: QuietableCode = {
  mainModule: "main.js",
  modules: { "main.js": "export class Run {}" },
  compatibilityDate: "2026-09-15",
};

/** A call the runtime ends with `error`, as it ends one past a limit. */
const endedCall = async (ended: Error): Promise<never> => {
  await Promise.resolve();
  throw ended;
};

/** A Loader whose every call is ended by the runtime with `ended`. */
const endedWith = (ended: Error) => ({
  get: (): QuietableStub => ({
    getEntrypoint: () => ({
      run: async (): Promise<never> => await endedCall(ended),
    }),
    getDurableObjectClass: () => {},
  }),
  load: (): QuietableStub => ({
    getEntrypoint: () => ({}),
    getDurableObjectClass: () => {},
  }),
});

describe("a call the runtime ended, through the quiet Loader", () => {
  it.each(["Worker exceeded CPU time limit.", "Worker exceeded memory limit."])(
    "rejects with the runtime's own error: %s",
    async (message) => {
      const limit = new Error(message);
      const entry = quietLoader(endedWith(limit))
        .get(null, () => code)
        .getEntrypoint("Run");
      const run: unknown =
        typeof entry === "object" && entry !== null
          ? Reflect.get(entry, "run")
          : undefined;
      let thrown: unknown;
      try {
        if (typeof run !== "function") {
          throw new TypeError("No run to call");
        }
        await Reflect.apply(run, entry, []);
      } catch (error) {
        thrown = error;
      }

      expect(thrown).toBe(limit);
    }
  );
});

const sampledSpan = () => {
  const attributes = new Map<string, number>();
  return {
    attributes,
    isTraced: true,
    setAttribute: (key: string, value: number) => attributes.set(key, value),
  };
};

const unavailable = (): never => {
  throw new Error("span ended");
};

describe("Loader counts on the current sampled span", () => {
  it("counts fresh calls across wrappers by purpose, once per actual load", () => {
    let span = sampledSpan();
    const tracing = { getActiveSpan: () => span };
    const worker = endedWith(new Error("call ended"));
    const loader = quietLoader(worker, { tracing, purpose: "extract" });
    const isolate = loader.load(code);
    isolate.getEntrypoint("Run");
    isolate.getEntrypoint("Run");
    isolate.getDurableObjectClass?.("Server");
    quietLoader(worker, { tracing, purpose: "extract" })
      .load(code)
      .getEntrypoint();
    const workflow = quietLoader(worker, { tracing, purpose: "workflow" }).get(
      null,
      () => code
    );
    workflow.getEntrypoint("Run");
    workflow.getDurableObjectClass?.("Server");
    expect(Object.fromEntries(span.attributes)).toStrictEqual({
      "grasp.loader.fresh.extract": 3,
      "grasp.loader.fresh.workflow": 2,
    });
    span = sampledSpan();
    loader.load(code).getEntrypoint();
    span.isTraced = false;
    loader.load(code).getEntrypoint();
    expect(span.attributes.get("grasp.loader.fresh.extract")).toBe(1);
  });

  it("counts cold reads on their lookup's span without identifying the code", async () => {
    const first = sampledSpan();
    let span = first;
    const worker = endedWith(new Error("call ended"));
    const reads: (() => QuietableCode | Promise<QuietableCode>)[] = [];
    const loader = quietLoader(
      {
        ...worker,
        get: (_name, read) => {
          reads.push(read);
          return worker.get();
        },
      },
      { tracing: { getActiveSpan: () => span }, purpose: "app" }
    );
    const kept = loader.kept(
      "private",
      "digest",
      { globalOutbound: null, compatibilityDate: code.compatibilityDate },
      async () => await Promise.resolve(code)
    );
    kept.getEntrypoint("Run");
    kept.getEntrypoint("Run");
    span = sampledSpan();
    // Only the first lookup needed code, and the callback ran later.
    await reads[0]?.();
    expect(Object.fromEntries(first.attributes)).toStrictEqual({
      "grasp.loader.kept.app": 2,
      "grasp.loader.cold.app": 1,
    });
    expect(span.attributes.size).toBe(0);
  });

  it("counts a refused lookup and preserves the Loader's error", () => {
    const span = sampledSpan();
    const refused = new Error("private name");
    const loader = quietLoader(
      {
        ...endedWith(refused),
        get: (): never => {
          throw refused;
        },
      },
      { tracing: { getActiveSpan: () => span }, purpose: "connectorHttp" }
    );
    const isolate = loader.kept(
      "private",
      "digest",
      { globalOutbound: null },
      async () => await Promise.resolve(code)
    );
    expect(() => isolate.getEntrypoint()).toThrow(refused);
    expect(Object.fromEntries(span.attributes)).toStrictEqual({
      "grasp.loader.kept.connectorHttp": 1,
    });
  });

  it("drops unknown purposes even when supplied at runtime", () => {
    const span = sampledSpan();
    const trace = {
      tracing: { getActiveSpan: () => span },
      purpose: "connectorOverflow",
    } as const;
    const worker = endedWith(new Error("call ended"));
    quietLoader(worker, trace).load(code).getEntrypoint();
    Reflect.set(trace, "purpose", "private name");
    expect(quietLoader(worker, trace).load(code).getEntrypoint()).toBeDefined();
    expect(Object.fromEntries(span.attributes)).toStrictEqual({
      "grasp.loader.fresh.connectorOverflow": 1,
    });
  });

  it("keeps a successful load usable when tracing is unavailable or has ended", () => {
    for (const getActiveSpan of [
      unavailable,
      () => ({ isTraced: true, setAttribute: unavailable }),
    ]) {
      const loader = quietLoader(endedWith(new Error("call ended")), {
        tracing: { getActiveSpan },
        purpose: "connector",
      });
      expect(loader.load(code).getEntrypoint()).toBeDefined();
    }
  });
});
