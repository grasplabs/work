/**
 * How modules load in core's test runtime, which every object and request
 * share (module-loads.ts): an object's import never waits on another
 * object's. Each test imports the fixture under a URL of its own, while
 * every question to Vitest about it is held, as one asked by an object
 * that is then aborted is held for ever.
 */
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { runnerOf } from "./background-calls.ts";

/** The fixture under a URL no import used before. */
const freshUrl = (): string =>
  `./fixtures/lazy-module.ts?load=${crypto.randomUUID()}`;

/** Resolves once `ready` holds, looking on the caller's own timer, or false past `ms`. */
const until = async (ready: () => boolean, ms: number): Promise<boolean> => {
  const endsAt = Date.now() + ms;
  while (!ready()) {
    if (Date.now() >= endsAt) {
      return false;
    }
    // One look after the other.
    // oxlint-disable-next-line no-await-in-loop
    await scheduler.wait(5);
  }
  return true;
};

/** `work`'s answer, or `timed out` past `ms`. */
const within = async <T>(work: Promise<T>, ms: number) =>
  await Promise.race([
    work,
    scheduler.wait(ms).then(() => "timed out" as const),
  ]);

/**
 * Runs `test` while every question to Vitest about `url` waits until
 * `released` is set, on the asker's own timer; `asked` counts them.
 */
const holdingQuestions = async (
  url: string,
  test: (hold: { asked: number; released: boolean }) => Promise<void>
): Promise<void> => {
  const transport: unknown = Reflect.get(runnerOf() ?? {}, "transport");
  const invoke: unknown =
    typeof transport === "object" && transport !== null
      ? Reflect.get(transport, "invoke")
      : undefined;
  if (typeof transport !== "object" || transport === null) {
    throw new TypeError("Expected the module runner's transport");
  }
  if (typeof invoke !== "function") {
    throw new TypeError("Expected the module runner's transport to invoke");
  }
  const marker = new URL(url, "file:///").search;
  const hold = { asked: 0, released: false };
  Reflect.set(transport, "invoke", async (...args: unknown[]) => {
    if (args[0] === "fetchModule" && JSON.stringify(args[1]).includes(marker)) {
      hold.asked += 1;
      await until(() => hold.released, Number.POSITIVE_INFINITY);
    }
    const answer: unknown = await Reflect.apply(invoke, transport, args);
    return answer;
  });
  try {
    await test(hold);
  } finally {
    hold.released = true;
    Reflect.set(transport, "invoke", invoke);
  }
};

/** How often counted-module.ts has been evaluated in this runtime, under any URL. */
const evaluations = (): number => {
  const counted: unknown = Reflect.get(
    globalThis,
    Symbol.for("grasp.counted-module-evaluations")
  );
  return typeof counted === "number" ? counted : 0;
};

/** A new object of core's, to import from. */
const anObject = () =>
  env.WORKSPACES.getByName(`module-loads-${crypto.randomUUID()}`);

/** `url` imported in a new object: what it exports as `loaded`. */
const importedInObject = async (url: string): Promise<string> =>
  await runInDurableObject(anObject(), async () => {
    const module: unknown = await import(url);
    return String(Reflect.get(module ?? {}, "loaded"));
  });

describe("loading modules in core's test runtime", () => {
  it("loads a module for an object though another object, which asked for it first, was aborted while it asked", async () => {
    const url = freshUrl();
    await holdingQuestions(url, async (hold) => {
      const first = runInDurableObject(anObject(), async (_object, state) => {
        const importing = import(url);
        await until(() => hold.asked >= 1, 10_000);
        state.abort("Aborted by the test while it asked");
        await importing;
      }).catch(() => "aborted");
      await expect(within(first, 10_000)).resolves.toBe("aborted");

      const second = importedInObject(url);
      await expect(
        until(() => hold.asked >= 2, 10_000),
        "the second object's import waited on the aborted object's question"
      ).resolves.toBeTruthy();
      hold.released = true;
      await expect(within(second, 10_000)).resolves.toBe("loaded");
    });
  });

  it("answers objects' imports of a module the runtime has loaded without asking for it again", async () => {
    const url = freshUrl();
    await import(url);
    await holdingQuestions(url, async (hold) => {
      await expect(
        within(
          Promise.all([importedInObject(url), importedInObject(url)]),
          10_000
        ),
        "an import of a loaded module waited on a question to Vitest"
      ).resolves.toStrictEqual(["loaded", "loaded"]);
      expect(hold.asked).toBe(0);
    });
  });

  it("evaluates a module once for two objects that import it at the same time, both asking for it", async () => {
    const url = `./fixtures/counted-module.ts?load=${crypto.randomUUID()}`;
    const before = evaluations();
    await holdingQuestions(url, async (hold) => {
      const imported = async () =>
        await runInDurableObject(anObject(), async () => {
          const module: unknown = await import(url);
          return String(Reflect.get(module ?? {}, "evaluation"));
        });
      const both = Promise.all([imported(), imported()]);
      // Each asked for itself, neither answered yet.
      await expect(until(() => hold.asked >= 2, 10_000)).resolves.toBeTruthy();
      hold.released = true;
      const [first, second] = await within(both, 10_000).then((answer) =>
        answer === "timed out" ? ["timed out", "timed out"] : answer
      );
      expect({
        same: first === second,
        evaluated: evaluations() - before,
      }).toStrictEqual({
        same: true,
        evaluated: 1,
      });
    });
  });
});
