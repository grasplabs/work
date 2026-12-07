import type { LinkIntent } from "@grasp-os/shared/app-link-limits";
import type { LinkDecision } from "@grasp-os/shared/app-links";
import { describe, expect, it } from "vite-plus/test";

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

describe("a person's click in a frame, as a link takes it", () => {
  it("counts a click elsewhere on the page for no frame, though the frame focuses itself, for as long as it can last", () => {
    const events = new EventTarget();
    const frame = {};
    const page: { active: boolean; focused: unknown; now: number } = {
      active: false,
      focused: null,
      now: 0,
    };
    const gesture = frameGesture(frame, {
      events,
      active: () => page.active,
      focused: () => page.focused,
      now: () => page.now,
    });
    try {
      // A click inside the frame: the page has activation, the frame focus.
      page.active = true;
      page.focused = frame;
      const inFrame = gesture.take();
      // A click on the page itself, then the frame takes focus.
      page.focused = null;
      events.dispatchEvent(new Event("pointerdown"));
      page.focused = frame;
      page.now += 4000;
      const borrowed = gesture.take();
      // That click's activation is over; a click in the frame counts again.
      page.now += 1000;
      expect([inFrame, borrowed, gesture.take()]).toStrictEqual([
        true,
        false,
        true,
      ]);
    } finally {
      gesture.close();
    }
  });

  it.each(["click", "auxclick"])(
    "counts a %s on the page with no pointer event before it, as assistive technology makes one, for no frame",
    (type) => {
      const events = new EventTarget();
      const frame = {};
      const page = { now: 0 };
      const gesture = frameGesture(frame, {
        events,
        active: () => true,
        focused: () => frame,
        now: () => page.now,
      });
      try {
        page.now = 10_000;
        events.dispatchEvent(new Event(type));
        page.now += 4000;
        expect(gesture.take()).toBeFalsy();
      } finally {
        gesture.close();
      }
    }
  );

  it("counts activation for a link only while the frame has the focus", () => {
    const frame = {};
    const page: { active: boolean; focused: unknown } = {
      active: false,
      focused: {},
    };
    const gesture = frameGesture(frame, {
      events: new EventTarget(),
      active: () => page.active,
      focused: () => page.focused,
      now: () => 0,
    });
    try {
      // Activation from no input of the page's own: only focus decides.
      page.active = true;
      const elsewhere = gesture.take();
      page.focused = frame;
      expect([elsewhere, gesture.take()]).toStrictEqual([false, true]);
    } finally {
      gesture.close();
    }
  });

  it("counts the click that opened a frame for none of its links, however soon the person clicks on in the frame", () => {
    const frame = {};
    const page = { now: 0 };
    // The page has activation as the frame opens, which then takes focus,
    // and the person's clicks in the frame keep the page's going.
    const gesture = frameGesture(frame, {
      events: new EventTarget(),
      active: () => true,
      focused: () => frame,
      now: () => page.now,
    });
    try {
      const opening = gesture.take();
      page.now += 2000;
      const soon = gesture.take();
      page.now += 3000;
      expect([opening, soon, gesture.take()]).toStrictEqual([
        false,
        false,
        true,
      ]);
    } finally {
      gesture.close();
    }
  });

  it("counts no frame's click while another page frame is mounted, until it is gone", () => {
    const mounted = new Set<object>();
    const frame = {};
    const page = {
      events: new EventTarget(),
      focused: () => frame,
      now: () => 10_000,
      mounted,
    };
    let active = false;
    // Mounted before the page had activation: no opening click to wait out.
    const gesture = frameGesture(frame, { ...page, active: () => active });
    const other = frameGesture({}, { ...page, active: () => active });
    try {
      active = true;
      const withTwo = gesture.take();
      other.close();
      expect([withTwo, gesture.take()]).toStrictEqual([false, true]);
    } finally {
      gesture.close();
      other.close();
    }
  });

  it("spends one click on one link, never two", () => {
    const frame = {};
    let now = 0;
    const gesture = frameGesture(frame, {
      events: new EventTarget(),
      active: () => true,
      focused: () => frame,
      now: () => now,
      mounted: new Set(),
    });
    try {
      // Past the click that opened the frame.
      now += 5000;
      // Two links asked for on the one click.
      const first = gesture.take();
      const second = gesture.take();
      expect([first, second]).toStrictEqual([true, false]);
    } finally {
      gesture.close();
    }
  });
});
