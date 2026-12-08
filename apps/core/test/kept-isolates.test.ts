import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { isolateBase } from "@grasp-os/shared/runtime";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

// An isolate the quiet Loader keeps by name (@grasp-os/shared/quiet-loader,
// `kept`), through the real Loader. A Loader serves a warm isolate's code
// under an unchanged name, so what reaches a kept isolate again must be
// what it was started with: the same modules and settings reach the warm
// one, and changed modules (their content hash) or a changed setting start
// another, under the same name the caller gives.

/** The kept program's modules: one entrypoint that answers a constant. */
const modules = {
  mainModule: "answer.js",
  modules: {
    "answer.js": `import { WorkerEntrypoint } from "cloudflare:workers";
export class Answer extends WorkerEntrypoint {
  answer() {
    return "answer";
  }
}
`,
  },
};

/** A kept isolate's settings, at `cpuMs` of CPU time a call. */
const settingsAt = (cpuMs: number) => ({
  ...isolateBase,
  env: {},
  globalOutbound: null,
  limits: { cpuMs },
});

/**
 * `env.LOADER`, counting the isolates it starts: the Loader asks for an
 * isolate's code only when it starts one.
 */
const countingStarts = (): {
  loader: WorkerLoader;
  started: () => number;
} => {
  let starts = 0;
  return {
    loader: {
      get: (name, getCode) =>
        env.LOADER.get(name, async () => {
          starts += 1;
          return await getCode();
        }),
      load: (code) => {
        starts += 1;
        return env.LOADER.load(code);
      },
    },
    started: () => starts,
  };
};

/** What the kept isolate under `name`, of modules `contentHash`, with `settings` answers. */
const answerOf = async (
  loader: WorkerLoader,
  name: string,
  settings: ReturnType<typeof settingsAt>,
  contentHash = "answer-1"
): Promise<unknown> => {
  const entry: unknown = quietLoader(loader)
    .kept(
      name,
      contentHash,
      settings,
      async () => await Promise.resolve(modules)
    )
    .getEntrypoint("Answer");
  const answer: unknown =
    typeof entry === "object" && entry !== null
      ? Reflect.get(entry, "answer")
      : undefined;
  if (typeof answer !== "function") {
    throw new TypeError("The kept isolate has no answer");
  }
  return await Reflect.apply(answer, entry, []);
};

describe("an isolate the quiet Loader keeps", () => {
  it("is reached again with the same modules and settings, and started again once either changes", async () => {
    const { loader, started } = countingStarts();
    const name = "kept-isolates-test";

    const answers = [await answerOf(loader, name, settingsAt(1000))];
    const first = started();
    answers.push(await answerOf(loader, name, settingsAt(1000)));
    const again = started();
    answers.push(await answerOf(loader, name, settingsAt(2000)));
    const changedSettings = started();
    answers.push(await answerOf(loader, name, settingsAt(1000), "answer-2"));

    expect({
      answers,
      first: first <= 1,
      again: again - first,
      changedSettings: changedSettings - again,
      changedModules: started() - changedSettings,
    }).toStrictEqual({
      answers: ["answer", "answer", "answer", "answer"],
      first: true,
      again: 0,
      changedSettings: 1,
      changedModules: 1,
    });
  });

  it("refuses settings it can't name by their content", () => {
    expect(() =>
      quietLoader(env.LOADER).kept(
        "kept-isolates-test",
        "answer-1",
        { ...settingsAt(1000), env: { DB: env.DB } },
        async () => await Promise.resolve(modules)
      )
    ).toThrow("A kept isolate has no env, tails or outbound of its own.");
  });

  it("refuses settings that leave its network out, which would be its parent's", () => {
    // Its type asks for `globalOutbound: null`; a caller it doesn't type
    // is refused as it loads.
    const left = { ...settingsAt(1000) };
    Reflect.deleteProperty(left, "globalOutbound");
    expect(() =>
      quietLoader(env.LOADER).kept(
        "kept-isolates-test",
        "answer-1",
        left,
        async () => await Promise.resolve(modules)
      )
    ).toThrow(
      "A kept isolate has no network: its settings say `globalOutbound: null`."
    );
  });
});
