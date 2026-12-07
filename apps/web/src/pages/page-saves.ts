import { fileErrors } from "@grasp-os/shared/app-files";

import { inWords } from "../error-words.ts";

// The page's side of a running App's saves (core's app-file-route.ts says
// why): the App's frame can't download anything (its sandbox has no
// `allow-downloads`), so the page saves for it, on the person's click in
// the frame (`take`, page-links.ts `frameGesture`), taken as the frame's
// ask arrives, before anything is awaited. Core then checks the person
// may read the file now and answers an address signed for 30 s
// (`address`: `PagesApi.saveFile`), which a hidden frame of the page's
// own follows: the browser saves core's attachment, under core's name.
// No byte of the file passes through the page.
//
// One hidden frame for each App frame, gone with it (`close`): removing
// it before the answer's headers arrive would cancel the download, and an
// attachment fires no `load` to remove it on. A second save navigates
// the same hidden frame: one whose answer hadn't begun by then is not
// saved. The gesture's rule lets a second save start only 5 s after the
// first (`frameGesture`).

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
   * the person's words, without a click or with core's refusal.
   */
  readonly save: (resource: string, file: string) => Promise<void>;
  /** Removes the hidden frame: nothing more is saved. */
  readonly close: () => void;
}

/** A hidden frame of the page's own that may download, and nothing else. */
const savingFrame = (): HTMLIFrameElement => {
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-downloads");
  frame.referrerPolicy = "no-referrer";
  frame.hidden = true;
  frame.tabIndex = -1;
  frame.setAttribute("aria-hidden", "true");
  document.body.append(frame);
  return frame;
};

/** The saves of one running App's frame (see the header). */
export const fileSaves = ({ take, address }: SaveSource): FileSaves => {
  let frame: HTMLIFrameElement | undefined;
  let closed = false;
  return {
    save: async (resource, file) => {
      if (!take()) {
        throw inWords(fileErrors.create("file.gesture_required"));
      }
      const at = await address(resource, file);
      if (closed) {
        return;
      }
      frame ??= savingFrame();
      frame.src = at;
    },
    close: () => {
      closed = true;
      frame?.remove();
      frame = undefined;
    },
  };
};
