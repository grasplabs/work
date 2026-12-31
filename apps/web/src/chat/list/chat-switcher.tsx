import type { AppShellSidebarProps } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { toast } from "@grasp-os/ui/components/toast";
import { useLingui } from "@lingui/react/macro";
import { createContext, use, useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";

import { whenIdle } from "../../when-idle.ts";
import type { ChatWindow } from "./chat-window.tsx";

// The way to the person's chats window (chat-window.tsx) on every page: ⌘K
// anywhere, the chat's box too, and the sidebar's search. The keys
// are the sidebar's search keys (AppShellSidebar, `useChatsSearch`): they
// open the window from anywhere, rich text such as the chat's box too
// (no editor of the product's binds them), and close it again from inside.
//
// The window itself, with its command list, is a file of its own, loaded
// a while after the frame, once the browser is idle, and drawn without
// `Suspense`: React holds back what one shows for the first time for about
// 300 ms, during which the person's letters went to the chat's box. Asked
// for before its code is there, it opens as that comes, with what was typed
// meanwhile in its search.

/** Loads the window, a file of its own. */
export type LoadWindow = () => Promise<typeof ChatWindow>;

const loadWindow: LoadWindow = async () => {
  const { ChatWindow: window } = await import("./chat-window.tsx");
  return window;
};

/** How long after the frame the window is loaded ahead: the first page's own files, on a slow network too, go first. */
const loadAheadMs = 5000;

/** Keys that are held down with another, and do nothing alone. */
const besideKeys = new Set([
  "Alt",
  "AltGraph",
  "CapsLock",
  "Control",
  "Meta",
  "Shift",
]);

/** The chats window's key: ⌘K, or Ctrl K off a Mac. */
export const chatsKey = "k";

/** Whether the frame's chats window is open, and what opens or closes it. */
interface ChatsWindowState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

const ChatsWindow = createContext<ChatsWindowState>({
  open: false,
  setOpen: () => {
    // Outside the frame there is no window to open.
  },
});

/**
 * The window's code: loaded ahead (`loadAheadMs`), and as the
 * window is `asked` for where it isn't there yet. One that failed ahead is
 * tried again then; one that fails then is said, and `onFailure` leaves the
 * window closed, so the next press tries once more.
 */
const useWindowCode = (
  load: LoadWindow,
  asked: boolean,
  onFailure: () => void
) => {
  const { t } = useLingui();
  const [code, setCode] = useState<{ Window: typeof ChatWindow }>();
  const waiting = asked && code === undefined;
  const loadAhead = useEffectEvent(async () => {
    if (waiting || code !== undefined) {
      return;
    }
    try {
      const Window = await load();
      setCode({ Window });
    } catch {
      // Not needed yet: opening it loads it again.
    }
  });
  useEffect(() => {
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => {
      stop = whenIdle(() => {
        void loadAhead();
      });
    }, loadAheadMs);
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, []);
  // Nothing said once the person closed it again, by the keys or Escape.
  const sayFailure = useEffectEvent(() => {
    if (waiting) {
      onFailure();
      toast.error(t`Search didn't load. Try again, or reload the page.`);
    }
  });
  useEffect(() => {
    if (!waiting) {
      return;
    }
    void (async () => {
      try {
        const Window = await load();
        setCode({ Window });
      } catch {
        sayFailure();
      }
    })();
  }, [load, waiting]);
  return { loaded: code?.Window, waiting };
};

/**
 * While `waiting` for the window, what is typed is its search's, not that
 * of the field still in focus: letters are kept (`onTyped`), Escape gives
 * up (`onEscape`), and no other key that would change or send what stands
 * in that field reaches it. The keys that open the window, as any with ⌘
 * or Ctrl, still do what they do, and Tab leaves the field.
 */
const useKeysHeld = (
  waiting: boolean,
  onTyped: (change: (typed: string) => string) => void,
  onEscape: () => void
) => {
  const press = useEffectEvent((event: KeyboardEvent) => {
    const { key } = event;
    const withKeys =
      (event.ctrlKey || event.metaKey) && !event.getModifierState("AltGraph");
    if (!waiting || withKeys || besideKeys.has(key) || key === "Tab") {
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key === "Escape") {
      onEscape();
    } else if (key === "Backspace") {
      onTyped((typed) => typed.slice(0, -1));
    } else if (key.length === 1) {
      onTyped((typed) => typed + key);
    }
  });
  useEffect(() => {
    const heard = (event: KeyboardEvent) => {
      press(event);
    };
    window.addEventListener("keydown", heard, { capture: true });
    return () => {
      window.removeEventListener("keydown", heard, { capture: true });
    };
  }, []);
};

/**
 * The frame's chats window, on every page: the sidebar's search and its
 * keys, ⌘K or Ctrl K, open it, and the keys close it again.
 */
export const ChatSwitcherProvider = ({
  children,
  load = loadWindow,
}: {
  children: ReactNode;
  load?: LoadWindow;
}) => {
  // `typed`: what was typed for the search before the window was there to take it.
  const [asked, setAsked] = useState({ open: false, typed: "" });
  const { open, typed } = asked;
  const setOpen = (next: boolean) => {
    setAsked({ open: next, typed: "" });
  };
  // Kept once opened, so it closes as a dialog does, not all at once.
  const [opened, setOpened] = useState(false);
  if (open && !opened) {
    setOpened(true);
  }
  const { loaded: Loaded, waiting } = useWindowCode(load, open, () => {
    setOpen(false);
  });
  useKeysHeld(
    waiting,
    (change) => {
      setAsked((was) => ({ ...was, typed: change(was.typed) }));
    },
    () => {
      setOpen(false);
    }
  );
  return (
    // oxlint-disable-next-line react/jsx-no-constructed-context-values -- compiled
    <ChatsWindow value={{ open, setOpen }}>
      {children}
      {opened && Loaded !== undefined ? (
        <Loaded onOpenChange={setOpen} open={open} typed={typed} />
      ) : null}
    </ChatsWindow>
  );
};

/** Opens (or closes) the frame's chats window, as ⌘K does. */
export const useChatsWindow = (): ((open: boolean) => void) =>
  use(ChatsWindow).setOpen;

/**
 * The sidebar's search as the chats window: its button and its keys, ⌘K or
 * Ctrl K, open the window, and the keys close it again while it is open.
 */
export const useChatsSearch = (): Pick<
  AppShellSidebarProps,
  "searchOpen" | "onSearchOpenChange" | "searchShortcut"
> => {
  const { open, setOpen } = use(ChatsWindow);
  return {
    searchOpen: open,
    onSearchOpenChange: setOpen,
    searchShortcut: `mod+${chatsKey}`,
  };
};
