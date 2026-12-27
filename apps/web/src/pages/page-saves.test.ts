// @vitest-environment happy-dom
import { fileLimits } from "@grasp-os/shared/app-file-limits";
import { fileErrors } from "@grasp-os/shared/app-files";
import { toast } from "@grasp-os/ui/components/toast";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { fileSaves, madeFileSaves } from "./page-saves.ts";

// A running App's saves, as the page makes them (page-saves.ts): only
// for the person's click, from the address core answered, each through a
// hidden frame of the page's own that lives as long as the App's frame;
// and a file the App's page made itself, one a click, from an address of
// the page's own. Whether the browser then saves is
// e2e/page-attacks.e2e.ts's, in three engines.

const file = "00000000-0000-4000-8000-000000000001";

/** The page's hidden frames, as the document holds them. */
const hiddenFrames = (): { sandbox: string | null; src: string }[] =>
  Array.from(document.querySelectorAll("iframe"), (frame) => ({
    sandbox: frame.getAttribute("sandbox"),
    src: frame.getAttribute("src") ?? "",
  }));

/**
 * The frame's renewal of its cookie, as the page asks it: how often it was
 * asked, each ended by the test (`renewing`).
 */
const renewalOf = () => {
  const done = { renewed: 0 };
  const renewing: PromiseWithResolvers<null>[] = [];
  const renew = async (): Promise<void> => {
    done.renewed += 1;
    const one = Promise.withResolvers<null>();
    renewing.push(one);
    await one.promise;
  };
  return { renew, done, renewing };
};

/** Core's address for every save. */
const savedAt = async (): Promise<string> =>
  await Promise.resolve("https://app.example/save");

/** Core's refusal at its address, as the hidden frame `at` loads it. */
const refuse = (at = 0): void => {
  document.querySelectorAll("iframe")[at]?.dispatchEvent(new Event("load"));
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

    const refused = await outcome(
      saves.save("attachments", file, renewalOf().renew)
    );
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

    const { renew } = renewalOf();
    await saves.save("attachments", file, renew);
    await saves.save("photos", file, renew);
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

    const refused = await outcome(
      refusing.save("attachments", file, renewalOf().renew)
    );
    const waiting = late.save("attachments", file, renewalOf().renew);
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
    const saves = fileSaves({ take: () => true, address: savedAt });
    const { renew, done, renewing } = renewalOf();
    try {
      await saves.save("attachments", file, renew);
      // Core's refusal is a document: the hidden frame loads it.
      refuse();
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
        done: { renewed: 1 },
        told: 0,
      });
    } finally {
      saves.close();
      told.mockRestore();
    }
  });

  it("tells the person once the address is refused again after the renewal, and follows it no more", async () => {
    const told = vi.spyOn(toast, "error").mockReturnValue("told");
    const saves = fileSaves({ take: () => true, address: savedAt });
    const { renew, done, renewing } = renewalOf();
    try {
      await saves.save("attachments", file, renew);
      refuse();
      renewing[0]?.resolve(null);
      await vi.waitFor(() => {
        expect(hiddenFrames()).toHaveLength(1);
      });
      // An address past its time, a file gone: refused again.
      refuse();

      expect({
        told: told.mock.calls.map(([words]): unknown => words),
        frames: hiddenFrames(),
        done,
      }).toStrictEqual({
        told: ["The file wasn't saved. Try again."],
        frames: [],
        done: { renewed: 1 },
      });
    } finally {
      saves.close();
      told.mockRestore();
    }
  });

  it("tells the person at once, and follows nothing, when the frame couldn't renew", async () => {
    const told = vi.spyOn(toast, "error").mockReturnValue("told");
    const saves = fileSaves({ take: () => true, address: savedAt });
    const { renew, renewing } = renewalOf();
    try {
      await saves.save("attachments", file, renew);
      refuse();
      renewing[0]?.reject(new Error("The frame handed no renewal."));
      await vi.waitFor(() => {
        expect(told).toHaveBeenCalledOnce();
      });

      expect(hiddenFrames()).toStrictEqual([]);
    } finally {
      saves.close();
      told.mockRestore();
    }
  });

  it("tells the person once the address's time is up while the frame renews, and follows nothing, however late the renewal ends", async () => {
    vi.useFakeTimers();
    const told = vi.spyOn(toast, "error").mockReturnValue("told");
    const saves = fileSaves({ take: () => true, address: savedAt });
    const { renew, renewing } = renewalOf();
    try {
      await saves.save("attachments", file, renew);
      refuse();
      await vi.advanceTimersByTimeAsync(fileLimits.saveAddressMs - 1);
      const before = told.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1);
      const atTheEnd = told.mock.calls.length;
      renewing[0]?.resolve(null);
      await vi.advanceTimersByTimeAsync(0);

      expect({ before, atTheEnd, frames: hiddenFrames() }).toStrictEqual({
        before: 0,
        atTheEnd: 1,
        frames: [],
      });
    } finally {
      saves.close();
      told.mockRestore();
      vi.useRealTimers();
    }
  });

  it("asks no renewal, follows nothing and tells the person, once core's refusal comes at the address's time or after", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const told = vi.spyOn(toast, "error").mockReturnValue("told");
    const saves = fileSaves({ take: () => true, address: savedAt });
    const asked = { renewed: 0 };
    try {
      await saves.save("attachments", file, async () => {
        asked.renewed += 1;
        await Promise.resolve();
      });
      await vi.advanceTimersByTimeAsync(fileLimits.saveAddressMs);
      refuse();
      await vi.advanceTimersByTimeAsync(0);

      expect({
        asked,
        frames: hiddenFrames(),
        told: told.mock.calls.length,
      }).toStrictEqual({ asked: { renewed: 0 }, frames: [], told: 1 });
    } finally {
      saves.close();
      told.mockRestore();
      vi.useRealTimers();
    }
  });

  it("waits on a renewal for a refusal part-way through the address's time only for the time left", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const told = vi.spyOn(toast, "error").mockReturnValue("told");
    const saves = fileSaves({ take: () => true, address: savedAt });
    const { renew } = renewalOf();
    const part = fileLimits.saveAddressMs / 3;
    try {
      await saves.save("attachments", file, renew);
      await vi.advanceTimersByTimeAsync(part);
      refuse();
      await vi.advanceTimersByTimeAsync(fileLimits.saveAddressMs - part - 1);
      const before = told.mock.calls.length;
      await vi.advanceTimersByTimeAsync(1);

      expect({
        before,
        atTheEnd: told.mock.calls.length,
        frames: hiddenFrames(),
      }).toStrictEqual({ before: 0, atTheEnd: 1, frames: [] });
    } finally {
      saves.close();
      told.mockRestore();
      vi.useRealTimers();
    }
  });

  it("follows nothing more and tells nobody once the App's frame is gone while it renews", async () => {
    vi.useFakeTimers();
    const told = vi.spyOn(toast, "error").mockReturnValue("told");
    const saves = fileSaves({ take: () => true, address: savedAt });
    const { renew, renewing } = renewalOf();
    try {
      await saves.save("attachments", file, renew);
      refuse();
      saves.close();
      renewing[0]?.resolve(null);
      await vi.advanceTimersByTimeAsync(0);

      expect({
        frames: hiddenFrames(),
        told: told.mock.calls.length,
      }).toStrictEqual({ frames: [], told: 0 });
    } finally {
      told.mockRestore();
      vi.useRealTimers();
    }
  });
});

/**
 * `madeFileSaves` on a port of its own, with `clicks` the person's clicks
 * in the frame: what it saved, and what it left to the bridge after it.
 */
const savingWith = (clicks: boolean[]) => {
  const saved: { name: string; bytes: Blob }[] = [];
  const addresses = new Map<string, Blob>();
  vi.spyOn(URL, "createObjectURL").mockImplementation((made) => {
    const address = `blob:https://grasp.example/${addresses.size}`;
    if (made instanceof Blob) {
      addresses.set(address, made);
    }
    return address;
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
    function clicked(this: HTMLAnchorElement) {
      const bytes = addresses.get(this.href);
      if (bytes !== undefined) {
        saved.push({ name: this.download, bytes });
      }
    }
  );
  const port = new EventTarget();
  const stop = madeFileSaves(port, () => clicks.shift() ?? false);
  const passed: unknown[] = [];
  port.addEventListener("message", (event) => {
    passed.push(event instanceof MessageEvent ? event.data : undefined);
  });
  const hand = (data: unknown): void => {
    port.dispatchEvent(new MessageEvent("message", { data }));
  };
  return { saved, passed, hand, stop };
};

describe("a file the App's page made itself, as the page saves it", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("saves one handed file for each of the person's clicks in the frame, and leaves everything else to the bridge", () => {
    const { saved, passed, hand, stop } = savingWith([true]);
    const table = new Blob(["name,total\nAda,3\n"], { type: "text/csv" });

    hand({ save: table, name: "table.csv" });
    // A second file on the same click, and text from the page's code.
    hand({ save: table, name: "again.csv" });
    hand("ask");
    hand({ save: "MZ", name: "not-a-file.exe" });
    stop();
    hand({ save: table, name: "stopped.csv" });

    expect({
      saved: saved.map(({ name }) => name),
      passed,
    }).toStrictEqual({
      saved: ["table.csv"],
      passed: [
        "ask",
        { save: "MZ", name: "not-a-file.exe" },
        { save: table, name: "stopped.csv" },
      ],
    });
  });

  it("saves the page's bytes as plain bytes under its name made safe, never as a page", async () => {
    const { saved, hand } = savingWith([true, true]);
    const page = "<script>alert(1)</script>";

    hand({
      save: new Blob([page], { type: "text/html" }),
      name: "report.html",
    });
    hand({
      save: new Blob(["<svg/>"], { type: "image/svg+xml" }),
      name: `../invoice${String.fromCodePoint(0x20_2e)}gpj.exe`,
    });

    await expect(
      Promise.all(
        saved.map(async ({ name, bytes }) => ({
          name,
          type: bytes.type,
          bytes: await bytes.text(),
        }))
      )
    ).resolves.toStrictEqual([
      {
        name: "report.html.txt",
        type: "application/octet-stream",
        bytes: page,
      },
      {
        name: "invoicegpj.exe.txt",
        type: "application/octet-stream",
        bytes: "<svg/>",
      },
    ]);
  });

  it("says a file larger than an App's file is too large, once for the person's click, and cuts a long name", () => {
    const { saved, passed, hand } = savingWith([true, true]);
    const said = vi.spyOn(toast, "error").mockReturnValue("");
    const large = new Blob([new Uint8Array(fileLimits.bytes + 1)]);

    hand({ save: large, name: "large.bin" });
    const long = "a".repeat(fileLimits.nameLength);
    hand({ save: new Blob(["a"]), name: `${long}.csv` });
    // No click of the person's: nothing is said of it either.
    hand({ save: large, name: "again.bin" });

    expect({
      saved: saved.map(({ name }) => name),
      passed,
      said: said.mock.calls,
    }).toStrictEqual({
      saved: [long],
      passed: [],
      said: [
        [
          "This file is too large to save. An App can save files of up to 25 MB.",
        ],
      ],
    });
  });
});
