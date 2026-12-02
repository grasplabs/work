/**
 * How a page follows what changes by itself (a Setup through its setting
 * up or a deploy, Platform's channels through a rollout): it reads again
 * when the admin says something changed (src/live.ts), never on a clock,
 * so an admin left open asks the database nothing while nothing changes.
 *
 * One socket for the tab, open while a page listens: it says only a
 * change's topic, `org:<clientId>` or `platform`. Dropped, it opens again
 * after 1 s, then 2, 4 and so on up to 30 s, at once when the tab is seen
 * again or back online, and every page that listens reads once when it
 * does, for what it missed meanwhile.
 */
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

const styles = stylex.create({
  notLive: { display: "flex", alignItems: "center", gap: space["2"] },
});

/** A page that listens: whether a topic is its, and how it reads again. */
interface Listener {
  heard: (topic: string) => boolean;
  read: () => void;
}

/** The longest the socket waits before opening again. */
const longestMs = 30_000;

const listeners = new Set<Listener>();
const shownListeners = new Set<() => void>();
let socket: WebSocket | undefined;
let reopening: ReturnType<typeof setTimeout> | undefined;
let attempts = 0;
/** Whether the socket was open before: one that opens again misses what changed meanwhile. */
let wasOpen = false;
/** Whether the socket is down: dropped, or never opened, and not open again yet. */
let down = false;

const setDown = (now: boolean) => {
  down = now;
  for (const listener of shownListeners) {
    listener();
  }
};

const open = () => {
  clearTimeout(reopening);
  reopening = undefined;
  const url = new URL("/live", window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const opened = new WebSocket(url);
  socket = opened;
  let tookIt = false;
  opened.addEventListener("open", () => {
    tookIt = true;
    attempts = 0;
    setDown(false);
    if (wasOpen) {
      for (const listener of listeners) {
        listener.read();
      }
    }
    wasOpen = true;
  });
  opened.addEventListener("message", (event) => {
    const topic = String(event.data);
    for (const listener of listeners) {
      if (listener.heard(topic)) {
        listener.read();
      }
    }
  });
  opened.addEventListener("close", () => {
    if (socket !== opened) {
      return;
    }
    socket = undefined;
    // Never opened, it still counts as open before: once it opens, the
    // page reads what it missed.
    wasOpen = true;
    // One that was open opens again unseen (the admin redeployed, or it
    // grew old): the page is down only once an attempt fails.
    if (!tookIt) {
      setDown(true);
    }
    reopening = setTimeout(open, Math.min(1000 * 2 ** attempts, longestMs));
    attempts += 1;
  });
};

/** Seen again, or back online: a socket that is down opens at once. */
const openNow = () => {
  if (
    socket === undefined &&
    listeners.size > 0 &&
    document.visibilityState === "visible"
  ) {
    open();
  }
};

/** Starts `listener` listening, the socket opened for the first; stops it, closed after the last. */
const listen = (listener: Listener): (() => void) => {
  listeners.add(listener);
  if (listeners.size === 1) {
    document.addEventListener("visibilitychange", openNow);
    window.addEventListener("online", openNow);
    open();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) {
      return;
    }
    document.removeEventListener("visibilitychange", openNow);
    window.removeEventListener("online", openNow);
    clearTimeout(reopening);
    reopening = undefined;
    const closing = socket;
    socket = undefined;
    closing?.close();
    attempts = 0;
    wasOpen = false;
    setDown(false);
  };
};

const onShown = (listener: () => void) => {
  shownListeners.add(listener);
  return () => {
    shownListeners.delete(listener);
  };
};

/**
 * Calls `read` whenever a change whose topic `heard` takes is told, and
 * once each time the socket opens again; one read at a time, and however
 * many changes are told while one is under way, one more read after it.
 * A hidden tab reads once when it is seen again.
 * Answers whether the page is live: false while the socket is down.
 */
export const useLive = (
  heard: (topic: string) => boolean,
  read: () => Promise<void>
): boolean => {
  const onHeard = useEffectEvent(heard);
  const onRead = useEffectEvent(read);
  useEffect(() => {
    let reading = false;
    let again = false;
    let gone = false;
    const readNow = async (): Promise<void> => {
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      again = false;
      try {
        await onRead();
      } catch {
        // What shows stays as it is: the next change reads again.
      }
      reading = false;
      if (again && !gone) {
        await readNow();
      }
    };
    // Hidden, a tab only notes a read is due, and reads once when seen.
    let due = false;
    const readWhenSeen = () => {
      if (document.visibilityState === "hidden") {
        due = true;
      } else {
        due = false;
        void readNow();
      }
    };
    const seen = () => {
      if (due && document.visibilityState === "visible") {
        readWhenSeen();
      }
    };
    document.addEventListener("visibilitychange", seen);
    const stop = listen({
      heard: (topic) => onHeard(topic),
      read: readWhenSeen,
    });
    return () => {
      gone = true;
      document.removeEventListener("visibilitychange", seen);
      stop();
    };
  }, []);
  return !useSyncExternalStore(
    onShown,
    () => down,
    () => false
  );
};

/** That the page doesn't follow changes now, with a way to read it again by hand. */
export const NotLive = ({ read }: { read: () => Promise<void> }) => (
  <div {...stylex.props(styles.notLive)}>
    <Text as="span" color="muted" size="sm">
      Not live just now.
    </Text>
    <Button loadingText="Reading…" onClick={read} size="xs" variant="outline">
      Read again
    </Button>
  </div>
);
