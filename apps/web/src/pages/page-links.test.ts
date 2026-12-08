import type { LinkIntent } from "@grasp-os/shared/app-link-limits";
import type { LinkDecision } from "@grasp-os/shared/app-links";
import { describe, expect, it } from "vite-plus/test";

import { frameActs } from "./frame-acts.ts";
import { frameGesture, linkOpener, refuseLinks } from "./page-links.ts";
import type { LinkChannel, LinkPage } from "./page-links.ts";

// The page's side of a frame's links: a link opens only as core answered
// it, directly after the person's click in the frame, otherwise once they
// confirmed it in the page's dialog naming its origin; and the frame
// hears only whether it opened. Core's own decisions are app-links.test.ts's
// in core.

/** What the fake core decided, and how it was asked. */
interface Asked {
  checked: string[];
  opened: { url: string; intent: LinkIntent }[];
}

/**
 * Core's link channel, deciding `decision` for any URL (or refusing with
 * `refusal`), recording what it was asked.
 */
const coreDeciding = (
  decision: Partial<LinkDecision>,
  refusal?: string
): { channel: LinkChannel; asked: Asked } => {
  const asked: Asked = { checked: [], opened: [] };
  const answer = async (url: string): Promise<LinkDecision> => {
    if (refusal !== undefined) {
      throw Object.assign(new Error("Refused."), { code: refusal });
    }
    return await Promise.resolve({
      url,
      origin: "https://help.example.com",
      confirm: false,
      ...decision,
    });
  };
  return {
    asked,
    channel: {
      check: async (_resource, url) => {
        asked.checked.push(url);
        return await answer(url);
      },
      open: async (_resource, url, intent) => {
        asked.opened.push({ url, intent });
        return await answer(url);
      },
    },
  };
};

/** The page, as a test drives it: whether the person clicked, and confirms. */
const pageWith = ({
  clicked = false,
  stillActive = true,
  confirms = true,
}: {
  clicked?: boolean;
  stillActive?: boolean;
  confirms?: boolean;
}) => {
  const seen: { confirmed: string[]; opened: string[] } = {
    confirmed: [],
    opened: [],
  };
  const page: LinkPage = {
    take: () => clicked,
    active: () => stillActive,
    confirm: async ({ origin, url }) => {
      seen.confirmed.push(url === undefined ? origin : `${origin} ${url}`);
      return await Promise.resolve(confirms);
    },
    open: (url) => {
      seen.opened.push(url);
    },
  };
  return { page, seen };
};

/** What the frame hears of an open: opened, or refused with a code. */
type Answer =
  | { type: "opened" }
  | { type: "failed"; error: { code: string; message: string } };

/** How `opening`, a frame's open, ends, as the frame hears it. */
const outcomeOf = async (opening: Promise<void>): Promise<Answer> => {
  try {
    await opening;
    return { type: "opened" };
  } catch (error) {
    return {
      type: "failed",
      error: {
        code:
          typeof error === "object" && error !== null && "code" in error
            ? String(error.code)
            : "",
        message: error instanceof Error ? error.message : "",
      },
    };
  }
};

/** What the page answers the frame for one open `asked`. */
const answerTo = async (
  asked: { resource: unknown; url: unknown },
  channel: LinkChannel,
  page: LinkPage
): Promise<Answer> => {
  const opener = linkOpener(channel, page);
  try {
    return await outcomeOf(opener.open(asked.resource, asked.url));
  } finally {
    opener.close();
  }
};

const open = (url = "https://help.example.com/guide") => ({
  resource: "help",
  url,
});

describe("a frame's links, as the page opens them", () => {
  it("opens a link right after the person's click, as core answered it, asking nothing", async () => {
    const core = coreDeciding({ url: "https://xn--bcher-kva.example/k" });
    const { page, seen } = pageWith({ clicked: true });

    expect({
      answer: await answerTo(
        open("https://bücher.example/k"),
        core.channel,
        page
      ),
      asked: core.asked,
      seen,
    }).toStrictEqual({
      answer: { type: "opened" },
      asked: {
        checked: ["https://bücher.example/k"],
        opened: [{ url: "https://bücher.example/k", intent: "activation" }],
      },
      // Core's URL opens, never the frame's text.
      seen: { confirmed: [], opened: ["https://xn--bcher-kva.example/k"] },
    });
  });

  it("asks the person, naming the origin core checked, when they didn't click", async () => {
    const core = coreDeciding({});
    const { page, seen } = pageWith({ clicked: false });

    expect({
      answer: await answerTo(open(), core.channel, page),
      intents: core.asked.opened.map(({ intent }) => intent),
      seen,
    }).toStrictEqual({
      answer: { type: "opened" },
      intents: ["confirmation"],
      seen: {
        confirmed: ["https://help.example.com"],
        opened: ["https://help.example.com/guide"],
      },
    });
  });

  it("asks too when the click's activation lapsed while core answered, or core wants each link confirmed", async () => {
    const lapsed = pageWith({ clicked: true, stillActive: false });
    const confirming = pageWith({ clicked: true });

    await answerTo(open(), coreDeciding({}).channel, lapsed.page);
    await answerTo(
      open(),
      coreDeciding({ confirm: true }).channel,
      confirming.page
    );

    expect([lapsed.seen.confirmed, confirming.seen.confirmed]).toStrictEqual([
      // Lapsed throughout: asked again once core recorded the open, and
      // once more when even the dialog's Open gave none to open with.
      [
        "https://help.example.com",
        "https://help.example.com",
        "https://help.example.com",
      ],
      // Confirmed by core's wish: the whole URL is shown too.
      ["https://help.example.com https://help.example.com/guide"],
    ]);
  });

  it("asks when the activation lapsed while core recorded the open, rather than open a window the browser blocks", async () => {
    const core = coreDeciding({});
    let checks = 0;
    const { page, seen } = pageWith({ clicked: true });
    const lapsing: LinkPage = {
      ...page,
      // Still active when core checked, lapsed once it recorded the open,
      // active again from the dialog's Open.
      active: () => {
        checks += 1;
        return checks !== 2;
      },
    };

    expect({
      answer: await answerTo(open(), core.channel, lapsing),
      intents: core.asked.opened.map(({ intent }) => intent),
      seen,
    }).toStrictEqual({
      answer: { type: "opened" },
      intents: ["activation"],
      seen: {
        confirmed: ["https://help.example.com"],
        opened: ["https://help.example.com/guide"],
      },
    });
  });

  it("asks once more when the dialog's activation lapsed while core decided again, opening only with one", async () => {
    const core = coreDeciding({});
    const { page, seen } = pageWith({ clicked: true });
    // Active as core checked; lapsed once it recorded the open; lapsed
    // again while it decided after the dialog's Open (a slow answer); held
    // after the next Open.
    const activations = [true, false, false, true];
    const slow: LinkPage = {
      ...page,
      active: () => activations.shift() ?? false,
    };

    expect({
      answer: await answerTo(open(), core.channel, slow),
      checked: core.asked.checked.length,
      seen,
    }).toStrictEqual({
      answer: { type: "opened" },
      // Before the open, and after each confirmation.
      checked: 3,
      seen: {
        confirmed: ["https://help.example.com", "https://help.example.com"],
        opened: ["https://help.example.com/guide"],
      },
    });
  });

  it("refuses, opening nothing, when even the dialog's Open leaves no activation to open with", async () => {
    const core = coreDeciding({});
    const { page, seen } = pageWith({ clicked: false, stillActive: false });

    expect({
      answer: await answerTo(open(), core.channel, page),
      asked: seen.confirmed.length,
      opened: seen.opened,
    }).toStrictEqual({
      answer: {
        type: "failed",
        error: { code: "link.declined", message: "The link wasn't opened." },
      },
      asked: 3,
      opened: [],
    });
  });

  it("opens nothing the person turned down, and nothing is recorded as opened", async () => {
    const core = coreDeciding({});
    const { page, seen } = pageWith({ clicked: false, confirms: false });

    expect({
      answer: await answerTo(open(), core.channel, page),
      opened: core.asked.opened,
      seen: seen.opened,
    }).toStrictEqual({
      answer: {
        type: "failed",
        error: { code: "link.declined", message: "The link wasn't opened." },
      },
      opened: [],
      seen: [],
    });
  });

  it("passes core's refusal on, asking and opening nothing", async () => {
    const core = coreDeciding({}, "link.not_allowed");
    const { page, seen } = pageWith({ clicked: true });

    expect({
      answer: await answerTo(open(), core.channel, page),
      seen,
    }).toStrictEqual({
      answer: {
        type: "failed",
        error: {
          code: "link.not_allowed",
          message: "This App isn't allowed to open links to this site.",
        },
      },
      seen: { confirmed: [], opened: [] },
    });
  });

  it("refuses what isn't an open, and every open of a preview, which opens no links", async () => {
    const { page } = pageWith({ clicked: true });

    expect({
      resource: await answerTo(
        { resource: "../other", url: "https://help.example.com/guide" },
        coreDeciding({}).channel,
        page
      ),
      url: await answerTo(
        { resource: "help", url: { href: "https://help.example.com" } },
        coreDeciding({}).channel,
        page
      ),
      preview: await outcomeOf(refuseLinks()),
    }).toMatchObject({
      resource: { type: "failed", error: { code: "link.invalid" } },
      url: { type: "failed", error: { code: "link.invalid" } },
      preview: { type: "failed", error: { code: "link.unavailable" } },
    });
  });

  it("refuses an open still under way once the frame stops, so its caller never waits for ever", async () => {
    const held = Promise.withResolvers<never>();
    const asked = Promise.withResolvers<null>();
    const channel: LinkChannel = {
      check: async () => {
        asked.resolve(null);
        return await held.promise;
      },
      open: async () => await held.promise,
    };
    const opener = linkOpener(channel, pageWith({}).page);
    const answer = outcomeOf(opener.open("help", open().url));
    // The page's check is out when the frame stops.
    await asked.promise;
    opener.close();

    await expect(answer).resolves.toMatchObject({
      type: "failed",
      error: { code: "link.unavailable" },
    });
  });

  it("asks again, showing the whole URL, when core wants the link confirmed by the time it opens, after the person saw only the origin", async () => {
    let calls = 0;
    const channel: LinkChannel = {
      check: async (_resource, url) =>
        await Promise.resolve({
          url,
          origin: "https://help.example.com",
          confirm: false,
        }),
      open: async (_resource, url) => {
        calls += 1;
        return await Promise.resolve({
          url,
          origin: "https://help.example.com",
          confirm: true,
        });
      },
    };
    const { page, seen } = pageWith({ clicked: false });

    expect({
      answer: await answerTo(open(), channel, page),
      calls,
      seen: seen.confirmed,
    }).toStrictEqual({
      answer: { type: "opened" },
      calls: 1,
      seen: [
        "https://help.example.com",
        "https://help.example.com https://help.example.com/guide",
      ],
    });
  });

  it("opens nothing confirmed after core revoked the link while the dialog waited", async () => {
    let revoked = false;
    const decision = (url: string): LinkDecision => {
      if (revoked) {
        throw Object.assign(new Error("Refused."), {
          code: "link.not_allowed",
        });
      }
      return { url, origin: "https://help.example.com", confirm: false };
    };
    const channel: LinkChannel = {
      check: async (_resource, url) => await Promise.resolve(decision(url)),
      open: async (_resource, url) => await Promise.resolve(decision(url)),
    };
    let checks = 0;
    const { page, seen } = pageWith({ clicked: true });
    const revoking: LinkPage = {
      ...page,
      // The click's activation held when core checked, and lapsed once it
      // recorded the open: the page asks in its dialog.
      active: () => {
        checks += 1;
        return checks === 1;
      },
      // The permission is revoked while the person reads that dialog; then
      // they confirm.
      confirm: async (question) => {
        const confirmed = await page.confirm(question);
        revoked = true;
        return confirmed;
      },
    };

    expect({
      answer: await answerTo(open(), channel, revoking),
      seen,
    }).toStrictEqual({
      answer: {
        type: "failed",
        error: {
          code: "link.not_allowed",
          message: "This App isn't allowed to open links to this site.",
        },
      },
      seen: { confirmed: ["https://help.example.com"], opened: [] },
    });
  });

  it("opens nothing confirmed after the frame ended while the dialog waited", async () => {
    const core = coreDeciding({});
    const { page, seen } = pageWith({ clicked: true, stillActive: false });
    const asking = Promise.withResolvers<null>();
    const answer = Promise.withResolvers<boolean>();
    const opener = linkOpener(core.channel, {
      ...page,
      confirm: async () => {
        asking.resolve(null);
        return await answer.promise;
      },
    });
    const outcome = outcomeOf(opener.open("help", open().url));
    await asking.promise;
    opener.close();
    answer.resolve(true);

    expect({
      outcome: await outcome,
      checked: core.asked.checked.length,
      opened: seen.opened,
    }).toMatchObject({
      outcome: { type: "failed", error: { code: "link.unavailable" } },
      // Only the check before the dialog: core isn't asked to open again.
      checked: 1,
      opened: [],
    });
  });
});

/** A page frame's gesture as the page wires it, on a page to move. */
const gestured = (mounted = new Set<object>()) => {
  const frame = {};
  const page: { active: boolean; focused: unknown } = {
    active: true,
    focused: frame,
  };
  const pageWindow = new EventTarget();
  const { port1, port2 } = new MessageChannel();
  const acts = frameActs(port1, pageWindow);
  const gesture = frameGesture(frame, {
    acts: acts.gesture,
    active: () => page.active,
    focused: () => page.focused,
    mounted,
  });
  return {
    frame,
    page,
    gesture,
    /** A click on Grasp's own page, outside the frame. */
    pageClick: () => {
      pageWindow.dispatchEvent(new Event("pointerdown"));
    },
    /** A click in the frame, as its bootstrap reports it. */
    frameClick: async (): Promise<void> => {
      const { promise, resolve } = Promise.withResolvers<null>();
      port1.addEventListener(
        "message",
        () => {
          resolve(null);
        },
        { once: true }
      );
      port2.postMessage(null, []);
      await promise;
    },
    close: () => {
      gesture.close();
      acts.close();
    },
  };
};

describe("a person's click in a frame, as a link or a save takes it", () => {
  it("takes a click in the frame right after one on the page, and each of two clicks in a row", async () => {
    const { gesture, pageClick, frameClick, close } = gestured();
    try {
      pageClick();
      await frameClick();
      const afterPage = gesture.take();
      await frameClick();
      const second = gesture.take();
      expect([afterPage, second]).toStrictEqual([true, true]);
    } finally {
      close();
    }
  });

  it("spends one click on one take, never two", async () => {
    const { gesture, frameClick, close } = gestured();
    try {
      await frameClick();
      expect([gesture.take(), gesture.take()]).toStrictEqual([true, false]);
    } finally {
      close();
    }
  });

  it("takes no click once the page had one of its own after it, though the frame focuses itself", async () => {
    const { frame, page, gesture, pageClick, frameClick, close } = gestured();
    try {
      await frameClick();
      page.focused = null;
      pageClick();
      page.focused = frame;
      expect(gesture.take()).toBeFalsy();
    } finally {
      close();
    }
  });

  it("takes a click only with the frame focused and the page active, keeping it till then", async () => {
    const { frame, page, gesture, frameClick, close } = gestured();
    try {
      await frameClick();
      page.focused = {};
      const elsewhere = gesture.take();
      page.focused = frame;
      page.active = false;
      const lapsed = gesture.take();
      page.active = true;
      expect([elsewhere, lapsed, gesture.take()]).toStrictEqual([
        false,
        false,
        true,
      ]);
    } finally {
      close();
    }
  });

  it("takes no frame's click while another page frame is mounted, until it is gone", async () => {
    const mounted = new Set<object>();
    const { gesture, frameClick, close } = gestured(mounted);
    const other = gestured(mounted);
    try {
      await frameClick();
      const withTwo = gesture.take();
      other.close();
      expect([withTwo, gesture.take()]).toStrictEqual([false, true]);
    } finally {
      close();
      other.close();
    }
  });
});
