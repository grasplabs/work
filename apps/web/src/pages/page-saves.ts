import { fileErrors } from "@grasp-os/shared/app-files";
import { toast } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import { inWords } from "../error-words.ts";

// The page's side of a running App's saves (core's app-file-route.ts says
// why): the App's frame can't download anything (its sandbox has no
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
// the page has the frame renew its cookie (`Renewal`) and follows the
// same address once more: it names the person, not a session, and is the
// same save of the same click. Refused again, its frame goes and the
// person is told. One more try, never a loop; the App's code can't make
// one, as only a load of core's refusal does. The App heard its save
// handed on already: no browser says a download began.

const notSaved = msg`The file wasn't saved. Try again.`;

/**
 * What the frame does once core refused its save at its address: renews
 * its cookie (`renew`), and lets go of the page's hold on it (`release`).
 */
export interface Renewal {
  readonly renew: () => Promise<void>;
  readonly release: () => void;
}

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
   * at the address, the frame's `renewal` renews its cookie first, and
   * the address is followed once more.
   */
  readonly save: (
    resource: string,
    file: string,
    renewal: Renewal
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
  /** The frame's renewals the page holds: each until its save is done with. */
  const renewals = new Set<Renewal>();
  let closed = false;
  const remove = (frame: HTMLIFrameElement): void => {
    const index = frames.indexOf(frame);
    if (index !== -1) {
      frames.splice(index, 1);
    }
    frame.remove();
  };
  const release = (renewal: Renewal): void => {
    if (renewals.delete(renewal)) {
      renewal.release();
    }
  };
  /** Refused again, after the renewal: the person is told. */
  const told = (frame: HTMLIFrameElement): void => {
    remove(frame);
    if (!closed) {
      toast.error(i18n._(notSaved));
    }
  };
  /** Refused at `at`: the frame renews its cookie, and `at` is followed once more. */
  const renewing =
    (at: string, renewal: Renewal) =>
    (frame: HTMLIFrameElement): void => {
      remove(frame);
      void (async () => {
        try {
          await renewal.renew();
        } catch {
          // Not renewed: the address is refused again, and the person told.
        } finally {
          release(renewal);
        }
        if (!closed) {
          frames.push(savingFrame(at, told));
        }
      })();
    };
  return {
    save: async (resource, file, renewal) => {
      renewals.add(renewal);
      try {
        if (!take()) {
          throw inWords(fileErrors.create("file.gesture_required"));
        }
        const at = await address(resource, file);
        // Closed meanwhile: `close` let go of the renewal too.
        if (!closed) {
          frames.push(savingFrame(at, renewing(at, renewal)));
        }
      } catch (error) {
        release(renewal);
        throw error;
      }
    },
    close: () => {
      closed = true;
      for (const frame of frames.splice(0)) {
        frame.remove();
      }
      for (const renewal of renewals) {
        release(renewal);
      }
    },
  };
};
