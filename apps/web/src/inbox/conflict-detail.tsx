import type {
  BrainMemoryOutcome,
  BrainMemoryShown,
} from "@grasp-os/shared/brain-memories";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowUpRightIcon, CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import {
  MemoryOrigin,
  MetaLine,
  useAttributeLabel,
} from "../brain/memory-words.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import { formatDate } from "../format.ts";
import type { ConflictHomeItem } from "../home/home-items.ts";
import { useCore } from "../use-core.ts";
import { TargetLink } from "./target-link.tsx";

// A fact sources disagree on, in the inbox: what each side says, where it
// came from and when, each with Keep this one, which the Brain confirms
// over the others. Once it is through the inbox reads again, and the
// settled fact leaves; one the Brain finds settled or changed already
// stays, with why, until the person moves on. Its whole document is a
// link away, on the Memories page.

/** Wide enough for two sides side by side. */
const SIDE_BY_SIDE = "@container (width >= 40rem)";

const styles = stylex.create({
  marks: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
    paddingBlockStart: space["2"],
  },
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    containerType: "inline-size",
  },
  // The sides one under another, side by side where the body has room for
  // two at a reading measure each: as many to a row as keep that measure.
  sides: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [SIDE_BY_SIDE]: "repeat(auto-fit, minmax(18rem, 1fr))",
    },
    gap: space["3"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // One side: a calm surface of its own, a hairline round it.
  side: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    padding: space["4"],
    backgroundColor: {
      default: colors.card,
      ":hover": { default: colors.card, [media.hover]: colors.muted },
    },
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  words: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  quote: {
    paddingInlineStart: space["3"],
    borderInlineStartWidth: 2,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  keep: {
    display: "flex",
    justifyContent: "flex-end",
    marginBlockStart: "auto",
    paddingBlockStart: space["1"],
  },
});

/** What came of keeping a side: through, settled or changed already, or refused with why. */
type Kept =
  | { state: "done" }
  | { state: "nothing" }
  | { state: "refused"; message: string };

/**
 * Confirms `side` over the others. Outside the component, as the React
 * Compiler can't compile `try`.
 */
const keep = async (
  core: Pick<CoreConnection, "withSession">,
  side: BrainMemoryShown
): Promise<Kept> => {
  try {
    const outcome: BrainMemoryOutcome = await core.withSession(
      async (session) =>
        await session.brainMemories.confirm({
          store: side.store,
          memory: side.id,
        })
    );
    return outcome === "nothing" ? { state: "nothing" } : { state: "done" };
  } catch (error) {
    return { state: "refused", message: changeFailureText(error) };
  }
};

/** One side: what it says, what its source said, where from and when, and Keep this one. */
const Side = ({
  side,
  off,
  pausedBy,
  onKeep,
}: {
  side: BrainMemoryShown;
  off: boolean;
  pausedBy: string | undefined;
  onKeep: () => void;
}) => {
  const { t } = useLingui();
  const { statement, quote } = side;
  const learned = formatDate(side.learnedAt);
  return (
    <li {...stylex.props(styles.side)}>
      <Text>
        <span {...stylex.props(styles.words)}>{statement}</span>
      </Text>
      {quote === null || quote === statement ? null : (
        <span {...stylex.props(styles.quote)}>
          <Text color="secondary" size="sm">
            <span {...stylex.props(styles.words)}>
              <Trans>“{quote}”</Trans>
            </span>
          </Text>
        </span>
      )}
      <MetaLine
        facts={[
          <MemoryOrigin key="origin" memory={side} />,
          <Trans key="when">Learned {learned}</Trans>,
        ]}
      />
      <span {...stylex.props(styles.keep)}>
        <Button
          aria-describedby={pausedBy}
          aria-label={t`Keep this one: ${statement}`}
          disabled={off}
          focusableWhenDisabled={pausedBy !== undefined}
          onClick={onKeep}
          size="sm"
          type="button"
          variant="outline"
        >
          <Icon icon={CheckIcon} />
          {t`Keep this one`}
        </Button>
      </span>
    </li>
  );
};

/** A fact sources disagree on, settled here by keeping one of its sides. */
export const ConflictBody = ({
  subject,
  busy: held,
  onSettled,
  onChangedElsewhere,
  onOpen,
}: {
  subject: ConflictHomeItem;
  busy: boolean;
  onSettled: (said: string) => void;
  /** Settled or changed elsewhere, so nothing was kept: Home reads what waits again, its count with it. */
  onChangedElsewhere: (said: string) => void;
  /**
   * On the Memories page itself: opens what it is about beside it, its
   * foot saying so in place of the link to that page; null where that is
   * open already, and the foot says nothing.
   */
  onOpen?: (() => void) | null;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const attributeLabel = useAttributeLabel();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const { fact } = subject;
  const off = busy || held;
  const onKeep = async (side: BrainMemoryShown): Promise<void> => {
    setBusy(true);
    setFailure(undefined);
    const kept = await keep(core, side);
    const { statement } = side;
    if (kept.state === "done") {
      onSettled(t`Kept: ${statement}`);
    } else if (kept.state === "nothing") {
      // On the Memories page itself, nothing to look at elsewhere.
      const elsewhere =
        onOpen === undefined
          ? t`This was settled or changed elsewhere. Look at it again in Memories.`
          : t`This was settled or changed elsewhere.`;
      // On the Memories page, the page says it (To check's line, the
      // panel's); elsewhere, this card does, as well as telling its owner.
      if (onOpen === undefined) {
        setFailure(elsewhere);
      }
      onChangedElsewhere(elsewhere);
    } else {
      setFailure(kept.message);
    }
    setBusy(false);
  };
  return (
    <div {...stylex.props(styles.body)}>
      <span {...stylex.props(styles.marks)}>
        <Badge size="sm" variant="secondary">
          {attributeLabel(fact.attribute)}
        </Badge>
        <Text color="muted" size="sm">
          {t`Sources say different things. Pick the one Grasp should keep.`}
        </Text>
      </span>
      <ul aria-label={t`What each source says`} {...stylex.props(styles.sides)}>
        {fact.sides.map((side) => (
          <Side
            key={`${side.store}:${side.id}`}
            off={off}
            onKeep={() => {
              void onKeep(side);
            }}
            pausedBy={undefined}
            side={side}
          />
        ))}
      </ul>
      {fact.more ? (
        <Text color="muted" size="sm">
          <Trans>
            More sources say something else. Memories shows them all.
          </Trans>
        </Text>
      ) : null}
      {failure === undefined ? null : (
        <Alert variant="destructive">
          <AlertDescription>{failure}</AlertDescription>
        </Alert>
      )}
      {onOpen === null ? null : (
        <span {...stylex.props(styles.keep)}>
          {onOpen === undefined ? (
            <Button asChild size="sm" variant="ghost">
              <TargetLink
                destination={{ kind: "memory", entity: fact.about.entity }}
              >
                {t`Open in Memories`}
                <Icon icon={ArrowUpRightIcon} />
              </TargetLink>
            </Button>
          ) : (
            <Button onClick={onOpen} size="sm" type="button" variant="ghost">
              {t`See everything it holds`}
            </Button>
          )}
        </span>
      )}
    </div>
  );
};
