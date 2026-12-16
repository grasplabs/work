import { describe, expect, it } from "vite-plus/test";

import { quietLoader } from "../src/quiet-loader.ts";
import type { QuietableCode, QuietableStub } from "../src/quiet-loader.ts";

// What the quiet Loader hands back of a call the runtime itself ended: the
// runtime's own error, untouched. Only what the isolate's code threw
// crosses rebuilt and bounded; a Worker stopped for its CPU time or memory
// rejects the call from outside the isolate, and core's platform sandbox
// tells the two limits apart by exactly that message (platform-sandbox.ts).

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

describe("Loader counts on the current sampled span", () => {
  it("counts actual loads per purpose and span without identifying the code", () => {
    const attributes = new Map<string, number>();
    const sampled = () => ({
      isTraced: true,
      setAttribute: (key: string, value: number) => attributes.set(key, value),
    });
    let span = sampled();
    const loader = quietLoader(endedWith(new Error("call ended")), {
      tracing: { getActiveSpan: () => span },
      purpose: "extract",
    });
    const isolate = loader.load(code);
    isolate.getEntrypoint("Run");
    isolate.getEntrypoint("Run");
    loader.load(code).getEntrypoint();
    loader.get(null, () => code).getEntrypoint();
    loader
      .kept(
        "private",
        "digest",
        {
          globalOutbound: null,
          compatibilityDate: code.compatibilityDate,
        },
        async () => {
          await Promise.resolve();
          return code;
        }
      )
      .getEntrypoint();
    expect(Object.fromEntries(attributes)).toStrictEqual({
      "grasp.loader.load.extract": 2,
      "grasp.loader.anonymous.extract": 1,
      "grasp.loader.named.extract": 1,
    });
    span = sampled();
    loader.load(code).getEntrypoint();
    expect(attributes.get("grasp.loader.load.extract")).toBe(1);
    span.isTraced = false;
    loader.load(code).getEntrypoint();
    expect(attributes.get("grasp.loader.load.extract")).toBe(1);
  });

  it("keeps a successful load usable when the trace has ended", () => {
    const loader = quietLoader(endedWith(new Error("call ended")), {
      tracing: {
        getActiveSpan: () => {
          throw new Error("span ended");
        },
      },
      purpose: "event",
    });
    expect(loader.load(code).getEntrypoint()).toBeDefined();
  });
});
