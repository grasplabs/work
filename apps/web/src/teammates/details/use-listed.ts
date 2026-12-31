import { errorCodeOf } from "@grasp-os/shared/errors";
import type { List, Profile, TeammatesApi } from "@grasp-os/shared/teammates";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { readWithin } from "../../core/core-connection.ts";
import { useCore } from "../../core/use-core.ts";
import type { Listed } from "../pages.tsx";
import { useReadAgain } from "../sync.ts";

/**
 * A list a row shows, read as its row opens on `teammate` and again as
 * things change; none until then. What was read stays through a read that
 * fails; one that never was is `unread`.
 */
export const useListed = <T>(
  { teammateId, generation }: Profile,
  open: boolean,
  load: (api: TeammatesApi) => Promise<List<T>>
): Listed<T> | undefined => {
  const core = useCore();
  const router = useRouter();
  const [list, setList] = useState<Listed<T>>();
  useReadAgain(
    async (signal) => {
      if (!open) {
        return;
      }
      try {
        const read = await readWithin(
          core,
          async (session) => await load(session.teammates)
        );
        if (!signal.aborted) {
          setList(read);
        }
      } catch (error) {
        if (signal.aborted) {
          return;
        }
        if (errorCodeOf(error) !== "teammate.conflict") {
          setList(
            (before) => before ?? { items: [], next: null, unread: true }
          );
        } else if (list === undefined) {
          // The teammate changed since the page was read: read as it is now, this is read again under that.
          await router.invalidate();
        }
      }
    },
    { onReturn: open },
    `${teammateId} ${generation} ${open}`
  );
  return list;
};
