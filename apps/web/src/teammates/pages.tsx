import type { List, TeammatesApi } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";

import { useCoreAction } from "../use-core-action.ts";

// Discard the continuation with its first page on an access or route change.
export const usePages = <T,>(
  first: List<T> | null,
  load: (api: TeammatesApi, cursor: string) => Promise<List<T>>
) => {
  const [more, setMore] = useState<{ first: List<T>; page: List<T> }>();
  const { run, failure, busy } = useCoreAction();
  const page = more?.first === first ? more.page : first;
  const cursor = page?.next;
  const items = page?.items ?? [];
  const button =
    first && cursor !== undefined && cursor !== null ? (
      <>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            void run(async (session) => {
              const next = await load(session.teammates, cursor);
              setMore({
                first,
                page: { items: [...items, ...next.items], next: next.next },
              });
            });
          }}
        >
          <Trans>Show more</Trans>
        </Button>
        <output>{failure}</output>
      </>
    ) : null;
  return { items, button };
};
