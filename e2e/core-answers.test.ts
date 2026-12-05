import { setTimeout as sleep } from "node:timers/promises";

import { describe, expect, it } from "vite-plus/test";

import { coreAnswers } from "./core-answers.ts";
import type { WatchedPage, WatchedSocket } from "./core-answers.ts";

// The wait on core's answer to a step's call (core-answers.ts), on a page
// and its connection to core played here: answered, refused (as expected
// or not), never made, never answered, cut off from either side, an action
// that fails, a call matched by its method alone, the IDs Cap'n Web gives
// every `push`, `stream` and `pipe`, and a page that opened before it was
// watched.

const publish = ["drafts", "publish"];

/** A frame of `message`, as Playwright hands it over. */
const frameOf = (message: unknown) => ({ payload: JSON.stringify(message) });

/** A page with one connection to core, and what each side sends on it. */
const connected = () => {
  type Frame = ReturnType<typeof frameOf>;
  const heard = new Map<string, ((frame: Frame) => void)[]>();
  const hear = (event: string, frame: Frame = frameOf(null)): void => {
    for (const listener of heard.get(event) ?? []) {
      listener(frame);
    }
  };
  const socket: WatchedSocket = {
    url: () => "wss://localhost/rpc",
    on: (event: string, listener: (frame: Frame) => void) => {
      heard.set(event, [...(heard.get(event) ?? []), listener]);
    },
  };
  let opened: ((each: WatchedSocket) => void) | undefined;
  const page: WatchedPage = {
    url: () => "about:blank",
    on: (_event, listener) => {
      opened = listener;
    },
  };
  const answers = coreAnswers(page, 50);
  opened?.(socket);
  return {
    answers,
    /** The page sends `message`. */
    sends: (message: unknown) => {
      hear("framesent", frameOf(message));
    },
    /** Core sends `message`. */
    replies: (message: unknown) => {
      hear("framereceived", frameOf(message));
    },
    drops: () => {
      hear("close");
    },
  };
};

/** Whether `wait` is still waiting a moment on. */
const stillWaiting = async (wait: Promise<string>): Promise<boolean> =>
  (await Promise.race([wait, sleep(10).then(() => "waiting")])) === "waiting";

/** Core's refusal of a draft written over since it was read, as Cap'n Web writes it. */
const conflict = [
  "error",
  "Error",
  "Someone changed this draft since you read it.",
  null,
  { code: "draft.conflict" },
];

/** What the page is told when the connection a call went on ends first. */
const ends =
  "drafts.publish was sent, and the page's connection to core ended before core answered it";

/** A call of `method` with `args`, as Cap'n Web pushes it. */
const call = (method: string[], args: unknown[] = []) => [
  "push",
  ["pipeline", 0, method, args],
];

/** How a wait ended: done, or the words it failed with. */
const ended = async (wait: Promise<void>): Promise<string> => {
  try {
    await wait;
    return "answered";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

describe(coreAnswers, () => {
  it("ends once core answers the call the action made", async () => {
    const link = connected();

    const wait = link.answers.answerTo(publish, async () => {
      link.sends(call(publish));
      await Promise.resolve();
    });
    link.replies(["resolve", 1, null]);

    await expect(ended(wait)).resolves.toBe("answered");
  });

  it("fails naming the call when core refuses it, with core's error code", async () => {
    const link = connected();

    const wait = link.answers.answerTo(publish, async () => {
      link.sends(call(publish));
      await Promise.resolve();
    });
    link.replies(["reject", 1, conflict]);

    await expect(ended(wait)).resolves.toBe(
      "Core refused drafts.publish: draft.conflict"
    );
  });

  it("ends once core refuses a call with the error the step expects, and fails when core answers it or refuses it with another", async () => {
    const links = [connected(), connected(), connected()];
    const waits = links.map(
      async (link) =>
        await ended(
          link.answers.answerTo(
            publish,
            async () => {
              link.sends(call(publish));
              await Promise.resolve();
            },
            { refused: "draft.conflict" }
          )
        )
    );
    const [refused, answered, other] = links;
    refused?.replies(["reject", 1, conflict]);
    answered?.replies(["resolve", 1, null]);
    other?.replies([
      "reject",
      1,
      ["error", "Error", "Nothing to publish", null, { code: "draft.empty" }],
    ]);

    await expect(Promise.all(waits)).resolves.toStrictEqual([
      "answered",
      "Core answered drafts.publish, which the step expects it to refuse",
      "Core refused drafts.publish with draft.empty, where the step expects draft.conflict",
    ]);
  });

  it("fails in time, saying the call was never made, or made and never answered", async () => {
    const never = connected();
    const unanswered = connected();

    const results = await Promise.all([
      ended(never.answers.answerTo(publish, async () => {})),
      ended(
        unanswered.answers.answerTo(publish, async () => {
          unanswered.sends(call(publish));
          await Promise.resolve();
        })
      ),
    ]);

    expect(results).toStrictEqual([
      "The page never called drafts.publish within 50 ms of the step",
      "Core didn't answer drafts.publish within 50 ms",
    ]);
  });

  it("fails at once when the connection the call went on ends, or either side aborts it, before core answers", async () => {
    const links = [connected(), connected(), connected()];
    const waits = links.map(
      async (link) =>
        await ended(
          link.answers.answerTo(publish, async () => {
            link.sends(call(publish));
            await Promise.resolve();
          })
        )
    );
    const [dropped, aborted, left] = links;
    dropped?.drops();
    aborted?.replies(["abort", ["error", "Error", "gone"]]);
    // The page's own side ends the session, as it does when it leaves.
    left?.sends(["abort", ["error", "Error", "left"]]);

    await expect(Promise.all(waits)).resolves.toStrictEqual([ends, ends, ends]);
  });

  it("lets go of the call when the action fails, so the next step takes the next call", async () => {
    const link = connected();

    const failed = await ended(
      link.answers.answerTo(publish, async () => {
        await Promise.reject(new Error("The button never showed"));
      })
    );
    const next = link.answers.answerTo(publish, async () => {
      link.sends(call(publish));
      await Promise.resolve();
    });
    link.replies(["resolve", 1, null]);

    expect({ failed, next: await ended(next) }).toStrictEqual({
      failed: "The button never showed",
      next: "answered",
    });
  });

  it("takes only a call of the method itself, not one whose arguments hold its name", async () => {
    const link = connected();

    const wait = link.answers.answerTo(publish, async () => {
      link.sends(call(["notes", "save"], [["drafts", "publish"]]));
      link.sends(call(publish));
      await Promise.resolve();
    });
    // The other call's answer, then the method's own.
    link.replies(["resolve", 1, null]);
    const early = await stillWaiting(ended(wait));
    link.replies(["resolve", 2, null]);

    expect({ early, after: await ended(wait) }).toStrictEqual({
      early: true,
      after: "answered",
    });
  });

  it("numbers every push, stream and pipe, so a call after a pipe is matched to its own answer", async () => {
    const link = connected();

    const wait = link.answers.answerTo(publish, async () => {
      link.sends(["pipe"]);
      link.sends(["stream", ["pipeline", 0, ["files", "write"], []]]);
      link.sends(["pull", 1]);
      link.sends(call(publish));
      await Promise.resolve();
    });
    link.replies(["resolve", 1, null]);
    link.replies(["resolve", 2, null]);
    const early = await stillWaiting(ended(wait));
    link.replies(["resolve", 3, null]);

    expect({ early, after: await ended(wait) }).toStrictEqual({
      early: true,
      after: "answered",
    });
  });

  it("refuses to watch a page that has opened already, whose connection it can't see", () => {
    const opened: WatchedPage = {
      url: () => "https://localhost/apps",
      on: () => {},
    };

    expect(() => coreAnswers(opened)).toThrow(
      "coreAnswers sees only connections a page opens after it is attached: attach it before https://localhost/apps opened"
    );
  });
});
