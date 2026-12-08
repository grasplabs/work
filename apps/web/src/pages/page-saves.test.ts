// @vitest-environment happy-dom
import { fileErrors } from "@grasp-os/shared/app-files";
import { toast } from "@grasp-os/ui/components/toast";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { fileSaves } from "./page-saves.ts";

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

    const refused = await outcome(saves.save("attachments", file));
    saves.close();

    expect({ refused, asked, frames: hiddenFrames() }).toStrictEqual({
      refused: "file.gesture_required",
      asked: [],
      frames: [],
    });
  });

  it("follows each of core's addresses in a hidden frame of its own that may download and nothing else, and removes them with the App's frame", async () => {
    const clicks = [true, true];
    const saves = fileSaves({
      take: () => clicks.shift() ?? false,
      address: async (resource, named) =>
        await Promise.resolve(`https://app.example/${resource}/${named}`),
    });

    await saves.save("attachments", file);
    await saves.save("photos", file);
    const saving = hiddenFrames();
    saves.close();

    expect({ saving, after: hiddenFrames() }).toStrictEqual({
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

    const refused = await outcome(refusing.save("attachments", file));
    const waiting = late.save("attachments", file);
    late.close();
    answer.resolve("https://app.example/save");
    await waiting;
    refusing.close();

    expect({ refused, frames: hiddenFrames() }).toStrictEqual({
      refused: "file.not_found",
      frames: [],
    });
  });

  it("tells the person of a save core refused at its address, which its hidden frame loaded, and takes that frame away", async () => {
    const told = vi.spyOn(toast, "error").mockReturnValue("told");
    const saves = fileSaves({
      take: () => true,
      address: async () => await Promise.resolve("https://app.example/save"),
    });
    try {
      await saves.save("attachments", file);
      const before = told.mock.calls.length;
      // Core's refusal is a document: the hidden frame loads it.
      document.querySelector("iframe")?.dispatchEvent(new Event("load"));

      expect({
        before,
        told: told.mock.calls.map(([words]): unknown => words),
        frames: hiddenFrames(),
      }).toStrictEqual({
        before: 0,
        told: ["The file wasn't saved. Try again."],
        frames: [],
      });
    } finally {
      saves.close();
      told.mockRestore();
    }
  });
});
