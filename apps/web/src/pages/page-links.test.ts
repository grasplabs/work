import type { LinkDecision } from "@grasp-os/shared/app-links";
import { describe, expect, it } from "vite-plus/test";

import { linkOpener, refuseLinks } from "./page-links.ts";
import type { LinkChannel, LinkPage } from "./page-links.ts";

// The page's side of a frame's links: a link opens only as core answered
// it, once the person confirmed it in the page's dialog, which shows its
// origin and the whole URL; and the frame hears only whether it opened. Core's
// own decisions are app-links.test.ts's in core.

/** What the fake core decided, and how it was asked. */
interface Asked {
  checked: string[];
  opened: string[];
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
      open: async (_resource, url) => {
        asked.opened.push(url);
        return await answer(url);
      },
    },
  };
};

/**
 * The page, as a test drives it: whether the person confirms, and their act
 * still counts.
 */
const pageWith = ({
  stillActive = true,
  confirms = true,
}: {
  stillActive?: boolean;
  confirms?: boolean;
} = {}) => {
  const seen: { confirmed: string[]; opened: string[] } = {
    confirmed: [],
    opened: [],
  };
  const page: LinkPage = {
    active: () => stillActive,
    confirm: async ({ origin, url }) => {
      seen.confirmed.push(`${origin} ${url}`);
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

/** What the dialog shows of the link `open` asks for. */
const guide = "https://help.example.com https://help.example.com/guide";

describe("a frame's links, as the page opens them", () => {
  it("opens a link once the person confirmed it, as core answered it, shown its origin and the whole URL", async () => {
    const core = coreDeciding({
      url: "https://xn--bcher-kva.example/k?q=1",
      origin: "https://xn--bcher-kva.example",
    });
    const { page, seen } = pageWith();

    expect({
      answer: await answerTo(
        open("https://bücher.example/k?q=1"),
        core.channel,
        page
      ),
      asked: core.asked,
      seen,
    }).toStrictEqual({
      answer: { type: "opened" },
      asked: {
        checked: ["https://bücher.example/k?q=1"],
        opened: ["https://bücher.example/k?q=1"],
      },
      // Core's URL is shown and opens, never the frame's text.
      seen: {
        confirmed: [
          "https://xn--bcher-kva.example https://xn--bcher-kva.example/k?q=1",
        ],
        opened: ["https://xn--bcher-kva.example/k?q=1"],
      },
    });
  });

  it("asks once more when the activation of the dialog's Open lapsed while core recorded the open, opening only with one", async () => {
    const core = coreDeciding({});
    const { page, seen } = pageWith();
    // Lapsed once core recorded the open; held after the next Open.
    const activations = [false, true];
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
      // Before the open, and after the second confirmation.
      checked: 2,
      seen: {
        confirmed: [guide, guide],
        opened: ["https://help.example.com/guide"],
      },
    });
  });

  it("refuses, opening nothing, when even the dialog's Open leaves no activation to open with", async () => {
    const core = coreDeciding({});
    const { page, seen } = pageWith({ stillActive: false });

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
    const { page, seen } = pageWith({ confirms: false });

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
    const { page, seen } = pageWith();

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
    const { page } = pageWith();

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
    const opener = linkOpener(channel, pageWith().page);
    const answer = outcomeOf(opener.open("help", open().url));
    // The page's check is out when the frame stops.
    await asked.promise;
    opener.close();

    await expect(answer).resolves.toMatchObject({
      type: "failed",
      error: { code: "link.unavailable" },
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
      return { url, origin: "https://help.example.com" };
    };
    const channel: LinkChannel = {
      check: async (_resource, url) => await Promise.resolve(decision(url)),
      open: async (_resource, url) => await Promise.resolve(decision(url)),
    };
    const { page, seen } = pageWith();
    const revoking: LinkPage = {
      ...page,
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
      seen: { confirmed: [guide], opened: [] },
    });
  });

  it("opens nothing confirmed after the frame ended while the dialog waited", async () => {
    const core = coreDeciding({});
    const { page, seen } = pageWith({ stillActive: false });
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
