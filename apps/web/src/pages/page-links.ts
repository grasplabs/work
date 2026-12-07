import type { LinkIntent } from "@grasp-os/shared/app-link-limits";
import { frameLinkSchema, linkErrors } from "@grasp-os/shared/app-links";
import type { LinkDecision } from "@grasp-os/shared/app-links";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { codeText } from "../error-words.ts";

// The page's side of a frame's links (spec 10.7.7): what the page does
// with a link the frame asks it to open (`PageBridge.openLink`), through
// core (`LinkChannel`: `PagesApi.checkLink` and `openLink`, over the tab's
// own connection, for the person it was opened for).
// Core decides whether the URL may open; the page decides whether the
// person asked for it (decision 2 on GRA-259), and opens only the URL core
// answered. The frame hears only whether it was opened.
//
// - Asked for: the person's click in this frame (`frameGesture`:
//   activation reaching the page from the focused frame, never the page's
//   own, one per click), taken as the frame's ask arrives. Without one, or
//   for an App whose data an admin didn't classify `ordinary` (core's
//   `confirm`), the page asks in its own dialog, naming the origin core
//   checked, in ASCII, and then the whole URL; the frame puts nothing of
//   its own in it. An activation that lapsed while core answered asks
//   too, rather than open a window the browser would block.
// - Opened: by the page, in a browsing context of its own, with no opener
//   and no referrer; the frame never gets a handle on it.
// - Everything the frame sends is untrusted: each ask is read against
//   `frameLinkSchema` first, and refused as `link.invalid` if it doesn't
//   fit.

/**
 * What the page asks core of a link, for the build its frame runs
 * (`PagesApi.checkLink`, `openLink`). Nothing is sent again on a lost
 * answer: an open is recorded, and the person can ask again.
 */
export interface LinkChannel {
  /** Whether `url` may open through `resource`, before the person is asked. */
  check: (
    resource: string,
    url: string,
    signal?: AbortSignal
  ) => Promise<LinkDecision>;
  /** Records `url` opened through `resource`, as the person asked for it. */
  open: (
    resource: string,
    url: string,
    intent: LinkIntent,
    signal?: AbortSignal
  ) => Promise<LinkDecision>;
}

/** What the page needs to ask the person and open a link. */
export interface LinkPage {
  /** Takes the person's click in the frame, if they made one. */
  readonly take: () => boolean;
  /** Whether the page still has the person's activation, to open with. */
  readonly active: () => boolean;
  /**
   * Asks the person whether to open a link to `link.origin`, in the page's
   * own dialog, showing the whole URL too when it is given; rejects while
   * another question waits (`link.asking_paused`).
   */
  readonly confirm: (link: {
    readonly origin: string;
    readonly url?: string;
  }) => Promise<boolean>;
  /** Opens `url` in a context of its own, with no opener or referrer. */
  readonly open: (url: string) => void;
}

// The page's own refusals, in the person's language; core's in the page's
// words for their code (error-words.ts).
const failedRequest = msg`This didn't reach Grasp. Try again.`;
const notALink = msg`This link can't be opened.`;
const noLinksHere = msg`Links can't be opened here.`;
const notOpened = msg`The link wasn't opened.`;

/** A refusal of the page's own: its code, and its words in the person's language. */
const pageRefusal = (
  code: "link.invalid" | "link.unavailable" | "link.declined",
  message: MessageDescriptor
): Error => {
  const refusal = linkErrors.create(code);
  refusal.message = i18n._(message);
  return refusal;
};

/**
 * What the person is asked about a link core decided: its origin, and when
 * core says so (`confirm`: the App's data isn't `ordinary`), the whole
 * URL, so they see what it would carry out.
 */
const asked = ({
  origin,
  url,
  confirm,
}: LinkDecision): { origin: string; url?: string } =>
  confirm ? { origin, url } : { origin };

/**
 * How a refusal reaches the frame: its code, and its message in the
 * person's language, nothing else.
 */
const refusalOut = (error: unknown): Error => {
  if (
    error instanceof Error &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return Object.assign(new Error(codeText(error.code, error.message)), {
      code: error.code,
    });
  }
  return Object.assign(new Error(i18n._(failedRequest)), {
    code: "internal.unexpected",
  });
};

/**
 * Opens `url` as a link the person followed out of the page: a new
 * browsing context, with no opener and no referrer.
 */
export const openOutside = (url: string): void => {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  anchor.referrerPolicy = "no-referrer";
  anchor.click();
};

/** Refuses a frame's link: a frame that opens none here (a draft's preview). */
export const refuseLinks = async (): Promise<never> => {
  await Promise.resolve();
  throw refusalOut(pageRefusal("link.unavailable", noLinksHere));
};

/** A frame's way to open links, until it stops (`close`). */
export interface LinkOpener {
  /**
   * Opens a link the frame asked for, `url` through its links resource
   * `resource`: resolves once opened; refuses with a code otherwise.
   */
  readonly open: (resource: unknown, url: unknown) => Promise<void>;
  /** Stops every open under way: each is refused, and opens nothing. */
  readonly close: () => void;
}

/**
 * Opens the links a frame asks for with what `channel` decides and `page`
 * asks and opens (see the header).
 */
export const linkOpener = (
  channel: LinkChannel,
  page: LinkPage
): LinkOpener => {
  /** Each open under way's stop. */
  const stops = new Set<AbortController>();
  const opened = async (
    use: LinkChannel,
    resource: string,
    url: string,
    clicked: boolean,
    signal: AbortSignal
  ): Promise<void> => {
    const checked = await use.check(resource, url, signal);
    const intent: LinkIntent =
      clicked && !checked.confirm && page.active()
        ? "activation"
        : "confirmation";
    /** Whether the person was shown the whole URL already. */
    let shownWhole = false;
    if (intent === "confirmation") {
      const question = asked(checked);
      shownWhole = question.url !== undefined;
      if (!(await page.confirm(question))) {
        throw pageRefusal("link.declined", notOpened);
      }
      signal.throwIfAborted();
    }
    // Core decides again, and records it: what it answers is what opens.
    let decided = await use.open(resource, url, intent, signal);
    signal.throwIfAborted();
    // The activation it opens with (the click in the frame, or on the
    // dialog's Open) may have lapsed while core answered: ask (again),
    // rather than open a window the browser would block unseen. Core
    // recorded what it accepted; the person decides whether it opens. A
    // link core now wants confirmed (`confirm`), after the person saw only
    // the origin, asks again too, showing the whole URL.
    /**
     * Asks the person about `decision`, then core again at the moment they
     * confirm: they may have read the dialog for a long while, so a link
     * whose permission (or App's release) was revoked meanwhile opens
     * nothing, and what core answers now is what opens. A frame that ended
     * meanwhile aborted `signal`, so its confirmation counts for nothing.
     */
    const confirmedNow = async (
      decision: LinkDecision
    ): Promise<LinkDecision> => {
      const question = asked(decision);
      shownWhole ||= question.url !== undefined;
      if (!(await page.confirm(question))) {
        throw pageRefusal("link.declined", notOpened);
      }
      signal.throwIfAborted();
      const now = await use.check(resource, url, signal);
      signal.throwIfAborted();
      return now;
    };
    /** Whether opening now needs the person's say first. */
    const mustAsk = (): boolean =>
      !page.active() || (decided.confirm && !shownWhole);
    if (mustAsk()) {
      decided = await confirmedNow(decided);
      // Once more if the dialog's own activation lapsed while core decided
      // again (a slow answer), or to show the whole URL core now wants
      // confirmed.
      if (mustAsk()) {
        decided = await confirmedNow(decided);
        // Still without an activation to open with, or with more to show:
        // refused, never answered as opened when the browser would block
        // the tab unseen.
        if (mustAsk()) {
          throw pageRefusal("link.declined", notOpened);
        }
      }
    }
    page.open(decided.url);
  };
  return {
    open: async (resource, url) => {
      // Taken as the ask arrives, before anything is awaited: the
      // person's click is the one that sent it.
      const clicked = page.take();
      const parsed = frameLinkSchema.safeParse({ resource, url });
      if (!parsed.success) {
        throw refusalOut(pageRefusal("link.invalid", notALink));
      }
      const stop = new AbortController();
      stops.add(stop);
      // Refused as soon as the frame stops, whatever it waits for: its
      // caller never waits for ever.
      const stopped = Promise.withResolvers<never>();
      stop.signal.addEventListener("abort", () => {
        stopped.reject(stop.signal.reason);
      });
      const opening = opened(
        channel,
        parsed.data.resource,
        parsed.data.url,
        clicked,
        stop.signal
      );
      void (async () => {
        try {
          await opening;
        } catch {
          // Answered below; once stopped, nobody's.
        }
      })();
      try {
        await Promise.race([opening, stopped.promise]);
      } catch (error) {
        throw refusalOut(
          stop.signal.aborted
            ? pageRefusal("link.unavailable", noLinksHere)
            : error
        );
      } finally {
        stops.delete(stop);
      }
      // Stopped while it opened: what the frame hears is that it can't.
      if (stop.signal.aborted) {
        throw refusalOut(pageRefusal("link.unavailable", noLinksHere));
      }
    },
    close: () => {
      for (const stop of stops) {
        stop.abort();
      }
      stops.clear();
    },
  };
};

/**
 * How long one input's activation lasts at most: 5 s in Chromium and
 * Firefox (HTML leaves it to the browser). The page can't tell which input
 * the activation it has came from, and every click in a frame renews it,
 * so what is the page's own, or spent on a download, lasts this long from
 * that input or download. Never "until the activation ends": a person
 * clicking on in the frame within that time keeps it from ever ending,
 * and would never be let download. A browser set to keep activation longer
 * widens this window, by as much: the accepted residual.
 */
const activationLifetimeMs = 5000;

/**
 * The events by which the page itself gains activation (a click or a key
 * on the page, outside every frame): a click or a key inside a frame
 * reaches the frame's own document, never the page's. `click` and
 * `auxclick` too: assistive technology clicks with no pointer event
 * before it.
 */
const pageActivationEvents = [
  "keydown",
  "mousedown",
  "pointerdown",
  "pointerup",
  "touchend",
  "click",
  "auxclick",
] as const;

/** What a frame's gesture is read from, as the browser shows it. */
export interface GesturePage {
  /** Where the page's own input arrives: its window. */
  readonly events: EventTarget;
  /** Whether the page has transient activation now. */
  readonly active: () => boolean;
  /** What the page has focused now. */
  readonly focused: () => unknown;
  /** A monotonic clock, in milliseconds. */
  readonly now: () => number;
  /**
   * The gestures of every page frame the page has mounted: the page's
   * own (`mountedFrames`) unless a test gives another.
   */
  readonly mounted?: Set<object>;
}

/**
 * Every page frame's gesture the page has mounted now. With more than
 * one, the page can't tell which frame a click reached for sure (a frame
 * can take the focus while another is clicked), so no frame's activation
 * counts: a download is refused, and a link asks in the page's dialog.
 */
const mountedFrames = new Set<object>();

/**
 * Takes the person's gesture for a download or a link in `frame`, if they
 * made one: it is the only page frame mounted, the page has activation,
 * `frame` is focused, that activation isn't the page's own, and no
 * download or link spent it. A frame can focus itself, so focus
 * alone would let it borrow a click elsewhere on the page; activation the
 * page gained from its own input counts for no frame for as long as it can
 * last (`activationLifetimeMs`), and so does one a download already took:
 * one click, one download. Checking and spending read one clock, the
 * page's, so a test drives both. Returns `take`, which checks and spends
 * at once, and a function that stops listening.
 */
export const frameGesture = (
  frame: unknown,
  page: GesturePage
): { readonly take: () => boolean; readonly close: () => void } => {
  /** When the page last gained activation of its own. */
  let ownAt = Number.NEGATIVE_INFINITY;
  /** When a download last took the person's activation. */
  let spentAt = Number.NEGATIVE_INFINITY;
  const own = (): void => {
    ownAt = page.now();
  };
  for (const type of pageActivationEvents) {
    page.events.addEventListener(type, own, { capture: true });
  }
  // An activation the page has already, as the frame opens (a click that
  // opened it), is the page's: it counts for the frame no more than one
  // that comes after.
  if (page.active()) {
    own();
  }
  const mounted = page.mounted ?? mountedFrames;
  const self = {};
  mounted.add(self);
  return {
    take: () => {
      const now = page.now();
      const clicked =
        mounted.size === 1 &&
        now - ownAt >= activationLifetimeMs &&
        now - spentAt >= activationLifetimeMs &&
        page.active() &&
        page.focused() === frame;
      if (clicked) {
        spentAt = now;
      }
      return clicked;
    },
    close: () => {
      mounted.delete(self);
      for (const type of pageActivationEvents) {
        page.events.removeEventListener(type, own, { capture: true });
      }
    },
  };
};
