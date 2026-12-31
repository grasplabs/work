import { frameLinkSchema, linkErrors } from "@grasp-os/shared/app-links";
import type { LinkDecision } from "@grasp-os/shared/app-links";
import { errorCodeOf } from "@grasp-os/shared/errors";
import { i18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { codeText } from "../errors/error-words.ts";

// The page's side of a frame's links (spec 10.7.7): what the page does
// with a link the frame asks it to open (`PageBridge.openLink`), through
// core (`LinkChannel`: `PagesApi.checkLink` and `openConfirmedLink`, over the
// tab's own connection, for the person it was opened for). Core decides whether
// the URL may open; the person confirms each, since no admin reviews a page's
// code and a URL can carry out what it read; and the page opens only the URL
// core answered. The frame hears only whether it was opened.
//
// - Confirmed: the page asks in its own dialog, naming the origin core
//   checked, in ASCII, and then the whole URL; the frame puts nothing of
//   its own in it. When the activation of the dialog's Open lapsed while
//   core answered, it asks again, rather than open a window the browser
//   would block.
// - Opened: by the page, in a browsing context of its own, with no opener
//   and no referrer; the frame never gets a handle on it.
// - Everything the frame sends is untrusted: each ask is read against
//   `frameLinkSchema` first, and refused as `link.invalid` if it doesn't
//   fit.

/**
 * What the page asks core of a link, for the build its frame runs
 * (`PagesApi.checkLink`, `openConfirmedLink`). Nothing is sent again on a lost
 * answer: an open is recorded, and the person can ask again.
 */
export interface LinkChannel {
  /** Whether `url` may open through `resource`, before the person is asked. */
  check: (
    resource: string,
    url: string,
    signal?: AbortSignal
  ) => Promise<LinkDecision>;
  /** Records `url` opened through `resource`, once the person confirmed it. */
  open: (
    resource: string,
    url: string,
    signal?: AbortSignal
  ) => Promise<LinkDecision>;
}

/** What the page needs to ask the person and open a link. */
export interface LinkPage {
  /** Whether the page still has the person's activation, to open with. */
  readonly active: () => boolean;
  /**
   * Asks the person whether to open `link`, in the page's own dialog,
   * showing its origin and the whole URL; rejects while another question
   * waits (`link.asking_paused`).
   */
  readonly confirm: (link: LinkDecision) => Promise<boolean>;
  /** Opens `url` in a context of its own, with no opener or referrer. */
  readonly open: (url: string) => void;
}

// The page's own refusals, in the person's language; core's in the page's
// words for their code (errors/error-words.ts).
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
 * How a refusal reaches the frame: its code, and its message in the
 * person's language, nothing else.
 */
const refusalOut = (error: unknown): Error => {
  const code = errorCodeOf(error);
  if (error instanceof Error && code !== undefined) {
    return Object.assign(new Error(codeText(code, error.message)), { code });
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
    signal: AbortSignal
  ): Promise<void> => {
    /**
     * Asks the person about `link`; a frame that ended meanwhile aborted
     * `signal`.
     */
    const confirmed = async (link: LinkDecision): Promise<void> => {
      if (!(await page.confirm(link))) {
        throw pageRefusal("link.declined", notOpened);
      }
      signal.throwIfAborted();
    };
    await confirmed(await use.check(resource, url, signal));
    // Core decides again, and records it: what it answers is what opens.
    let decided = await use.open(resource, url, signal);
    signal.throwIfAborted();
    // The activation of the dialog's Open may have lapsed while core
    // answered: asked again, twice at most, then core once more, as they
    // may have read the dialog for a long while and the link's permission
    // (or App's release) been revoked meanwhile. Still without one, it is
    // refused, never answered as opened when the browser would block the
    // tab unseen.
    for (let asked = 1; !page.active(); asked += 1) {
      if (asked > 2) {
        throw pageRefusal("link.declined", notOpened);
      }
      // oxlint-disable-next-line no-await-in-loop -- one question after the other
      await confirmed(decided);
      // oxlint-disable-next-line no-await-in-loop -- see above
      decided = await use.check(resource, url, signal);
      signal.throwIfAborted();
    }
    page.open(decided.url);
  };
  return {
    open: async (resource, url) => {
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
