import type { HomePreferences } from "@grasp-os/shared/home-brief";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { Icon, SlidersHorizontalIcon, UndoIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createContext, use } from "react";

import { useCoreAction } from "../use-core-action.ts";
import { listStyles } from "./home-list-styles.ts";

// Tuning Home: the pill under the list that opens its preferences
// (home-preferences-dialog.tsx), and, over the cards, what was just
// changed (a rule a card's "Not useful" added, preferences saved) with the
// way back: Undo for the rule just added, and Open preferences. What the
// person chose is core's (`home.savePreferences`), read again with Home.

/** What was just changed of Home's preferences, while it is said. */
export type Tuned =
  | { kind: "muted"; rule: string; preferences: HomePreferences }
  | { kind: "saved" }
  | { kind: "failed"; reason: string };

/** What a part of Home tunes it with. */
export interface HomeTune {
  /** Opens Home's preferences. */
  open: () => void;
  /** A card's "Leave out similar" added `rule`; `preferences` now hold it. */
  muted: (rule: string, preferences: HomePreferences) => void;
  /** Saving or rating didn't go through, for `reason`. */
  failed: (reason: string) => void;
}

export const HomeTuneContext = createContext<HomeTune | null>(null);

/** How a part of Home tunes it; only inside Home. */
export const useHomeTune = (): HomeTune => {
  const tune = use(HomeTuneContext);
  if (tune === null) {
    throw new Error("useHomeTune must be used within Home.");
  }
  return tune;
};

const styles = stylex.create({
  // What was changed, and its buttons, wrapping where narrow.
  status: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["1"],
    rowGap: space["2"],
  },
  grow: { flexGrow: 1, minWidth: 0 },
  problem: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
});

/** Home's button for its preferences, a pill under the list beside Show all. */
export const TuneButton = () => {
  const { t } = useLingui();
  const tune = useHomeTune();
  return (
    <button
      aria-haspopup="dialog"
      onClick={() => {
        tune.open();
      }}
      type="button"
      {...stylex.props(listStyles.pill, focusRing)}
    >
      <Icon icon={SlidersHorizontalIcon} />
      {t({ message: "Tune Home", context: "opens Home's preferences" })}
    </button>
  );
};

/**
 * Over the cards, what was just changed of Home's preferences, and the
 * ways back. Nothing while nothing was.
 */
export const TuneStatus = ({
  tuned,
  onUndone,
}: {
  tuned: Tuned | null;
  /** It was taken back: nothing is to be said. */
  onUndone: () => void;
}) => {
  const { t } = useLingui();
  const tune = useHomeTune();
  const { busy, run } = useCoreAction();
  if (tuned === null) {
    return null;
  }
  if (tuned.kind === "failed") {
    return (
      <p role="alert" {...stylex.props(styles.problem)}>
        {tuned.reason}
      </p>
    );
  }
  const undo = async (rule: string, preferences: HomePreferences) => {
    const saved = await run(
      async (session) =>
        await session.home.savePreferences({
          ...preferences,
          muteRules: preferences.muteRules.filter((each) => each !== rule),
        }),
      tune.failed
    );
    if (saved !== undefined) {
      onUndone();
    }
  };
  const { rule } = tuned.kind === "muted" ? tuned : { rule: "" };
  return (
    <output {...stylex.props(styles.status)}>
      <span {...stylex.props(styles.grow)}>
        <Text as="span" color="muted" size="sm">
          {tuned.kind === "muted"
            ? t`Grasp leaves out “${rule}” from now on.`
            : t`Your Home preferences are saved.`}
        </Text>
      </span>
      {tuned.kind === "muted" ? (
        <Button
          disabled={busy}
          onClick={() => {
            void undo(tuned.rule, tuned.preferences);
          }}
          size="sm"
          variant="ghost"
        >
          <Icon icon={UndoIcon} />
          {t({ message: "Undo", context: "takes back a rule just added" })}
        </Button>
      ) : null}
      <Button
        onClick={() => {
          tune.open();
        }}
        size="sm"
        variant="ghost"
      >
        {t`Open preferences`}
      </Button>
    </output>
  );
};
