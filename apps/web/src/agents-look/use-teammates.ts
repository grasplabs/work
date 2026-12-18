import { useEffect, useState } from "react";

import type { TeammatesPage, TeammatesPort } from "./teammates.ts";

// The page's one way to its teammates: what they are now, kept current by
// watching, and whether the last thing asked of them was refused.

export const useTeammates = (port: TeammatesPort) => {
  const [page, setPage] = useState<TeammatesPage>();
  const [failed, setFailed] = useState(false);
  useEffect(() => port.watch(setPage), [port]);
  return {
    page,
    failed,
    /** Asks something of them; gives what came of it, or undefined where it was refused. */
    act: async <T>(
      work: (port: TeammatesPort) => Promise<T>
    ): Promise<T | undefined> => {
      setFailed(false);
      try {
        return await work(port);
      } catch {
        setFailed(true);
        return undefined;
      }
    },
  };
};

export type Act = ReturnType<typeof useTeammates>["act"];
