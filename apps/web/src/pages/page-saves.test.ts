// @vitest-environment happy-dom
import { fileErrors } from "@grasp-os/shared/app-files";
import { toast } from "@grasp-os/ui/components/toast";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { fileSaves } from "./page-saves.ts";
import type { Renewal } from "./page-saves.ts";

// A running App's saves, as the page makes them (page-saves.ts): only
// for the person's click, from the address core answered, each through a
// hidden frame of the page's own that lives as long as the App's frame.
// Whether the browser then saves is e2e/page-attacks.e2e.ts's, in three
// engines.

const file = "00000000-0000-4000-8000-000000000001";

/** The page's hidden frames, as the document holds them. */
const hiddenFrames = (): { sandbox: string | null; src: string }[] =>
  Array.from(document.querySelectorAll("iframe"), (frame) => ({
    sandbox: frame.getAttribute("sandbox"),
    src: frame.getAttribute("src") ?? "",
  }));

/**
 * The frame's renewal of its cookie, as the page holds it for a save:
 * how often the frame renewed (`resolve` ends each), and was let go of.
 */
const renewalOf = () => {
  const done = { renewed: 0, released: 0 };
  const renewing: PromiseWithResolvers<null>[] = [];
  const renewal: Renewal = {
    renew: async () => {
      done.renewed += 1;
      const one = Promise.withResolvers<null>();
      renewing.push(one);
      await one.promise;
    },
    release: () => {
      done.released += 1;
    },
  };
  return { renewal, done, renewing };
};

/** What `promise` settled as: undefined, or its refusal's code. */
const outcome = async (promise: Promise<void>): Promise<unknown> => {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error
      ? error.code
      : "refused";
  }
};

describe("a running App's saves, as the page makes them", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("saves nothing and asks core nothing without the person's click", async () => {
    const asked: string[] = [];
    const saves = fileSaves({
      take: () => false,
      address: async (resource, named) => {
        asked.push(`${resource}/${named}`);
        return await Promise.resolve("https://app.example/save");
      },
    });

    const { renewal, done } = renewalOf();
    const refused = await outcome(saves.save("attachments", file, renewal));
    saves.close();

    expect({ refused, asked, frames: hiddenFrames(), done }).toStrictEqual({
      refused: "file.gesture_required",
      asked: [],
      frames: [],
      done: { renewed: 0, released: 1 },
    });
  });

  it("follows each of core's addresses in a hidden frame of its own that may download and nothing else, and removes them with the App's frame", async () => {
    const clicks = [true, true];
    const saves = fileSaves({
      take: () => clicks.shift() ?? false,
      address: async (resource, named) =>
        await Promise.resolve(`https://app.example/${resource}/${named}`),
    });

    const first = renewalOf();
    const second = renewalOf();
    await saves.save("attachments", file, first.renewal);
    await saves.save("photos", file, second.renewal);
    const saving = hiddenFrames();
    const held = [first.done.released, second.done.released];
    saves.close();

    expect({
      saving,
      after: hiddenFrames(),
      held,
      released: [first.done.released, second.done.released],
    }).toStrictEqual({
      // Two saves in a row: the second cancels no download of the first.
      saving: [
        {
          sandbox: "allow-downloads",
          src: `https://app.example/attachments/${file}`,
        },
        {
          sandbox: "allow-downloads",
          src: `https://app.example/photos/${file}`,
        },
      ],
      after: [],
      // Each renewal held until the App's frame is gone.
      held: [0, 0],
      released: [1, 1],
    });
  });

  it("saves nothing core refused, and nothing it answers once the App's frame is gone", async () => {
    const answer = Promise.withResolvers<string>();
    const refusing = fileSaves({
      take: () => true,
      address: async () => {
        await Promise.resolve();
        throw fileErrors.create("file.not_found");
      },
    });
    const late = fileSaves({
      take: () => true,
      address: async () => await answer.promise,
    });

    const refused = await outcome(
      refusing.save("attachments", file, renewalOf().renewal)
    );
    const waiting = late.save("attachments", file, renewalOf().renewal);
    late.close();
    answer.resolve("https://app.example/save");
    await waiting;
    refusing.close();

    expect({ refused, frames: hiddenFrames() }).toStrictEqual({
      refused: "file.not_found",
      frames: [],
    });
  });

  it("has the frame renew its cookie once core refused a save at its address, and follows the same address once more, telling the person nothing", async () => {
    const told = vi.spyOn(toast, "error").mockReturnValue("told");
    const saves = fileSaves({
      take: () => true,
      address: async () => await Promise.resolve("https://app.example/save"),
    });
    const { renewal, done, renewing } = renewalOf();
    try {
      await saves.save("attachments", file, renewal);
      // Core's refusal is a document: the hidden frame loads it.
      document.querySelector("iframe")?.dispatchEvent(new Event("load"));
      const whileRenewing = hiddenFrames();
      renewing[0]?.resolve(null);
      await vi.waitFor(() => {
        expect(hiddenFrames()).toHaveLength(1);
      });

      expect({
        whileRenewing,
        followed: hiddenFrames(),
        done,
        told: told.mock.calls.length,
      }).toStrictEqual({
        whileRenewing: [],
        followed: [
          { sandbox: "allow-downloads", src: "https://app.example/save" },
        ],
        done: { renewed: 1, released: 1 },
        told: 0,
      });
    } finally {
      saves.close();
      told.mockRestore();
    }
  });

  it("tells the person once the address is refused again after the renewal, and follows it no more", async () => {
    const told = vi.spyOn(toast, "error").mockReturnValue("told");
    const saves = fileSaves({
      take: () => true,
      address: async () => await Promise.resolve("https://app.example/save"),
    });
    const { renewal, done, renewing } = renewalOf();
    try {
      await saves.save("attachments", file, renewal);
      document.querySelector("iframe")?.dispatchEvent(new Event("load"));
      renewing[0]?.resolve(null);
      await vi.waitFor(() => {
        expect(hiddenFrames()).toHaveLength(1);
      });
      // An address past its time, a file gone: refused again.
      document.querySelector("iframe")?.dispatchEvent(new Event("load"));

      expect({
        told: told.mock.calls.map(([words]): unknown => words),
        frames: hiddenFrames(),
        done,
      }).toStrictEqual({
        told: ["The file wasn't saved. Try again."],
        frames: [],
        done: { renewed: 1, released: 1 },
      });
    } finally {
      saves.close();
      told.mockRestore();
    }
  });
});
