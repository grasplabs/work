import { pageFrameForgotten, pageSignedOutPath } from "@grasp-os/shared/pages";

// The Apps' addresses this browser opened a frame at (frame-start.ts),
// each an origin of its own, where an App may keep things (its storage,
// its workers' caches) and core keeps its cookie. Signing out forgets
// them all (`forgetAppAddresses`), once the session has ended: each
// address is framed once more, at its page that forgets (core's
// app-hosts.ts), which clears what the address kept and its cookie, and
// says so. An App's address also forgets before its
// next open by a session that isn't the one it kept things for (core's
// page-frame.ts): that covers a session that merely lapsed, and what a
// browser didn't clear on the answer (WebKit's `localStorage`), so
// nothing an App kept reaches whoever uses the browser next.

/** Where this browser keeps them, on Grasp's own origin. */
const storageKey = "grasp.app-addresses";

/** How long signing out waits for the Apps' addresses to forget. */
const forgetMs = 5000;

const remembered = (): string[] => {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return Array.isArray(kept)
      ? kept.filter((origin): origin is string => typeof origin === "string")
      : [];
  } catch {
    return [];
  }
};

/**
 * Runs `given` once `signal` aborts, at once when it has already: an
 * abort that came before the listener is never told again.
 */
const onAbort = (signal: AbortSignal, given: () => void): void => {
  if (signal.aborted) {
    given();
    return;
  }
  signal.addEventListener("abort", given, { once: true });
};

/** Notes that this browser opened a frame at the App's address `origin`. */
export const rememberAppAddress = (origin: string): void => {
  const known = remembered();
  if (known.includes(origin)) {
    return;
  }
  try {
    localStorage.setItem(storageKey, JSON.stringify([...known, origin]));
  } catch {
    // Storage full or refused: the address forgets at its next open.
  }
};

/**
 * Frames `origin`'s page that forgets (nothing of this page's address with
 * it), and settles once it said it forgot, or `signal` gave up on it.
 */
const forget = async (origin: string, signal: AbortSignal): Promise<void> => {
  const frame = document.createElement("iframe");
  frame.hidden = true;
  // The frame's own start-up script, at the address's origin, forgets
  // what it kept; with nothing to forget, a page of an origin of none
  // says so (`"null"`).
  frame.sandbox.value = "allow-scripts allow-same-origin";
  frame.referrerPolicy = "no-referrer";
  frame.src = `${origin}${pageSignedOutPath}`;
  const said = Promise.withResolvers<boolean>();
  const heard = (event: MessageEvent): void => {
    if (
      frame.contentWindow !== null &&
      event.source === frame.contentWindow &&
      (event.origin === origin || event.origin === "null") &&
      event.data === pageFrameForgotten
    ) {
      said.resolve(true);
    }
  };
  window.addEventListener("message", heard);
  onAbort(signal, () => {
    said.resolve(false);
  });
  document.body.append(frame);
  try {
    await said.promise;
  } finally {
    window.removeEventListener("message", heard);
    frame.remove();
  }
};

/**
 * Unloads `frame`, one of this page's: its document goes (an App's frame
 * keeps a database open, and would write back what its address forgets),
 * and an empty one takes its place. The element stays, for the page that
 * rendered it to take away as the tab loads again, signed out. Settles
 * once the empty document loaded, or `signal` gave up.
 */
const unload = async (
  frame: HTMLIFrameElement,
  signal: AbortSignal
): Promise<void> => {
  const blank = Promise.withResolvers<boolean>();
  frame.addEventListener("load", () => {
    blank.resolve(true);
  });
  onAbort(signal, () => {
    blank.resolve(false);
  });
  frame.src = "about:blank";
  await blank.promise;
};

/**
 * Has every App's address this browser opened forget what it kept here,
 * then forgets them: first every App's frame on this page is unloaded, so
 * none holds what its address keeps open, then each address's page that
 * forgets runs; settles once each said so, or after `forgetMs`. Only after
 * the session ended: those pages forget nothing while it stands.
 */
export const forgetAppAddresses = async (): Promise<void> => {
  const late = AbortSignal.timeout(forgetMs);
  try {
    // Every frame of this page is an App's: Grasp's own page frames
    // nothing else (its `frame-src`).
    await Promise.all(
      Array.from(document.querySelectorAll("iframe"), async (frame) => {
        await unload(frame, late);
      })
    );
    await Promise.all(
      remembered().map(async (origin) => {
        await forget(origin, late);
      })
    );
  } finally {
    localStorage.removeItem(storageKey);
  }
};
