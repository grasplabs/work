import type { AppShellSidebarProps } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { toast } from "@grasp-os/ui/components/toast";
import { useLingui } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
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
// for before its code is there, it opens as that comes, also for a person
// who types on meanwhile, unless they went elsewhere.

/** Loads the window, a file of its own. */
export type LoadWindow = () => Promise<typeof ChatWindow>;

const loadWindow: LoadWindow = async () => {
  const { ChatWindow: window } = await import("./chat-window.tsx");
  return window;
};

/** How long after the frame the window is loaded ahead: the first page's own files, on a slow network too, go first. */
const loadAheadMs = 5000;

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
  const said = useRef<string>(undefined);
  const unsayFailure = () => {
    if (said.current !== undefined) {
      toast.dismiss(said.current);
      said.current = undefined;
    }
  };
  const ready = (Window: typeof ChatWindow) => {
    setCode({ Window });
    unsayFailure();
  };
  const loadAhead = useEffectEvent(async () => {
    if (waiting || code !== undefined) {
      return;
    }
    try {
      ready(await load());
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
  // Nothing said once the person closed it again, went elsewhere, or left the
  // frame, and what was said the last time goes.
  const sayFailure = useEffectEvent(() => {
    onFailure();
    unsayFailure();
    said.current = toast.error(
      t`Search didn't load. Try again, or reload the page.`
    );
  });
  const opens = useEffectEvent((Window: typeof ChatWindow) => {
    ready(Window);
  });
  useEffect(() => {
    if (!waiting) {
      return () => {
        // Nothing started while not waiting.
      };
    }
    let current = true;
    void (async () => {
      try {
        opens(await load());
      } catch {
        if (current) {
          sayFailure();
        }
      }
    })();
    return () => {
      current = false;
    };
  }, [load, waiting]);
  return { loaded: code?.Window, waiting };
};

/**
 * Calls `onElsewhere` once the person goes elsewhere while `waiting` for the
 * window: a press anywhere, Escape, or another page. It then never opens late
 * over that. Typing on is not going elsewhere: the letters are most likely
 * meant for the window, and go to the field in focus until it is there.
 */
const useGoneElsewhere = (waiting: boolean, onElsewhere: () => void) => {
  const router = useRouter();
  const gone = useEffectEvent(onElsewhere);
  useEffect(() => {
    if (!waiting) {
      return () => {
        // Nothing subscribed while not waiting.
      };
    }
    const hear = (event: Event) => {
      if (!(event instanceof KeyboardEvent && event.key !== "Escape")) {
        gone();
      }
    };
    const page = router.state.location.pathname;
    const stopNavigation = router.subscribe(
      "onBeforeNavigate",
      ({ toLocation }) => {
        if (toLocation.pathname !== page) {
          gone();
        }
      }
    );
    window.addEventListener("keydown", hear, { capture: true });
    window.addEventListener("pointerdown", hear, { capture: true });
    return () => {
      stopNavigation();
      window.removeEventListener("keydown", hear, { capture: true });
      window.removeEventListener("pointerdown", hear, { capture: true });
    };
  }, [router, waiting]);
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
  const [open, setOpen] = useState(false);
  const close = () => {
    setOpen(false);
  };
  const { loaded: Loaded, waiting } = useWindowCode(load, open, close);
  useGoneElsewhere(waiting, close);
  // Kept once opened, so it closes as a dialog does, not all at once.
  const [opened, setOpened] = useState(false);
  if (open && !waiting && !opened) {
    setOpened(true);
  }
  return (
    // oxlint-disable-next-line react/jsx-no-constructed-context-values -- compiled
    <ChatsWindow value={{ open, setOpen }}>
      {children}
      {opened && Loaded !== undefined ? (
        <Loaded onOpenChange={setOpen} open={open} />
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
