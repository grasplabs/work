import { useEffect, useState } from "react";

import type { TeammatesPage, TeammatesPort } from "./teammates.ts";

// The page's one way to its teammates: what they are now, read again after
// everything asked of them, and whether the last thing asked was refused.

type Given<T> = { went: true; value: T } | { went: false };

const give = async <T>(work: () => Promise<T>): Promise<Given<T>> => {
  try {
    return { went: true, value: await work() };
  } catch {
    return { went: false };
  }
};

export const useTeammates = (port: TeammatesPort) => {
  const [page, setPage] = useState<TeammatesPage>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;
    const load = async () => {
      const given = await give(port.read);
      if (!current) {
        return;
      }
      if (given.went) {
        setPage(given.value);
      } else {
        setFailed(true);
      }
    };
    void load();
    return () => {
      current = false;
    };
  }, [port]);
  return {
    page,
    failed,
    /** Asks something of them, then reads them again; whether it went through. */
    act: async <T>(
      work: (port: TeammatesPort) => Promise<T>
    ): Promise<Given<T>> => {
      const given = await give(async () => await work(port));
      const next = await give(port.read);
      setFailed(!given.went);
      if (next.went) {
        setPage(next.value);
      }
      return given;
    },
  };
};

export type Act = ReturnType<typeof useTeammates>["act"];
