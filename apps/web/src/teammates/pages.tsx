import { authErrors, errorCodeOf } from "@grasp-os/shared/errors";
import { roleErrors } from "@grasp-os/shared/roles";
import type { List } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Trans } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactNode } from "react";

import { isConnectionFailure } from "../core/core.ts";
import type { Session } from "../core/core.ts";
import { useCore } from "../core/use-core.ts";
import { failureText } from "../errors/error-words.ts";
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
      errorCodeOf(error) === "teammate.not_found"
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

/** The last read of the pages after the first: on its way, or why it failed. */
interface Reading<T> {
  /** The first page they were read after: once another takes its place, this says nothing of it. */
  after: Listed<T>;
  failure?: string;
}

/**
 * A list read a page at a time. Its first page is the route's, read again
 * as things change; the pages the person asked for after it stay shown, and
 * are read again behind it, so a refresh never folds the list up again.
 * Until they are, it doesn't say it is whole; where they can't be, it says
 * why, with the way to try again. Only the last read asked for counts: one
 * that another, or another first page, took the place of changes nothing.
 */
export const usePages = <T,>(
  first: Listed<T>,
  idOf: (item: T) => string,
  load: (session: Session, cursor: string) => Promise<Listed<T>>,
  /** What the button for the next page says, where more isn't further down. */
  words?: ReactNode
) => {
  const core = useCore();
  const [more, setMore] = useState<More<T>>({ after: first, pages: [] });
  const [reading, setReading] = useState<Reading<T>>();
  /** The last read asked for, counted as they are. */
  const latest = useRef(0);
  /** How many pages after the first the person asked for, one on its way included. */
  const wanted = useRef(0);
  // Nothing follows a first page that is the whole list: what followed
  // another is gone with it, without asking core.
  if (first.next === null && more.pages.length > 0) {
    setMore({ after: first, pages: [] });
  }
  /** Reads on from `kept`, the pages after `from` read already, until there are `count`. */
  const read = async (
    from: Listed<T>,
    kept: readonly Listed<T>[],
    count: number
  ): Promise<void> => {
    latest.current += 1;
    const asked = latest.current;
    wanted.current = count;
    setReading({ after: from });
    try {
      const pages = await core.withSession(
        async (session) => {
          const found = [...kept];
          let { next } = found.at(-1) ?? from;
          while (found.length < count && next !== null) {
            // oxlint-disable-next-line no-await-in-loop -- each page names the next
            const page = await load(session, next);
            found.push(page);
            ({ next } = page);
          }
          return found;
        },
        undefined,
        { repeatable: true }
      );
      if (asked === latest.current) {
        wanted.current = pages.length;
        setMore({ after: from, pages });
        setReading(undefined);
      }
    } catch (error) {
      if (asked === latest.current) {
        setReading({ after: from, failure: failureText(error) });
      }
    }
  };
  const follow = useEffectEvent((from: Listed<T>) => {
    if (from.next === null) {
      wanted.current = 0;
    } else if (wanted.current > 0) {
      void read(from, [], wanted.current);
    }
  });
  useEffect(() => {
    follow(first);
    return () => {
      // What was read after this first page, or for a page left, is late.
      latest.current += 1;
    };
  }, [first]);
  const stale = more.after !== first && more.pages.length > 0;
  const current = reading?.after === first ? reading : undefined;
  const failure = current?.failure;
  const busy = current !== undefined && failure === undefined;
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
  const unread = [first, ...more.pages].some((page) => page.unread === true);
  // The last page read before says nothing of where the list ends now.
  const whole = !stale && last.next === null;
  const further = whole ? null : (
    <>
      <Button
        disabled={busy}
        focusableWhenDisabled
        onClick={() => {
          // Pages that couldn't be read again are, before any after them.
          void (stale
            ? read(first, [], wanted.current)
            : read(first, more.pages, more.pages.length + 1));
        }}
        size="sm"
        variant="outline"
      >
        {stale && failure !== undefined ? (
          <Trans>Try again</Trans>
        ) : (
          (words ?? <Trans>Show more</Trans>)
        )}
      </Button>
      <Failed why={failure} />
    </>
  );
  return {
    items,
    /** The next page, or those shown read again, whether or not some of what was read is missing. */
    further,
    /** The way to the rest: the next page, or the list itself where it couldn't be read. */
    button: unread ? <Unread /> : further,
    unread,
    whole: !unread && whole,
  };
};
