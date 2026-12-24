import { useEffect, useState } from "react";

import type { Session } from "../core.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";

/** What `read` says of `id`, read once for each; none before core said, or for one gone or refused. */
export const useReadOf = <T>(
  id: string | undefined,
  read: (session: Session, id: string) => Promise<T | null>
): T | undefined => {
  const core = useCore();
  const [last, setLast] = useState<{ id: string; data: T }>();
  useEffect(() => {
    const left = new AbortController();
    const load = async (asked: string): Promise<void> => {
      const answer = await loadFromCore(
        core,
        async (session) => await read(session, asked),
        left.signal
      );
      // Out of reach says nothing new: what was read stays.
      if (left.signal.aborted || answer.state === "offline") {
        return;
      }
      setLast(
        answer.state === "ready" && answer.data !== null
          ? { id: asked, data: answer.data }
          : undefined
      );
    };
    if (id !== undefined) {
      void load(id);
    }
    return () => {
      left.abort();
    };
  }, [core, id, read]);
  return last?.id === id ? last?.data : undefined;
};
