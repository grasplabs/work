import { fileLimits, madeFileNameOf } from "@grasp-os/shared/app-file-limits";
import { fileErrors } from "@grasp-os/shared/app-files";
import { withinTime } from "@grasp-os/shared/deadline";
import { toast } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { z } from "zod";

import { downloadFile } from "../download.ts";
import { inWords } from "../errors/error-words.ts";

// The page's side of a running App's saves (core's apps/pages/file-route.ts
// says why): the App's frame can't download anything (its sandbox has no
// `allow-downloads`), so the page saves for it, on the person's click in
// the frame (`take`, frame-acts.ts `gesture`), taken as the frame's
// ask arrives, before anything is awaited. Core then checks the person
// may read the file now and answers an address signed for 30 s
// (`address`: `PagesApi.saveFile`), which a hidden frame of the page's
// own follows: the browser saves core's attachment, under core's name.
// No byte of the file passes through the page.
//
// One hidden frame for each save, all gone with the App's frame
// (`close`): removing one before the answer's headers arrive would cancel
// the download, an attachment fires no `load` to remove it on, and a
// second save in the same frame would cancel a first whose answer hadn't
// begun. One for each of the person's clicks, as `take` allows no more.
//
// Core answers a save it refuses at its address (the session the frame's
// cookie names ended, an address past its time) with a document, which
// the hidden frame loads; an attachment loads nothing. So a hidden
// frame's `load` is a refusal: the page knows it, the frame can't (its
// socket may have been closed as the session ended, or never open). So
// the page has the frame renew its cookie (`renew`, the frame's renewal
// it handed once, page-bridge.ts) and follows the same address once more:
// it names the person, not a session, and is the same save of the same
// click. Only a renewal that succeeded within the address's time, while
// the frame is there, is followed by that one more try; refused again,
// or with no renewal in time, its frame goes and the person is told. So
// the person always hears within the address's time, and nothing is
// followed after it. The App's code can't cause a try: only a load of
// core's refusal does. The App heard its save handed on already: no
// browser says a download began.

const notSaved = msg`The file wasn't saved. Try again.`;
const fileMax = fileLimits.bytes / 1024 / 1024;
const tooLarge = msg`This file is too large to save. An App can save files of up to ${fileMax} MB.`;

/** What a running App's frame's saves take: the person's click, and core's address. */
export interface SaveSource {
  /** Takes the person's click in the frame, if they made one. */
  readonly take: () => boolean;
  /** Where file `file` of the files resource `resource` is saved from. */
  readonly address: (resource: string, file: string) => Promise<string>;
}

/** A frame's saves, until it stops (`close`). */
export interface FileSaves {
  /**
   * Saves file `file` of `resource` for the person's click in the frame:
   * resolves once the hidden frame follows core's address; refused, in
   * the person's words, without a click or with core's refusal. Refused
   * at the address, `renew` has the frame renew its cookie first, and
   * the address is followed once more.
   */
  readonly save: (
    resource: string,
    file: string,
    renew: () => Promise<void>
  ) => Promise<void>;
  /** Removes the hidden frames: nothing more is saved. */
  readonly close: () => void;
}

/**
 * A hidden frame of the page's own that may download, and nothing else,
 * at `at` before it is in the page (no first `about:blank` of its own);
 * `refused` once it loads a document, core's refusal.
 */
const savingFrame = (
  at: string,
  refused: (frame: HTMLIFrameElement) => void
): HTMLIFrameElement => {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-downloads");
  frame.referrerPolicy = "no-referrer";
  frame.hidden = true;
  frame.tabIndex = -1;
  frame.setAttribute("aria-hidden", "true");
  frame.src = at;
  frame.addEventListener(
    "load",
    () => {
      refused(frame);
    },
    { once: true }
  );
  document.body.append(frame);
  return frame;
};

/** The saves of one running App's frame (see the header). */
export const fileSaves = ({ take, address }: SaveSource): FileSaves => {
  const frames: HTMLIFrameElement[] = [];
  /** Aborted by `close`: ends a wait on a renewal at once. */
  const closing = new AbortController();
  const remove = (frame: HTMLIFrameElement): void => {
    const index = frames.indexOf(frame);
    if (index !== -1) {
      frames.splice(index, 1);
    }
    frame.remove();
  };
  const tell = (): void => {
    if (!closing.signal.aborted) {
      toast.error(i18n._(notSaved));
    }
  };
  /** Refused again, after the renewal: the person is told. */
  const told = (frame: HTMLIFrameElement): void => {
    remove(frame);
    tell();
  };
  /**
   * Refused at `at`, which core answered at `answered` (`performance.now`,
   * which no clock change moves): the frame renews its cookie within the
   * address's time left, and `at` is followed once more; with no time
   * left, or no renewal in it, the person is told.
   */
  const renewing =
    (at: string, answered: number, renew: () => Promise<void>) =>
    (frame: HTMLIFrameElement): void => {
      remove(frame);
      const left = fileLimits.saveAddressMs - (performance.now() - answered);
      if (closing.signal.aborted) {
        return;
      }
      if (left <= 0) {
        tell();
        return;
      }
      void (async () => {
        try {
          await withinTime(renew, left, closing.signal);
        } catch {
          tell();
          return;
        }
        if (!closing.signal.aborted) {
          frames.push(savingFrame(at, told));
        }
      })();
    };
  return {
    save: async (resource, file, renew) => {
      if (!take()) {
        throw inWords(fileErrors.create("file.gesture_required"));
      }
      const at = await address(resource, file);
      if (closing.signal.aborted) {
        return;
      }
      frames.push(savingFrame(at, renewing(at, performance.now(), renew)));
    },
    close: () => {
      closing.abort();
      for (const frame of frames.splice(0)) {
        frame.remove();
      }
    },
  };
};

/**
 * A file the App's page made itself, as the frame's bootstrap hands it on
 * the bridge's own port for a click on the page's download link (core's
 * frame/bootstrap.ts `save`): the page's code posts only text there.
 */
const madeFile = z.object({ save: z.instanceof(Blob), name: z.string() });

/**
 * Saves each file the App's page made itself that the frame's bootstrap
 * hands on `port`, for the person's click in the frame (`take`): one
 * file a click, as a save of the App's files, and no larger than one of
 * them: the person is told of one that is. Its bytes are the page's, never checked: saved as
 * plain bytes (`application/octet-stream`), so no address of Grasp's own
 * ever serves them as a page or an image, under the page's name made safe
 * (`madeFileNameOf`). Answers how it stops.
 */
export const madeFileSaves = (
  port: EventTarget,
  take: () => boolean
): (() => void) => {
  const handed = (event: Event): void => {
    const made = madeFile.safeParse(
      event instanceof MessageEvent ? event.data : undefined
    );
    if (!made.success) {
      return;
    }
    // The bootstrap's, whatever it holds: never the bridge's to read.
    event.stopImmediatePropagation();
    const { save: file, name } = made.data;
    if (!take()) {
      return;
    }
    if (file.size > fileLimits.bytes) {
      toast.error(i18n._(tooLarge));
      return;
    }
    downloadFile(
      madeFileNameOf(name),
      file.slice(0, file.size, "application/octet-stream")
    );
  };
  port.addEventListener("message", handed);
  return () => {
    port.removeEventListener("message", handed);
  };
};
