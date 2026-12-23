import { toast } from "@grasp-os/ui/components/toast";
import { useLingui } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { tellEach } from "./listeners.ts";

// Copying to the clipboard, the one way the app does it: browsers refuse
// without focus or permission, so nothing says it copied unless it did.

const listeners = new Set<() => void>();

/** Hears of everything Grasp puts on the clipboard in this tab, until what it returns is called. */
export const onCopied = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** How long a copy control says "Copied". */
const copiedMs = 1500;

/** Copies text, and says whether it worked. */
export const copyText = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    tellEach(listeners);
    return true;
  } catch {
    return false;
  }
};

/**
 * Copies text still being put together (a whole chat, read first), and
 * says whether it worked. The clipboard is handed the text's promise at
 * once, within the press that asked for it (`ClipboardItem`), as a browser
 * needs to let it write once the text is ready. `ClipboardItem` is in
 * Chrome and Edge since 98 for a promise's value, Safari since 13.1 and
 * Firefox only since 127 (MDN's browser compatibility data, November
 * 2026), short of the browsers the build targets (Vite's "baseline widely
 * available", Firefox 104 on): where it is missing, the text is waited
 * for and written then, which a browser allows while the press is recent
 * enough, and is said to have failed otherwise.
 */
export const copyTextLater = async (
  text: Promise<string>
): Promise<boolean> => {
  const blob = (async () => new Blob([await text], { type: "text/plain" }))();
  try {
    if (typeof ClipboardItem === "undefined") {
      return await copyText(await text);
    }
    // Both: copied is said only of a text that was there to copy.
    await Promise.all([
      navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })]),
      blob,
    ]);
    tellEach(listeners);
    return true;
  } catch {
    // A text that failed as well is answered here, never left unhandled,
    // whether or not the clipboard took it before it failed.
    await Promise.allSettled([blob]);
    return false;
  }
};

/**
 * Copies a PNG still being drawn, handed to the clipboard within the press
 * as `copyTextLater` hands its text. Throws where the browser can't copy
 * pictures (no `ClipboardItem`, above), or when it couldn't be drawn.
 */
export const copyPicture = async (png: Promise<Blob>): Promise<void> => {
  try {
    // Both: copied is said only of a picture that was drawn.
    await Promise.all([
      navigator.clipboard.write([new ClipboardItem({ "image/png": png })]),
      png,
    ]);
    tellEach(listeners);
  } catch (error) {
    // A picture that failed as well is answered here, as above.
    await Promise.allSettled([png]);
    throw error;
  }
};

/**
 * Copies text, and says so for a moment (`copied`); a refused clipboard
 * says that instead.
 */
export const useCopy = () => {
  const { t } = useLingui();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    const timer = copied
      ? setTimeout(() => {
          setCopied(false);
        }, copiedMs)
      : undefined;
    return () => {
      clearTimeout(timer);
    };
  }, [copied]);
  const copy = async (text: string): Promise<void> => {
    if (await copyText(text)) {
      setCopied(true);
    } else {
      toast.error(t`Copying didn't work`);
    }
  };
  return { copied, copy };
};
