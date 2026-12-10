import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { BellIcon, ChevronDownIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import type { Session } from "../core.ts";
import { formatDateTime } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { arrival, CollapsibleSection } from "./collapsible-section.tsx";
import type { HomeItem } from "./home-items.ts";
import { listStyles } from "./home-list-styles.ts";
import { HomeSourceBadge } from "./home-source-badge.tsx";

// Under Home's list, on one row on the greeting's line, one quiet pill
// each: Show all, while more wait than the list shows at first; and what
// waits for later ("2 later"), while something is put off. Pressed,
// what waits for later unfolds under the row, each with when it comes
// back and Bring back, which puts it back among what waits now.

/** Puts `item` back among what waits: its brief's own call for a notice of the brief. */
const bringBackCall = (item: HomeItem) => async (session: Session) => {
  const { subject } = item;
  await (subject.kind === "briefNotice"
    ? session.home.reopen({ cardId: subject.card.id })
    : session.waiting.reopen({ itemId: item.id }));
  return true;
};

/** What waits for later, each with Bring back. */
const LaterList = ({
  items,
  onBack,
}: {
  items: readonly HomeItem[];
  onBack: (item: HomeItem) => Promise<void>;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const bringBack = async (item: HomeItem) => {
    if ((await run(bringBackCall(item))) === true) {
      await onBack(item);
    }
  };
  return (
    <>
      <ul
        aria-label={t`For later`}
        {...stylex.props(listStyles.list, listStyles.listOutset)}
      >
        {items.map((item) => {
          const { title, state } = item;
          const back =
            state?.status === "snoozed"
              ? formatDateTime(state.snoozeUntil)
              : "";
          return (
            <li key={item.id}>
              <Item size="sm">
                <ItemMedia>
                  <HomeSourceBadge source={item.source} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{title}</ItemTitle>
                  <ItemDescription>{t`Back at ${back}`}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Button
                    aria-label={t`Bring back: ${title}`}
                    disabled={busy}
                    onClick={() => {
                      void bringBack(item);
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    {t({
                      message: "Bring back",
                      context: "puts a card off until later back on Home",
                    })}
                  </Button>
                </ItemActions>
              </Item>
            </li>
          );
        })}
      </ul>
      {failure === undefined ? null : (
        <p role="alert" {...stylex.props(listStyles.failure)}>
          {failure}
        </p>
      )}
    </>
  );
};

/** The row under the list: Show all and what waits for later; none without either. */
export const HomeListFoot = ({
  more,
  all,
  onAll,
  later,
  onBack,
}: {
  /** Rows folded under Show all; none, no Show all. */
  more: number;
  all: boolean;
  onAll: () => void;
  /** What waits for later, the soonest back first. */
  later: readonly HomeItem[];
  /** One was brought back: Home reads again. */
  onBack: (item: HomeItem) => Promise<void>;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  const count = later.length;
  // The last one brought back closes it, so the next one put off starts closed.
  if (count === 0 && open) {
    setOpen(false);
  }
  if (more === 0 && count === 0) {
    return null;
  }
  return (
    <>
      <div {...stylex.props(listStyles.listFoot)}>
        {more === 0 ? null : (
          <button
            aria-expanded={all}
            onClick={onAll}
            type="button"
            {...stylex.props(listStyles.pill, focusRing)}
          >
            {all ? t`Show less` : t`Show all`}
            <span
              {...stylex.props(listStyles.chevron, all && listStyles.turned)}
            >
              <Icon icon={ChevronDownIcon} />
            </span>
          </button>
        )}
        {count === 0 ? null : (
          <button
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
            }}
            type="button"
            {...stylex.props(listStyles.pill, arrival.fade, focusRing)}
          >
            <Icon icon={BellIcon} />
            {plural(count, { one: "# later", other: "# later" })}
            <span
              {...stylex.props(listStyles.chevron, open && listStyles.turned)}
            >
              <Icon icon={ChevronDownIcon} />
            </span>
          </button>
        )}
      </div>
      <CollapsibleSection open={open} style={listStyles.laterList}>
        <LaterList items={later} onBack={onBack} />
      </CollapsibleSection>
    </>
  );
};
