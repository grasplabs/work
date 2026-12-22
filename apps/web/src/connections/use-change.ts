import { useRouter } from "@tanstack/react-router";

import { changeThenRefresh } from "../change-then-refresh.ts";
import type { Session } from "../core.ts";
import { useCoreAction } from "../use-core-action.ts";

/**
 * A change on an Integrations page (see changeThenRefresh), then the page
 * read again, without the `connection` and `connectionError` a flow came
 * back with: their notice was about that flow, not about what the page
 * shows now. Other search (the list's filters) stays as it is when the
 * change ends, not as it was when it started: the admin may have searched
 * or filtered while it ran. It ends in whether core made the change,
 * whatever came of reading the page again: a control that turns only once
 * its change worked (a switch's `onSave`) shows what core has. A failure
 * of either is said (`report`); `clear` forgets it, for a question closed
 * before it is asked again.
 */
export const useChange = ({
  leave = false,
}: {
  /**
   * The change takes the page away: go back to the list after it. One that
   * failed may have too, so nothing is read again then: what asked for it
   * stays, says why, and can ask once more.
   */
  leave?: boolean;
} = {}) => {
  const router = useRouter();
  const action = useCoreAction();
  const change = async (
    make: (session: Session) => Promise<unknown>,
    /** Where a failure is said, in place of `failure`: a toast, say. */
    report?: (reason: string) => void
  ): Promise<boolean> => {
    let made = false;
    await action.run(async (session) => {
      await changeThenRefresh(
        async () => {
          await make(session);
          made = true;
        },
        async () => {
          if (leave && !made) {
            return;
          }
          const { pathname, searchStr } = router.state.location;
          const params = new URLSearchParams(searchStr);
          params.delete("connection");
          for (const name of ["connectionError", "connectionRelease"]) {
            params.delete(name);
          }
          const left = params.toString();
          await router.navigate({
            href: leave
              ? "/connectors"
              : `${pathname}${left === "" ? "" : `?${left}`}`,
            replace: true,
          });
          // `sync` waits for the loader; without it, the router reloads
          // the page's data in the background and resolves at once.
          await router.invalidate({ sync: true });
        }
      );
    }, report);
    return made;
  };
  return {
    busy: action.busy,
    failure: action.failure,
    change,
    clear: action.clear,
  };
};
