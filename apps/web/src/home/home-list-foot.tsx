import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { ChevronDownIcon, ClockIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatDateTime } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { CollapsibleSection } from "./collapsible-section.tsx";
import type { HomeItem } from "./home-items.ts";
import { HomeSourceBadge } from "./home-source-badge.tsx";

// Under Home's list, on one row: Show all, while more wait than the list
// shows at first, and Later (N), while something is put off until later;
// pressed, what waits for later unfolds under the row, each with when it
// comes back and Bring back, which puts it back among what waits now.

const styles = stylex.create({
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  later: { display: "flex", flexDirection: "column", gap: space["2"] },
});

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
    const back = await run(async (session) => {
      await session.waiting.reopen({ itemId: item.id });
      return true;
    });
    if (back === true) {
      await onBack(item);
    }
  };
  return (
    <div {...stylex.props(styles.later)}>
      <ItemGroup aria-label={t`For later`}>
        {items.map((item) => {
          const { title, state } = item;
          const back =
            state?.status === "snoozed"
              ? formatDateTime(state.snoozeUntil)
              : "";
          return (
            <Item key={item.id} size="sm">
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
          );
        })}
      </ItemGroup>
      {failure === undefined ? null : (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
    </div>
  );
};

/** The row under the list: Show all, then Later (N), and what waits for later under it. */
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
      <div {...stylex.props(styles.foot)}>
        {more === 0 ? null : (
          <Button
            aria-expanded={all}
            onClick={onAll}
            size="sm"
            variant="outline"
          >
            {all ? t`Show less` : t`Show all`}
            <Icon icon={ChevronDownIcon} />
          </Button>
        )}
        {count === 0 ? null : (
          <Button
            aria-expanded={open}
            onClick={() => {
              setOpen(!open);
            }}
            size="sm"
            variant="outline"
          >
            <Icon icon={ClockIcon} />
            {t({
              message: `Later (${count})`,
              context: "how many cards on Home are put off until later",
            })}
          </Button>
        )}
      </div>
      <CollapsibleSection open={open}>
        <LaterList items={later} onBack={onBack} />
      </CollapsibleSection>
    </>
  );
};
