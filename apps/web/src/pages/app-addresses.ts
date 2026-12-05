import { pageSignedOutPath } from "@grasp-os/shared/pages";

// The Apps' addresses this browser opened a frame at (frame-start.ts),
// each an origin of its own, where an App may keep things (its storage,
// its workers' caches) and core keeps its cookie. Signing out forgets
// them all (`forgetAppAddresses`): each address is framed once more, at
// its page that forgets (core's app-hosts.ts), so nothing an App kept
// stays for whoever uses the browser next. An App's address also forgets
// before its next open by a session that isn't the one it kept things for
// (core's page-frame.ts), which covers a session that merely lapsed.

/** Where this browser keeps them, on Grasp's own origin. */
const storageKey = "grasp.app-addresses";

/** What the page that forgets says once it has. */
const forgotten = "grasp:app-forgotten";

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
 * Has every App's address this browser opened forget what it kept here,
 * then forgets them: settles once each said so, or after `forgetMs`.
 */
export const forgetAppAddresses = async (): Promise<void> => {
  const origins = remembered();
  const frames = origins.map((origin) => {
    const frame = document.createElement("iframe");
    frame.hidden = true;
    frame.src = `${origin}${pageSignedOutPath}`;
    return { origin, frame };
  });
  const pending = new Set(origins);
  const done = Promise.withResolvers<boolean>();
  const heard = (event: MessageEvent): void => {
    const sent = frames.find(
      ({ frame }) => frame.contentWindow === event.source
    );
    if (
      sent !== undefined &&
      event.origin === sent.origin &&
      event.data === forgotten
    ) {
      pending.delete(sent.origin);
      if (pending.size === 0) {
        done.resolve(true);
      }
    }
  };
  window.addEventListener("message", heard);
  const timer = setTimeout(() => {
    done.resolve(true);
  }, forgetMs);
  if (pending.size === 0) {
    done.resolve(true);
  }
  for (const { frame } of frames) {
    document.body.append(frame);
  }
  try {
    await done.promise;
  } finally {
    clearTimeout(timer);
    window.removeEventListener("message", heard);
    for (const { frame } of frames) {
      frame.remove();
    }
    localStorage.removeItem(storageKey);
  }
};
