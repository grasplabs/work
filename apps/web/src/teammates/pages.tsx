import type { List, TeammatesApi } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Trans } from "@lingui/react/macro";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { Failed } from "./parts.tsx";

interface More<T> {
  /** The first page these follow. */
  after: List<T>;
  pages: List<T>[];
}

/**
 * A list read a page at a time. Its first page is the route's, read again
 * as things change; the pages the person asked for after it stay shown, and
 * are read again behind it, so a refresh never folds the list up again.
 */
export const usePages = <T,>(
  first: List<T>,
  idOf: (item: T) => string,
  load: (api: TeammatesApi, cursor: string) => Promise<List<T>>,
  /** What the button for the next page says, where more isn't further down. */
  words?: ReactNode
) => {
  const [more, setMore] = useState<More<T>>({ after: first, pages: [] });
  const { run, failure, busy } = useCoreAction();
  const follow = async (from: List<T>, count: number) => {
    await run(async (session) => {
      const pages: List<T>[] = [];
      let { next } = from;
      while (pages.length < count && next !== null) {
        // oxlint-disable-next-line no-await-in-loop -- each page names the next
        const page = await load(session.teammates, next);
        pages.push(page);
        ({ next } = page);
      }
      setMore({ after: from, pages });
    });
  };
  const again = useEffectEvent(follow);
  const stale = more.after !== first && more.pages.length > 0;
  const { length } = more.pages;
  useEffect(() => {
    if (stale) {
      void again(first, length);
    }
  }, [stale, first, length]);
  const seen = new Set(first.items.map(idOf));
  const items = [
    ...first.items,
    ...more.pages
      .flatMap((page) => page.items)
      .filter((item) => {
        const id = idOf(item);
        const fresh = !seen.has(id);
        seen.add(id);
        return fresh;
      }),
  ];
  const last = more.pages.at(-1) ?? first;
  const button =
    last.next === null ? null : (
      <>
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={() => {
            void follow(first, length + 1);
          }}
          size="sm"
          variant="outline"
        >
          {words ?? <Trans>Show more</Trans>}
        </Button>
        <Failed why={failure} />
      </>
    );
  return { items, button, whole: last.next === null };
};
