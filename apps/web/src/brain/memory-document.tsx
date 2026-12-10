import type {
  BrainEntityListed,
  BrainEntityRef,
  BrainMemoryAttribute,
  BrainMemoryShown,
  BrainStoreCursor,
} from "@grasp-os/shared/brain-memories";
import {
  brainCorrectionMaxLength,
  brainMemoryStatementMaxLength,
} from "@grasp-os/shared/brain-memories";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Heading } from "@grasp-os/ui/components/heading";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  Icon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  ShareIcon,
  TrashIcon,
  TriangleAlertIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { ErrorText } from "../error-text.tsx";
import { formatDate } from "../format.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { useAsk, usePaged } from "./memories-asks.ts";
import { ShowMore } from "./memories-show-more.tsx";
import { memoryLineMarker } from "./memory-line.stylex.ts";
import {
  isShareable,
  sayChanged,
  shareFor,
  TakeBackButton,
} from "./memory-share.tsx";
import {
  EntityName,
  entityIcon,
  memoryCount,
  MemoryOrigin,
  MetaLine,
  useAttributeLabel,
  useKindName,
  useOnlyYou,
} from "./memory-words.tsx";

// One entity's memories as a document (Memories, iteration 1): what the
// Brain holds about it now, a sentence each, whose date shows beside it
// under the pointer or focus. A sentence opens a footnote under it, one
// at a time: what the source said, where it came from, and what the
// person can do (correct it in place, share it, take it back, forget
// it). Facts sources disagree on and nobody settled come first, each
// side a click from being the one that is right. Under them a line to
// add something of their own, and the history, closed, while there is
// any. Texts are shown as text, never markup.

const ring = `${size.ringWidth} solid ${colors.ring}`;
const hairline = `1px solid ${colors.border}`;
const softRule = `1px solid color-mix(in oklab, ${colors.border} 70%, transparent)`;
const warmEdge = `1px solid color-mix(in oklab, ${colors.warning} 32%, ${colors.border})`;

const styles = stylex.create({
  // An editorial reading measure, in the page column's middle.
  page: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    width: "100%",
    maxWidth: "48rem",
    marginInline: "auto",
    paddingBlockEnd: space["12"],
  },
  head: {
    display: "flex",
    flexDirection: "column",
    gap: space["5"],
    paddingBlockEnd: space["6"],
    borderBlockEnd: softRule,
  },
  back: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    alignSelf: "flex-start",
    color: {
      default: colors.mutedForeground,
      ":hover": {
        default: colors.mutedForeground,
        [media.hover]: colors.foreground,
      },
    },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    textDecorationLine: "none",
    borderRadius: radius.sm,
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: size.ringOffset,
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // The entity: its tile beside its name, what it is and how much under it.
  hero: { display: "flex", alignItems: "flex-start", gap: space["4"] },
  title: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    flexGrow: 1,
    minWidth: 0,
  },
  heroMark: { flexShrink: 0, alignSelf: "center" },
  lines: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  // The current memories: one paper card, a hairline between its lines.
  paper: {
    overflow: "clip",
    backgroundColor: colors.card,
    border: hairline,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    boxShadow: shadow.sm,
  },
  // The history: the same paper, quieter.
  faded: {
    backgroundColor: `color-mix(in oklab, ${colors.muted} 30%, ${colors.card})`,
    boxShadow: "none",
    opacity: 0.85,
  },
  divided: { borderBlockStart: { default: hairline, ":first-child": "none" } },
  // A fact sources disagree on: a calm, warm card of its sides.
  dispute: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    padding: space["5"],
    backgroundColor: `color-mix(in oklab, ${colors.warning} 6%, ${colors.card})`,
    border: warmEdge,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
  },
  disputeHead: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  warm: { display: "inline-flex", color: colors.warning },
  sides: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // One side: its own paper card.
  side: {
    overflow: "clip",
    backgroundColor: colors.card,
    border: hairline,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    boxShadow: shadow.sm,
  },
  sideFoot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderBlockStart: softRule,
  },
  // A sentence, as a button that opens its footnote: the words read as
  // the page's, its date and a chevron at the end of the line.
  sentence: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["4"],
    width: "100%",
    margin: 0,
    paddingBlock: space["4"],
    paddingInline: space["5"],
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": {
        default: "transparent",
        [media.hover]: `color-mix(in oklab, ${colors.muted} 50%, transparent)`,
      },
      ":is([aria-expanded='true'])": `color-mix(in oklab, ${colors.muted} 35%, transparent)`,
    },
    color: colors.foreground,
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  sideSentence: { paddingInline: space["4"] },
  words: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    minWidth: 0,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    lineHeight: 1.55,
  },
  // The date and the chevron beside a sentence: quiet, brighter under the
  // pointer or while open, never hidden.
  aside: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    flexShrink: 0,
    opacity: {
      default: 0.72,
      [stylex.when.ancestor(":hover", memoryLineMarker)]: 1,
      [stylex.when.ancestor(":has(:focus-visible)", memoryLineMarker)]: 1,
      [stylex.when.ancestor("[aria-expanded='true']")]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  chevron: {
    display: "inline-flex",
    alignSelf: "center",
    color: colors.mutedForeground,
    transform: {
      default: "none",
      [stylex.when.ancestor("[aria-expanded='true']")]: "rotate(180deg)",
    },
    transitionProperty: "transform",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // The footnote: recessed under its sentence.
  footnote: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space["5"],
    backgroundColor: `color-mix(in oklab, ${colors.muted} 42%, transparent)`,
    borderBlockStart: softRule,
  },
  sideFootnote: { paddingInline: space["4"] },
  quote: {
    paddingInlineStart: space["3"],
    borderInlineStart: `2px solid ${colors.border}`,
  },
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  form: { display: "flex", flexDirection: "column", gap: space["2"] },
  // A correction, framed in the footnote it corrects.
  correcting: {
    padding: space["3"],
    backgroundColor: colors.card,
    border: hairline,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  plain: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" },
  note: { display: "block" },
  // A memory just forgotten, with Undo at its end.
  forgotten: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
    paddingBlock: space["2"],
    paddingInline: space["4"],
    backgroundColor: colors.muted,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  forgottenList: { gap: space["2"] },
  // The history, under a rule of its own.
  history: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlockStart: space["6"],
    borderBlockStart: softRule,
  },
  historyTrigger: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
  },
});

/** A memory's key, for React, for `usePaged`, and for the open footnote. */
export const memoryKeyOf = ({ store, id }: BrainMemoryShown): string =>
  `${store}:${id}`;

/** What a memory that changed, or that the person may no longer read, says. */
const useChangedText = (): string => {
  const { t } = useLingui();
  return t`This memory has changed or is no longer yours to read. Look at it again first.`;
};

/** Settles a fact sources disagree on: confirms `memory` over the sides that say otherwise. */
const ConfirmButton = ({
  memory,
  read,
  onConfirmed,
}: {
  memory: BrainMemoryShown;
  /** The read of the page it is on: a failure shows until the next. */
  read: number;
  onConfirmed: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, ask } = useAsk(
    `confirm#${memoryKeyOf(memory)}`,
    `${read}`
  );
  const changedText = useChangedText();
  const { statement } = memory;
  return (
    <>
      <Button
        aria-label={t`Say this one is right: ${statement}`}
        disabled={busy}
        onClick={() => {
          void ask(
            async (memories) =>
              await memories.confirm({
                store: memory.store,
                memory: memory.id,
              }),
            (outcome) => {
              if (outcome === "nothing") {
                sayChanged(changedText);
              }
              // Read again on either answer: what stands now shows.
              onConfirmed();
            }
          );
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        <Icon icon={CheckIcon} />
        {t`This one is right`}
      </Button>
      <ErrorText>{failure}</ErrorText>
    </>
  );
};

/**
 * Says `memory` is wrong, in place, with what is right: the person's own
 * word, theirs alone, confirmed. Enter saves, Escape puts it back. One
 * opening is one correction, its id the opening's, so a retry saves it
 * once; new words after a failure are a new one.
 */
const CorrectInline = ({
  memory,
  onCancel,
  onCorrected,
}: {
  memory: BrainMemoryShown;
  onCancel: () => void;
  onCorrected: () => void;
}) => {
  const { t } = useLingui();
  const [right, setRight] = useState("");
  const [change, setChange] = useState(() => crypto.randomUUID());
  // The text of a save that failed: new words after it are a new
  // correction, with a new id, while the same words retry the same one.
  const [tried, setTried] = useState<string>();
  const { busy, failure, ask } = useAsk(`correct#${change}`);
  const changedText = useChangedText();
  const hint = useId();
  const ready = right.trim() !== "";
  const correct = async (): Promise<void> => {
    const words = right.trim();
    setTried(right);
    await ask(
      async (memories) =>
        await memories.correct({
          wrong: {
            store: memory.store,
            entity: memory.about,
            memory: memory.id,
          },
          right: words,
          change,
        }),
      (saved) => {
        setTried(undefined);
        // Not theirs to correct now: say so, and read the page again so
        // it shows what stands (their own earlier save of this one too).
        if (saved === null) {
          sayChanged(changedText);
        }
        onCorrected();
      }
    );
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) {
          void correct();
        }
      }}
      {...stylex.props(styles.form, styles.correcting)}
    >
      <Textarea
        aria-describedby={hint}
        aria-label={t`What is right`}
        autoFocus
        disabled={busy}
        maxLength={brainCorrectionMaxLength}
        onKeyDown={(event) => {
          if (event.key === "Escape" && !busy) {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
        onValueChange={(typed) => {
          if (tried !== undefined && typed !== tried) {
            setChange(crypto.randomUUID());
            setTried(undefined);
          }
          setRight(typed);
        }}
        placeholder={memory.statement}
        rows={2}
        submitShortcut="enter"
        value={right}
      />
      <Text as="span" color="muted" id={hint} size="xs">
        <Trans>
          Kept as your own word, for you alone. Enter saves, Escape cancels.
        </Trans>
      </Text>
      <ErrorText>{failure}</ErrorText>
      <span {...stylex.props(styles.row)}>
        <Button disabled={!ready || busy} size="sm" type="submit">
          {t`Save the correction`}
        </Button>
        <Button
          disabled={busy}
          onClick={onCancel}
          size="sm"
          type="button"
          variant="ghost"
        >
          {t`Cancel`}
        </Button>
      </span>
    </form>
  );
};

/** What a forgotten memory needs to be saved again as it was. */
export interface Forgotten {
  memory: BrainMemoryShown;
  /** The id saving it again takes, so a retry saves it once. */
  change: string;
}

/**
 * Forgets `memory`, one of the person's own word: it stops being current
 * and stays as history, and the page offers it back (`onForgotten`).
 */
const ForgetButton = ({
  memory,
  read,
  onForgotten,
  onUnchanged,
}: {
  memory: BrainMemoryShown;
  read: number;
  onForgotten: (forgotten: Forgotten) => void;
  /** Reads the page again when there was nothing to forget. */
  onUnchanged: () => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, ask } = useAsk(
    `forget#${memoryKeyOf(memory)}`,
    `${read}`
  );
  const changedText = useChangedText();
  const { statement } = memory;
  return (
    <>
      <Button
        aria-label={t`Forget: ${statement}`}
        disabled={busy}
        onClick={() => {
          void ask(
            async (memories) => await memories.forget(memory.id),
            (outcome) => {
              if (outcome === "nothing") {
                // Nothing forgotten, so nothing to undo: what stands shows.
                sayChanged(changedText);
                onUnchanged();
              } else {
                onForgotten({ memory, change: crypto.randomUUID() });
              }
            }
          );
        }}
        size="sm"
        type="button"
        variant="ghost"
      >
        <Icon icon={TrashIcon} />
        {t`Forget`}
      </Button>
      <ErrorText>{failure}</ErrorText>
    </>
  );
};

/**
 * One forgotten memory, and Undo: saved again as it was, in the person's
 * own word, about the entity of the page.
 */
const ForgottenLine = ({
  forgotten: { memory, change },
  about,
  onUndone,
}: {
  forgotten: Forgotten;
  about: BrainEntityRef;
  onUndone: (saved: boolean) => void;
}) => {
  const { t } = useLingui();
  const { busy, failure, ask } = useAsk(`undo#${change}`);
  const { statement } = memory;
  return (
    <li {...stylex.props(styles.forgotten)}>
      <Text as="span" color="muted" size="sm">
        <Trans>Forgotten: {statement}</Trans>
      </Text>
      <Button
        aria-label={t`Undo forgetting: ${statement}`}
        disabled={busy}
        onClick={() => {
          void ask(
            async (memories) =>
              await memories.remember({
                about,
                statement: memory.statement,
                type: memory.type,
                change,
                ...(memory.attribute === null
                  ? {}
                  : { attribute: memory.attribute }),
                ...(memory.value === null ? {} : { value: memory.value }),
              }),
            (saved) => {
              if (saved === null) {
                sayChanged(
                  t`This can no longer be saved again here. Add it again from what you know.`
                );
              }
              onUndone(saved !== null);
            }
          );
        }}
        size="sm"
        type="button"
        variant="ghost"
      >
        <Icon icon={UndoIcon} />
        {t`Undo`}
      </Button>
      <ErrorText>{failure}</ErrorText>
    </li>
  );
};

/** When a memory was learned, until when it holds, or since when it no longer does. */
const MemoryWhen = ({ memory }: { memory: BrainMemoryShown }) => {
  if (memory.endedAt !== null) {
    const ended = formatDate(memory.endedAt);
    return <Trans>No longer held since {ended}</Trans>;
  }
  if (memory.validUntil !== null) {
    const until = formatDate(memory.validUntil);
    return <Trans>True until {until}</Trans>;
  }
  const learned = formatDate(memory.learnedAt);
  return <Trans>Learned {learned}</Trans>;
};

/**
 * A memory's facts, for its footnote: where it came from, what it is
 * filed under with what it holds (its value, or the entity a relation
 * names), whose it is, and a confirmation where one settled a
 * disagreement (a saved memory is otherwise taken as correct).
 */
const useMemoryFacts = (memory: BrainMemoryShown): ReactNode[] => {
  const { t } = useLingui();
  const attributeLabel = useAttributeLabel();
  const onlyYou = useOnlyYou();
  const { statement, attribute, object, value, confirmed } = memory;
  const holds = object === null ? value : (object.name ?? null);
  const label = attribute === null ? null : attributeLabel(attribute);
  // The value shows unless it is the statement, shown above.
  const held = holds === null || holds === statement ? null : holds;
  let filed: string | null = label;
  if (label !== null && held !== null) {
    filed = t({
      message: `${label}: ${held}`,
      comment: "what a memory is filed under, and the value it holds",
    });
  } else if (held !== null) {
    filed = t`Value: ${held}`;
  }
  let settledBy: string | null = null;
  if (memory.endedAt === null && memory.contested && confirmed !== null) {
    settledBy = confirmed.byYou ? t`Confirmed by you` : t`Confirmed`;
  }
  return [
    <MemoryOrigin key="origin" memory={memory} />,
    ...(filed === null ? [] : [filed]),
    ...(memory.store === "own" ? [onlyYou] : []),
    ...(settledBy === null ? [] : [settledBy]),
  ];
};

/**
 * What the person can do about a current memory, in its footnote:
 * correct it, share it, take back what they shared, forget their own.
 */
const LineActions = ({
  memory,
  read,
  onCorrect,
  onChanged,
  onShare,
  onForgotten,
}: {
  memory: BrainMemoryShown;
  read: number;
  onCorrect: () => void;
  onChanged: () => void;
  onShare: ((memory: BrainMemoryShown) => void) | undefined;
  onForgotten: (forgotten: Forgotten) => void;
}) => {
  const { t } = useLingui();
  const { statement, object } = memory;
  return (
    <span {...stylex.props(styles.row)}>
      {/* A relation names another entity, which the person's own word
          can't: core would keep it under no attribute, beside the
          relation, so it isn't offered there. */}
      {object === null ? (
        <Button
          aria-label={t`Correct: ${statement}`}
          onClick={onCorrect}
          size="sm"
          type="button"
          variant="outline"
        >
          <Icon icon={PencilIcon} />
          {t`Correct`}
        </Button>
      ) : null}
      {onShare !== undefined && isShareable(memory) ? (
        <Button
          aria-label={t`Share with others: ${statement}`}
          onClick={() => {
            onShare(memory);
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          <Icon icon={ShareIcon} />
          {t`Share…`}
        </Button>
      ) : null}
      {memory.store === "shared" && memory.yours ? (
        <TakeBackButton
          id={memory.id}
          onTakenBack={onChanged}
          read={read}
          statement={statement}
        />
      ) : null}
      {/* Saved again on Undo as it was: a relation can't be. */}
      {memory.store === "own" && object === null ? (
        <ForgetButton
          memory={memory}
          onForgotten={onForgotten}
          onUnchanged={onChanged}
          read={read}
        />
      ) : null}
    </span>
  );
};

/**
 * One memory, a sentence that opens its footnote: what the source said,
 * where it came from, its marks, and what the person can do. A side of a
 * fact nobody settled offers to be the one that is right beside it.
 */
const MemoryLine = ({
  memory,
  open,
  onOpenChange,
  read,
  onSettled,
  onChanged,
  onShare,
  onForgotten,
}: {
  memory: BrainMemoryShown;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The read of the page it is on. */
  read: number;
  /**
   * Settles the fact `memory` is a side of, when nobody did: the page
   * reads it again, and the question goes.
   */
  onSettled: (() => void) | undefined;
  onChanged: () => void;
  /** Opens the share of `memory`: where what it is about is named. */
  onShare: ((memory: BrainMemoryShown) => void) | undefined;
  onForgotten: (forgotten: Forgotten) => void;
}) => {
  const [correcting, setCorrecting] = useState(false);
  const facts = useMemoryFacts(memory);
  const { statement, quote } = memory;
  const current = memory.endedAt === null;
  // A side of a fact nobody settled: its own card, its origin and date
  // under its words so the sides compare before either is opened.
  const side = onSettled !== undefined;
  return (
    <li
      {...stylex.props(memoryLineMarker, side ? styles.side : styles.divided)}
    >
      <Collapsible
        onOpenChange={(next) => {
          if (!next) {
            setCorrecting(false);
          }
          onOpenChange(next);
        }}
        open={open}
        variant="plain"
      >
        <CollapsibleTrigger asChild>
          <button
            type="button"
            {...stylex.props(
              stylex.defaultMarker(),
              styles.sentence,
              side && styles.sideSentence
            )}
          >
            <span {...stylex.props(styles.words)}>
              <Text as="span">{statement}</Text>
              {side ? (
                <MetaLine
                  facts={[
                    <MemoryOrigin key="origin" memory={memory} />,
                    <MemoryWhen key="when" memory={memory} />,
                  ]}
                />
              ) : null}
            </span>
            <span {...stylex.props(styles.aside)}>
              {side ? null : (
                <Text as="span" color="muted" size="xs">
                  <MemoryWhen memory={memory} />
                </Text>
              )}
              <span {...stylex.props(styles.chevron)}>
                <Icon icon={ChevronDownIcon} />
              </span>
            </span>
          </button>
        </CollapsibleTrigger>
        {/* The panel clips while it opens; the footnote's room is inside it. */}
        <CollapsibleContent asChild>
          <div>
            <div
              {...stylex.props(styles.footnote, side && styles.sideFootnote)}
            >
              {quote === null || quote === statement ? null : (
                <span {...stylex.props(styles.quote)}>
                  <Text color="secondary" size="sm">
                    <span {...stylex.props(styles.plain)}>
                      <Trans>“{quote}”</Trans>
                    </span>
                  </Text>
                </span>
              )}
              <MetaLine facts={facts} />
              {current && correcting ? (
                <CorrectInline
                  memory={memory}
                  onCancel={() => {
                    setCorrecting(false);
                  }}
                  onCorrected={() => {
                    setCorrecting(false);
                    onChanged();
                  }}
                />
              ) : null}
              {current && !correcting ? (
                <LineActions
                  memory={memory}
                  onChanged={onChanged}
                  onCorrect={() => {
                    setCorrecting(true);
                  }}
                  onForgotten={onForgotten}
                  onShare={onShare}
                  read={read}
                />
              ) : null}
            </div>
          </div>
        </CollapsibleContent>
      </Collapsible>
      {onSettled === undefined ? null : (
        <span {...stylex.props(styles.sideFoot)}>
          <ConfirmButton memory={memory} onConfirmed={onSettled} read={read} />
        </span>
      )}
    </li>
  );
};

/**
 * Adds something the person knows about the entity of the page, in their
 * own word, theirs alone. One text is one add, so a retry saves it once;
 * new words after a failure are a new one. Added about something shared,
 * it is kept on their own page for it, which they are pointed to.
 */
const AddLine = ({
  about,
  onAdded,
}: {
  about: BrainEntityRef;
  onAdded: () => void;
}) => {
  const { t } = useLingui();
  const [text, setText] = useState("");
  const [change, setChange] = useState(() => crypto.randomUUID());
  const [tried, setTried] = useState<string>();
  // Where an add about something shared was kept: their own page for it.
  const [keptAt, setKeptAt] = useState<BrainEntityRef>();
  const { busy, failure, ask } = useAsk(`add#${change}`);
  const ready = text.trim() !== "";
  const add = async (): Promise<void> => {
    const statement = text.trim();
    setTried(text);
    await ask(
      async (memories) => await memories.remember({ about, statement, change }),
      (saved) => {
        setTried(undefined);
        if (saved === null) {
          sayChanged(t`You can no longer add to this. Look at it again first.`);
        } else {
          setText("");
          setChange(crypto.randomUUID());
          setKeptAt(
            about.store === "shared"
              ? { store: "own", id: saved.entity }
              : undefined
          );
        }
        onAdded();
      }
    );
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (ready && !busy) {
          void add();
        }
      }}
      {...stylex.props(styles.form)}
    >
      <InputGroup size="lg">
        <InputGroupAddon>
          <Icon icon={PlusIcon} />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={t`Add something to remember`}
          disabled={busy}
          maxLength={brainMemoryStatementMaxLength}
          onValueChange={(typed) => {
            if (tried !== undefined && typed !== tried) {
              setChange(crypto.randomUUID());
              setTried(undefined);
            }
            setKeptAt(undefined);
            setText(typed);
          }}
          placeholder={t`Add something to remember…`}
          value={text}
        />
        {ready ? (
          <InputGroupAddon align="inline-end">
            <InputGroupButton disabled={busy} type="submit" variant="default">
              {t({ message: "Add", context: "add a memory" })}
            </InputGroupButton>
          </InputGroupAddon>
        ) : null}
      </InputGroup>
      <ErrorText>{failure}</ErrorText>
      {keptAt === undefined ? null : (
        <output {...stylex.props(styles.note)}>
          <Text as="span" color="muted" size="xs">
            <Trans>
              Saved for you alone.{" "}
              <TextLink asChild>
                <Link
                  search={{ store: keptAt.store, entity: keptAt.id }}
                  to="/brain/memories"
                >
                  See your own notes on it
                </Link>
              </TextLink>
            </Trans>
          </Text>
        </output>
      )}
    </form>
  );
};

/** The current memories of one attribute sources disagree on, when nobody settled it. */
interface Dispute {
  attribute: BrainMemoryAttribute;
  sides: BrainMemoryShown[];
}

/**
 * The facts sources disagree on that nobody settled yet, among
 * `current`, in the order they come: a confirmed side settles its fact.
 */
const disputesOf = (current: readonly BrainMemoryShown[]): Dispute[] => {
  const byAttribute = new Map<BrainMemoryAttribute, BrainMemoryShown[]>();
  for (const memory of current) {
    if (memory.contested && memory.attribute !== null) {
      const sides = byAttribute.get(memory.attribute) ?? [];
      sides.push(memory);
      byAttribute.set(memory.attribute, sides);
    }
  }
  return [...byAttribute]
    .filter(([, sides]) => sides.every(({ confirmed }) => confirmed === null))
    .map(([attribute, sides]) => ({ attribute, sides }));
};

/** A fact sources disagree on that nobody settled: its sides, each a click from being the one that is right. */
const DisputeSection = ({
  attribute,
  children,
}: {
  attribute: BrainMemoryAttribute;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const label = useAttributeLabel()(attribute);
  return (
    <section
      aria-label={t`Sources disagree on: ${label}`}
      {...stylex.props(styles.dispute)}
    >
      <span {...stylex.props(styles.disputeHead)}>
        <span {...stylex.props(styles.warm)}>
          <Icon icon={TriangleAlertIcon} />
        </span>
        <Text as="span" size="sm" weight="medium">
          <Trans>Sources disagree — which one is right?</Trans>
        </Text>
        <Badge size="sm" variant="secondary">
          {label}
        </Badge>
      </span>
      <ul {...stylex.props(styles.sides)}>{children}</ul>
    </section>
  );
};

/**
 * The document's head: the way back, the entity's tile beside its name,
 * what it is and how many memories, and how many disagreements wait.
 */
const DocumentHead = ({
  opened: ref,
  entity,
  named,
  heading,
  title,
  count,
  disputes,
}: {
  opened: BrainEntityRef;
  /** The entity as read: null when there is none to read, undefined while read. */
  entity: BrainEntityListed | null | undefined;
  named: ReactNode;
  heading: string;
  title: RefObject<HTMLHeadingElement | null>;
  /** How many current memories. */
  count: number;
  /** How many facts wait to be settled. */
  disputes: number;
}) => {
  const kindName = useKindName();
  const onlyYou = useOnlyYou();
  return (
    <header {...stylex.props(styles.head)}>
      <Link to="/brain/memories" {...stylex.props(styles.back)}>
        <Icon icon={ChevronLeftIcon} />
        <Trans context="the Brain's memories page">Memories</Trans>
      </Link>
      <div {...stylex.props(styles.hero)}>
        {entity === undefined || entity === null ? null : (
          <IconTile
            icon={entityIcon(ref, entity.kind)}
            variant={ref.store === "own" ? "default" : "tinted"}
          />
        )}
        <div {...stylex.props(styles.title)}>
          {/* Named by its own read, as the person may read it now: one they
            may no longer read is named as one there isn't. One whose
            every memory they may read was forgotten names nothing, and
            its memories still come as history: said so. */}
          <Heading id={heading} level={1} ref={title} size="lg" tabIndex={-1}>
            {named}
          </Heading>
          {entity === undefined || entity === null ? null : (
            <MetaLine
              facts={[
                ref.store === "own" ? (
                  <Badge icon={LockIcon} size="sm" variant="secondary">
                    {onlyYou}
                  </Badge>
                ) : (
                  <Badge size="sm" variant="secondary">
                    {kindName(entity.kind)}
                  </Badge>
                ),
                memoryCount(count),
              ]}
            />
          )}
        </div>
        {disputes === 0 ? null : (
          <Badge
            icon={TriangleAlertIcon}
            size="sm"
            style={styles.heroMark}
            variant="warning"
          >
            {plural(disputes, {
              one: "# disagreement",
              other: "# disagreements",
            })}
          </Badge>
        )}
      </div>
    </header>
  );
};

/** What the Brain remembers about one entity that the person may read, as a document. */
export const MemoryDocument = ({
  entity: ref,
  you,
  changes,
  onChanged,
  onShare,
}: {
  /** The open entity, by its store and id alone. */
  entity: BrainEntityRef;
  /** Whether it is the person themselves. */
  you: boolean;
  /** How many changes the person made: each reads it again. */
  changes: number;
  onChanged: () => void;
  /** Opens the share of `memory`, about what the page names `about`. */
  onShare: (memory: BrainMemoryShown, about: string) => void;
}) => {
  const opened = `${ref.store}:${ref.id}`;
  const memories = usePaged(
    `memories#${opened}#${changes}`,
    `memories#${opened}`,
    async (read, next?: BrainStoreCursor) => {
      const page = await read.memories(ref, next);
      return { items: page.memories, next: page.next, head: page.entity };
    },
    memoryKeyOf
  );
  // The one footnote open, by its memory's key.
  const [openLine, setOpenLine] = useState<string>();
  const [forgotten, setForgotten] = useState<readonly Forgotten[]>([]);
  const { first, head: entity, items } = memories;
  const current = items.filter(({ endedAt }) => endedAt === null);
  const history = items.filter(({ endedAt }) => endedAt !== null);
  const disputes = disputesOf(current);
  const disputed = new Set(
    disputes.flatMap(({ sides }) => sides.map(memoryKeyOf))
  );
  // Shared only as named here, by the page's own read: one it can't name
  // as the person may read it now, or one about a person, never (core's
  // `publishAs`).
  const share = shareFor(entity, onShare);
  const title = useRef<HTMLHeadingElement>(null);
  const line = (memory: BrainMemoryShown, settle: boolean) => {
    const key = memoryKeyOf(memory);
    return (
      <MemoryLine
        key={key}
        memory={memory}
        onChanged={onChanged}
        onForgotten={(gone) => {
          setForgotten((now) => [...now, gone]);
          setOpenLine(undefined);
          onChanged();
        }}
        onOpenChange={(open) => {
          setOpenLine(open ? key : undefined);
        }}
        onSettled={
          settle
            ? () => {
                // The question goes with what it asked: focus stays on
                // the page, at its title.
                title.current?.focus();
                onChanged();
              }
            : undefined
        }
        onShare={share}
        open={openLine === key}
        read={changes}
      />
    );
  };
  const heading = useId();
  let named: ReactNode = null;
  if (entity === null) {
    named =
      items.length > 0 ? (
        <Trans>Forgotten, kept as history</Trans>
      ) : (
        <Trans>Nothing you can read</Trans>
      );
  } else if (entity !== undefined) {
    named = <EntityName entity={entity} you={you} />;
  }
  return (
    <article aria-labelledby={heading} {...stylex.props(styles.page)}>
      <DocumentHead
        count={current.length}
        disputes={disputes.length}
        entity={entity}
        heading={heading}
        named={named}
        opened={ref}
        title={title}
      />
      {first !== undefined && first.state !== "ready" ? (
        <NotLoadedState again={memories.again} heading="h2" page={first} />
      ) : null}
      {first?.state === "ready" && items.length === 0 ? (
        <Text color="muted" size="sm">
          <Trans>
            You can&apos;t read anything the Brain remembers about this.
          </Trans>
        </Text>
      ) : null}
      {disputes.map(({ attribute, sides }) => (
        <DisputeSection attribute={attribute} key={attribute}>
          {sides.map((side) => line(side, true))}
        </DisputeSection>
      ))}
      {current.some((memory) => !disputed.has(memoryKeyOf(memory))) ? (
        <ul {...stylex.props(styles.lines, styles.paper)}>
          {current
            .filter((memory) => !disputed.has(memoryKeyOf(memory)))
            .map((memory) => line(memory, false))}
        </ul>
      ) : null}
      {forgotten.length === 0 ? null : (
        <ul {...stylex.props(styles.lines, styles.forgottenList)}>
          {forgotten.map((gone) => (
            <ForgottenLine
              about={ref}
              forgotten={gone}
              key={gone.change}
              onUndone={() => {
                setForgotten((now) =>
                  now.filter(({ change }) => change !== gone.change)
                );
                onChanged();
              }}
            />
          ))}
        </ul>
      )}
      {entity === undefined || entity === null ? null : (
        <AddLine about={ref} onAdded={onChanged} />
      )}
      <ShowMore listing={memories} />
      {history.length === 0 ? null : (
        <section {...stylex.props(styles.history)}>
          <Collapsible fitContent variant="plain">
            <CollapsibleTrigger weight="normal">
              <span {...stylex.props(styles.historyTrigger)}>
                <Trans>History</Trans>
                <Badge size="sm" variant="outline">
                  {history.length}
                </Badge>
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul {...stylex.props(styles.lines, styles.paper, styles.faded)}>
                {history.map((memory) => line(memory, false))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        </section>
      )}
    </article>
  );
};
