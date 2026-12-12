import { useSidebar } from "@grasp-os/ui/components/sidebar";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  createElement,
  use,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

// The files open in the Artifact workspace (artifact-workspace.tsx) as
// tabs in its bar, as an editor keeps them: a source of Brain › Sources, a
// skill of Brain › Skills or a memory of Brain › Memories. Each workspace
// opens its file's tab as it is drawn, or brings it to the front, one tab
// per file (by `id`), its address kept to come back to (`routeTo`), and
// leaves it open as it goes: Back leads to the shelf it came from and the
// tabs stay, so coming back is a click. A tab chosen leads to its address;
// a tab closed (its ×, or a middle click) leads, when it was the one in
// front, to the tab beside it, or to its shelf when it was the last. The
// address stays what says what is shown: the tabs only remember where.
//
// Held by the Brain's layout (`WorkspaceTabsProvider`), which outlives
// going from Sources to Skills; outside it, a workspace shows its own file
// as its one tab. While a file is open the layout gives the workspace the
// whole window: the app's sidebar folds away as it opens, and comes back as
// it was once the last file is left (the person may open it meanwhile).

/** What a tab is of. */
export type WorkspaceTabKind = "source" | "skill" | "memory";

/** One file open in the workspace, as its tab shows it. */
export interface WorkspaceTab {
  /** Which file it is, one tab each: `source:upload:u-1`, `skill:quote`. */
  id: string;
  kind: WorkspaceTabKind;
  /** Its name, as the workspace's title. */
  title: string;
  /** Its mark before its name: its file's kind. */
  icon?: ReactNode;
  /** Where it is open: the address to come back to. */
  routeTo: string;
  /** The shelf it was opened from (`/brain/sources`), where closing the last tab leads. */
  shelf: string;
}

/** The tabs open, in order, and the one in front, if a file is shown. */
export interface WorkspaceTabsState {
  tabs: readonly WorkspaceTab[];
  activeTabId: string | undefined;
}

export const noTabs: WorkspaceTabsState = { tabs: [], activeTabId: undefined };

/** Whether two tabs show the same, their marks aside (a mark is drawn anew each time). */
const sameTab = (one: WorkspaceTab, other: WorkspaceTab): boolean =>
  one.id === other.id &&
  one.kind === other.kind &&
  one.title === other.title &&
  one.routeTo === other.routeTo &&
  one.shelf === other.shelf;

/** `tab` open and in front: added at the end, or its own tab brought up to date where it is. */
export const withTabOpened = (
  state: WorkspaceTabsState,
  tab: WorkspaceTab
): WorkspaceTabsState => {
  const at = state.tabs.findIndex((each) => each.id === tab.id);
  const kept = state.tabs[at];
  if (
    kept !== undefined &&
    sameTab(kept, tab) &&
    state.activeTabId === tab.id
  ) {
    return state;
  }
  return {
    tabs:
      kept === undefined
        ? [...state.tabs, tab]
        : state.tabs.map((each, index) => (index === at ? tab : each)),
    activeTabId: tab.id,
  };
};

/** The tab `id` left open as its workspace goes: none in front if it was. */
export const withTabLeft = (
  state: WorkspaceTabsState,
  id: string
): WorkspaceTabsState =>
  state.activeTabId === id ? { ...state, activeTabId: undefined } : state;

/**
 * The tab `id` closed, and where to go: when it was in front, the tab
 * after it, else the one before it; none when it was not in front, or was
 * the last open.
 */
export const withTabClosed = (
  state: WorkspaceTabsState,
  id: string
): { state: WorkspaceTabsState; next: WorkspaceTab | undefined } => {
  const at = state.tabs.findIndex((each) => each.id === id);
  if (at === -1) {
    return { state, next: undefined };
  }
  const tabs = state.tabs.filter((each) => each.id !== id);
  if (state.activeTabId !== id) {
    return { state: { ...state, tabs }, next: undefined };
  }
  const next = tabs[Math.min(at, tabs.length - 1)];
  return { state: { tabs, activeTabId: next?.id }, next };
};

/** What a workspace says of its own tab: the rest is the address it is drawn at. */
export type TabOpened = Pick<WorkspaceTab, "id" | "kind" | "title" | "icon">;

/** The tabs, and what changes them. */
export interface WorkspaceTabs extends WorkspaceTabsState {
  /** Opens `tab`, at the address shown now, and brings it to the front. */
  open: (tab: TabOpened) => void;
  /** Leaves the tab `id` open as its workspace goes. */
  leave: (id: string) => void;
  /** Goes to the tab `id`. */
  activate: (id: string) => void;
  /** Closes the tab `id`; in front, goes to the one beside it, or to its shelf. */
  close: (id: string) => void;
}

const WorkspaceTabsContext = createContext<WorkspaceTabs | null>(null);

/** The tabs, inside the Brain's layout; none outside it. */
export const useWorkspaceTabs = (): WorkspaceTabs | null =>
  use(WorkspaceTabsContext);

/**
 * Opens `tab` while the calling workspace is drawn, and brings it up to
 * date as its title changes; leaves it open as the workspace goes. Nothing
 * outside the Brain's layout, or without a tab.
 */
export const useWorkspaceTab = (tab: TabOpened | undefined): void => {
  const tabs = useWorkspaceTabs();
  const id = tab?.id;
  const title = tab?.title;
  // Its mark is read as it opens: drawn anew each time, it changes nothing.
  const opened = useEffectEvent((named: string) => {
    if (tab !== undefined) {
      tabs?.open({ ...tab, title: named });
    }
  });
  const left = useEffectEvent((gone: string) => {
    tabs?.leave(gone);
  });
  useEffect(() => {
    if (id === undefined || title === undefined) {
      return () => {
        // No tab was opened.
      };
    }
    opened(title);
    return () => {
      left(id);
    };
  }, [id, title]);
};

/**
 * Folds the app's sidebar away while `full` (a file is open in the
 * workspace), on a wide window where it stands beside the page, and opens
 * it again once it isn't, if it was open before. The person may open it
 * meanwhile: it is not folded again until the next time.
 */
const useFoldedSidebar = (full: boolean): void => {
  const { open, setOpen, isMobile } = useSidebar();
  // Folded by the workspace, to be opened again as it goes.
  const folded = useRef(false);
  const setOpenNow = useEffectEvent((next: boolean) => {
    setOpen(next);
  });
  useEffect(() => {
    if (full && !isMobile && open && !folded.current) {
      folded.current = true;
      setOpenNow(false);
    } else if (!full && folded.current) {
      folded.current = false;
      setOpenNow(true);
    }
  }, [full, isMobile, open]);
  // Leaving the Brain with a file open opens it again too.
  useEffect(
    () => () => {
      if (folded.current) {
        folded.current = false;
        setOpenNow(true);
      }
    },
    []
  );
};

/**
 * Holds the workspace's tabs for the pages under it (see the file's head),
 * and folds the sidebar away while `full`: a file is open.
 */
export const WorkspaceTabsProvider = ({
  full,
  children,
}: {
  full: boolean;
  children: ReactNode;
}) => {
  const router = useRouter();
  const [state, setState] = useState<WorkspaceTabsState>(noTabs);
  useFoldedSidebar(full);
  const go = (href: string) => {
    void router.navigate({ href });
  };
  const value: WorkspaceTabs = {
    ...state,
    open: (tab) => {
      const { href, pathname } = router.state.location;
      setState((before) =>
        withTabOpened(before, { ...tab, routeTo: href, shelf: pathname })
      );
    },
    leave: (id) => {
      setState((before) => withTabLeft(before, id));
    },
    activate: (id) => {
      const tab = state.tabs.find((each) => each.id === id);
      if (tab !== undefined && id !== state.activeTabId) {
        go(tab.routeTo);
      }
    },
    close: (id) => {
      const closing = state.tabs.find((each) => each.id === id);
      const { state: after, next } = withTabClosed(state, id);
      setState(after);
      if (closing !== undefined && state.activeTabId === id) {
        go(next?.routeTo ?? closing.shelf);
      }
    },
  };
  return createElement(WorkspaceTabsContext, { value }, children);
};
