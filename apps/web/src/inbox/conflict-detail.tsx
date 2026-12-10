import type {
  BrainMemoryOutcome,
  BrainMemoryShown,
} from "@grasp-os/shared/brain-memories";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Text } from "@grasp-os/ui/components/text";
import { ArrowUpRightIcon, CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRingText } from "@grasp-os/ui/lib/styles";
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
import { useRouter } from "@tanstack/react-router";
import { useId, useState } from "react";

import { PauseNote, useArmed } from "../answer-pause.tsx";
import {
  MemoryOrigin,
  MetaLine,
  useAttributeLabel,
} from "../brain/memory-words.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { changeFailureText } from "../core-dropped-error.ts";
import { formatDate } from "../format.ts";
import { useCore } from "../use-core.ts";
import { kindLabel, kindMark } from "./inbox-kind.tsx";
import type { Frame } from "./item-detail.tsx";
import type { InboxSource } from "./items.ts";
import { TargetLink } from "./target-link.tsx";

// A fact sources disagree on, in the inbox: what each side says, where it
// came from and when, each with Keep this one, which the Brain confirms
// over the others. Once it is through the inbox reads again, and the
// settled fact leaves; one the Brain finds settled or changed already
// stays, with why, until the person moves on. Its whole document is a
// link away, on the Memories page.

const styles = stylex.create({
  marks: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
    paddingBlockStart: space["2"],
  },
  body: { display: "flex", flexDirection: "column", gap: space["4"] },
  sides: {
    display: "flex",
    flexDirection: "column",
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
export const ConflictDetail = ({
  frame,
  source,
}: {
  frame: Frame;
  source: Extract<InboxSource, { type: "conflict" }>;
}) => {
  const { t, i18n } = useLingui();
  const core = useCore();
  const router = useRouter();
  const titleId = useId();
  const pauseId = useId();
  const attributeLabel = useAttributeLabel();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [armed] = useArmed(frame.arriving);
  const { item } = frame;
  const { fact } = source;
  const off = busy || !armed || frame.gone;
  // The pause after an answer, said to a screen reader on each side.
  const paused = !armed && !busy && !frame.gone;
  const onKeep = async (side: BrainMemoryShown): Promise<void> => {
    setBusy(true);
    setFailure(undefined);
    const kept = await keep(core, side);
    const { statement } = side;
    if (kept.state === "done") {
      frame.onSaid(t`Kept: ${statement}`);
    } else {
      setFailure(
        kept.state === "nothing"
          ? t`This was settled or changed elsewhere. Look at it again in Memories.`
          : kept.message
      );
      frame.onRefused();
    }
    // `sync` waits for the read, so the sides stay off until the item goes.
    await router.invalidate({ sync: true });
    setBusy(false);
    frame.onLanded();
  };
  return (
    <Card asChild size="sm">
      <article aria-labelledby={titleId}>
        <CardHeader>
          {/* Where focus lands once an answer is through or refused. */}
          <span
            data-item-heading
            id={titleId}
            tabIndex={-1}
            {...stylex.props(focusRingText)}
          >
            <CardTitle level={2}>{item.title}</CardTitle>
          </span>
          <span {...stylex.props(styles.marks)}>
            <Badge icon={kindMark[item.kind]} size="sm">
              {i18n._(kindLabel[item.kind])}
            </Badge>
            <Badge size="sm" variant="secondary">
              {attributeLabel(fact.attribute)}
            </Badge>
          </span>
          <CardDescription>
            {t`Sources say different things. Pick the one Grasp should keep.`}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div {...stylex.props(styles.body)}>
            <ul
              aria-label={t`What each source says`}
              {...stylex.props(styles.sides)}
            >
              {fact.sides.map((side) => (
                <Side
                  key={`${side.store}:${side.id}`}
                  off={off}
                  onKeep={() => {
                    void onKeep(side);
                  }}
                  pausedBy={paused ? pauseId : undefined}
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
            {paused ? <PauseNote id={pauseId} /> : null}
            {failure === undefined ? null : (
              <Alert variant="destructive">
                <AlertDescription>{failure}</AlertDescription>
              </Alert>
            )}
          </div>
        </CardContent>
        {item.about === undefined ? null : (
          <CardFooter justify="end">
            <Button asChild size="sm" variant="ghost">
              <TargetLink destination={item.about}>
                {t`Open in Memories`}
                <Icon icon={ArrowUpRightIcon} />
              </TargetLink>
            </Button>
          </CardFooter>
        )}
      </article>
    </Card>
  );
};
