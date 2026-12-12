import { createContext, use, useLayoutEffect, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";

const HasOwnTriggerContext = createContext(false);
const SetOwnTriggerCountContext = createContext<
  Dispatch<SetStateAction<number>> | undefined
>(undefined);

/**
 * Tracks whether the current page mounts its own bar or corner trigger
 * (`SiteHeader` or `ChatStart`), so `AppFrame` knows when to render a
 * floating `SidebarTrigger` for collapsed-desktop and mobile viewports.
 */
export const HeaderPresenceProvider = ({
  children,
}: {
  children: ReactNode;
}) => {
  const [count, setCount] = useState(0);
  return (
    <SetOwnTriggerCountContext value={setCount}>
      <HasOwnTriggerContext value={count > 0}>{children}</HasOwnTriggerContext>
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

/** Whether a mounted component on the page already renders its own `SidebarTrigger`. */
export const useHasOwnSidebarTrigger = (): boolean => use(HasOwnTriggerContext);
