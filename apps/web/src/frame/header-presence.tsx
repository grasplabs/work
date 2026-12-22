import { createContext, use, useLayoutEffect, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";

const HasOwnTriggerContext = createContext(false);
const SetOwnTriggerCountContext = createContext<
  Dispatch<SetStateAction<number>> | undefined
>(undefined);
const SetPageAwayContext = createContext<
  Dispatch<SetStateAction<boolean>> | undefined
>(undefined);

/**
 * Tracks whether the current page mounts its own bar or corner trigger
 * (`SiteHeader`, `ChatBar` or `ChatStart`), so `AppFrame` knows when to render a
 * floating `SidebarTrigger` for collapsed-desktop and mobile viewports.
 * A page out of sight under its own panel (`usePageAway`) owns none: its
 * bar is hidden with it.
 */
export const HeaderPresenceProvider = ({
  children,
}: {
  children: ReactNode;
}) => {
  const [count, setCount] = useState(0);
  const [away, setAway] = useState(false);
  return (
    <SetOwnTriggerCountContext value={setCount}>
      <SetPageAwayContext value={setAway}>
        <HasOwnTriggerContext value={count > 0 && !away}>
          {children}
        </HasOwnTriggerContext>
      </SetPageAwayContext>
    </SetOwnTriggerCountContext>
  );
};

/** Marks the active route as providing its own `SidebarTrigger`. */
export const useOwnSidebarTrigger = (): void => {
  const setCount = use(SetOwnTriggerCountContext);
  useLayoutEffect(() => {
    if (setCount === undefined) {
      return () => {
        // No HeaderPresenceProvider mounted.
      };
    }
    setCount((current) => current + 1);
    return () => {
      setCount((current) => Math.max(0, current - 1));
    };
  }, [setCount]);
};

/** Marks the page's column as out of sight (`away`), its panel in its place, its own trigger with it. */
export const usePageAway = (away: boolean): void => {
  const setAway = use(SetPageAwayContext);
  useLayoutEffect(() => {
    if (setAway === undefined || !away) {
      return () => {
        // Nothing marked.
      };
    }
    setAway(true);
    return () => {
      setAway(false);
    };
  }, [setAway, away]);
};

/** Whether a mounted component on the page already renders its own `SidebarTrigger` in sight. */
export const useHasOwnSidebarTrigger = (): boolean => use(HasOwnTriggerContext);
