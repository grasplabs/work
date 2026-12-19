import { useEffect, useState } from "react";

import { onCopied } from "../copy.ts";

/**
 * Whether what was copied of `what` is surely on the clipboard still: until
 * something else is copied in Grasp, or the person leaves the tab, where
 * they may paste it and copy anything at all.
 */
export const useJustCopied = (
  what: string
): [boolean, (copied: boolean) => void] => {
  const [copied, setCopied] = useState<string>();
  useEffect(() => {
    const over = () => {
      setCopied(undefined);
    };
    const stop = onCopied(over);
    window.addEventListener("blur", over);
    document.addEventListener("visibilitychange", over);
    document.addEventListener("copy", over);
    document.addEventListener("cut", over);
    return () => {
      stop();
      window.removeEventListener("blur", over);
      document.removeEventListener("visibilitychange", over);
      document.removeEventListener("copy", over);
      document.removeEventListener("cut", over);
      // Out of sight, as on a page kept beside another, it heard of nothing.
      over();
    };
  }, []);
  return [
    copied === what,
    (next) => {
      setCopied(next ? what : undefined);
    },
  ];
};
