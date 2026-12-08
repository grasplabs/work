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
// One hidden frame for each save, all gone with the App's frame
// (`close`): removing one before the answer's headers arrive would cancel
// the download, an attachment fires no `load` to remove it on, and a
// second save in the same frame would cancel a first whose answer hadn't
// begun. One for each of the person's clicks, as `take` allows no more.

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
  /** Removes the hidden frames: nothing more is saved. */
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
  const frames: HTMLIFrameElement[] = [];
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
      const frame = savingFrame();
      frames.push(frame);
      frame.src = at;
    },
    close: () => {
      closed = true;
      for (const frame of frames.splice(0)) {
        frame.remove();
      }
    },
  };
};
