import { authErrors } from "@grasp-os/shared/errors";
import { roleErrors } from "@grasp-os/shared/roles";
import type { List, TeammatesApi } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useState } from "react";
import type { ReactNode } from "react";

import { isConnectionFailure } from "../core.ts";
import { codeOf } from "../error-words.ts";
import { useCoreAction } from "../use-core-action.ts";
import { look } from "./look-styles.ts";
import { Failed } from "./parts.tsx";
import { tellDesks } from "./sync.ts";

const styles = stylex.create({ unread: { flexWrap: "wrap" } });

/** A page of a list as it was read. */
export interface Listed<T> extends List<T> {
  /** Core couldn't give it, or all of it, just now: none in it doesn't mean none. */
  unread?: true;
}

/**
 * A list a page can stand without: where core fails it alone, the rest of
 * the page is shown, and in its place that it couldn't be read. What says
 * something of the whole page is thrown on: core out of reach, the session
 * or the role changed, its teammate gone.
 */
export const listed = async <L extends List<unknown>>(
  read: Promise<L & Pick<Listed<never>, "unread">>
): Promise<(L & Pick<Listed<never>, "unread">) | Listed<never>> => {
  try {
    return await read;
  } catch (error) {
    if (
      isConnectionFailure(error) ||
      authErrors.codeOf(error) !== undefined ||
      roleErrors.codeOf(error) !== undefined ||
      codeOf(error) === "teammate.not_found"
    ) {
      throw error;
    }
    return { items: [], next: null, unread: true };
  }
};

/** In the place of a list that couldn't be read, and the way to read it after all. */
export const Unread = ({ children }: { children?: ReactNode }) => (
  <div {...stylex.props(look.row, styles.unread)}>
    <Text as="p" color="muted" size="sm">
      {children ?? <Trans>This couldn’t be read just now.</Trans>}
    </Text>
    <Button
      onClick={() => {
        void tellDesks();
      }}
      size="sm"
      variant="outline"
    >
      <Trans>Try again</Trans>
    </Button>
  </div>
);

interface More<T> {
  /** The first page these follow. */
  after: Listed<T>;
  pages: Listed<T>[];
}

/**
 * A list read a page at a time. Its first page is the route's, read again
 * as things change; the pages the person asked for after it stay shown, and
 * are read again behind it, so a refresh never folds the list up again.
 */
export const usePages = <T,>(
  first: Listed<T>,
  idOf: (item: T) => string,
  load: (api: TeammatesApi, cursor: string) => Promise<Listed<T>>,
  /** What the button for the next page says, where more isn't further down. */
  words?: ReactNode
) => {
  const [more, setMore] = useState<More<T>>({ after: first, pages: [] });
  const { run, failure, busy } = useCoreAction();
  const follow = async (from: List<T>, count: number) => {
    await run(async (session) => {
      const pages: Listed<T>[] = [];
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
  const showMore = async (cursor: string) => {
    const page = await run(
      async (session) => await load(session.teammates, cursor)
    );
    if (page !== undefined) {
      setMore({ after: first, pages: [...more.pages, page] });
    }
  };
  const unread = [first, ...more.pages].some((page) => page.unread === true);
  const { next } = last;
  const further =
    next === null ? null : (
      <>
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={() => {
            // Pages that couldn't be read again are, with the next one.
            void (stale ? follow(first, length + 1) : showMore(next));
          }}
          size="sm"
          variant="outline"
        >
          {words ?? <Trans>Show more</Trans>}
        </Button>
        <Failed why={failure} />
      </>
    );
  return {
    items,
    /** The next page, whether or not some of what was read is missing. */
    further,
    /** The way to the rest: the next page, or the list itself where it couldn't be read. */
    button: unread ? <Unread /> : further,
    unread,
    whole: !unread && last.next === null,
  };
};
