import type {
  BrainEntityListed,
  BrainEntityRef,
  BrainMemoryAttribute,
  BrainMemoryShown,
  BrainRemembering,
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
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ArrowUpRightIcon,
  ChevronDownIcon,
  Icon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  ShareIcon,
  TrashIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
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
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useState } from "react";
import type { ReactNode } from "react";

import { ErrorText } from "../error-text.tsx";
import { formatDate } from "../format.ts";
import { ArtifactWorkspace } from "../frame/artifact-viewer/artifact-workspace.tsx";
import { downloadText } from "../frame/artifact-viewer/format.ts";
import { NotLoadedState } from "../frame/page-states.tsx";
import { conflictItemId, isConflictFor } from "../inbox/conflicts.ts";
import { useAsk, usePaged } from "./memories-asks.ts";
import { ShowMore } from "./memories-show-more.tsx";
import { memoryLineMarker } from "./memory-line.stylex.ts";
import { memoryFileOf, memoryMarkdownOf } from "./memory-markdown.ts";
import {
  isShareable,
  sayChanged,
  shareFor,
  TakeBackButton,
} from "./memory-share.tsx";
import {
  entityIcon,
  memoryCount,
  MemoryOrigin,
  MetaLine,
  useAttributeLabel,
  useKindName,
  useOnlyYou,
} from "./memory-words.tsx";

// One entity's memories as a document (Memories, iteration 1), open in
// the Artifact workspace (frame/artifact-viewer/) as Sources and Skills
// open theirs: its bar names it, finds in it and downloads it as
// Markdown, and its inspector says what it is and how much it holds. On
// the canvas, a sheet: what the Brain holds about it now, a sentence
// each, its date beside it. A sentence opens a footnote under it, one
// at a time: what the source said, where it came from, and what the
// person can do (correct it in place, share it, take it back, forget
// it). A fact sources disagree on and nobody settled is settled in the
// Inbox of whoever settles it (inbox/conflicts.ts): the head links there,
// and its sides stay among the rest, a quiet note in their footnotes.
// Under them a line to add something of their own, and the history,
// closed, while there is any. Texts are shown as text, never markup.

/** Narrower than this, the workspace's sheet keeps less room round its words. */
const NARROW = "@container artifact-workspace (width < 48rem)";

const ring = `${size.ringWidth} solid ${colors.ring}`;
const hairline = `1px solid ${colors.border}`;
const softRule = `1px solid color-mix(in oklab, ${colors.border} 70%, transparent)`;

const styles = stylex.create({
  // A sheet on the canvas's ground, at a reading measure, as the
  // workspace's pages are drawn (renderers.tsx).
  page: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "48rem",
    marginInline: "auto",
    paddingBlock: {
      default: space["10"],
      [NARROW]: space["6"],
    },
    paddingInline: {
      default: space["10"],
      [NARROW]: space["4"],
    },
    backgroundColor: colors.card,
    border: hairline,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    boxShadow: shadow.sm,
  },
  head: {
    display: "flex",
    flexDirection: "column",
    gap: space["5"],
    paddingBlockEnd: space["6"],
    borderBlockEnd: softRule,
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
  // The way to the Inbox, beside the head's count: words and an arrow.
  settle: { display: "inline-flex", alignItems: "center", gap: space["1"] },
  lines: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  stack: { display: "flex", flexDirection: "column", gap: space["3"] },
  // The current memories: a ledger on the sheet, a hairline between its lines.
  paper: {
    overflow: "clip",
    border: hairline,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
  },
  // The history: the same ledger, quieter.
  faded: {
    backgroundColor: `color-mix(in oklab, ${colors.muted} 30%, ${colors.card})`,
    opacity: 0.85,
  },
  // The inspector's parts, one under another.
  details: { display: "flex", flexDirection: "column", gap: space["5"] },
  divided: { borderBlockStart: { default: hairline, ":first-child": "none" } },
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
  /**
   * One of the person's own as the page showed it when they forgot this,
   * so Undo still finds it by its name once nothing of it is left to read.
   */
  shown?: BrainRemembering["shown"];
  /**
   * The shared entity one of theirs stands for (`standsFor`), which Undo
   * saves it again about: its own id finds nothing once this was the last
   * of it, and the name it was shown by is not theirs to keep.
   */
  again?: BrainEntityRef;
}

/**
 * How the page shows `entity` of the person's own, to save a forgotten
 * memory about it again: never one named by a shared entity (`borrowed`),
 * whose name is not theirs to copy, nor one without a name.
 */
const shownOf = (
  opened: BrainEntityRef,
  entity: BrainEntityListed | null | undefined
): BrainRemembering["shown"] =>
  opened.store !== "own" ||
  entity === null ||
  entity === undefined ||
  entity.borrowed ||
  entity.name === null
    ? undefined
    : { kind: entity.kind, name: entity.name };

/** The shared entity Undo saves a forgotten memory again about, for one of theirs that stands for it. */
const againOf = (
  entity: BrainEntityListed | null | undefined
): BrainEntityRef | undefined =>
  entity?.borrowed === true && entity.standsFor !== undefined
    ? { store: "shared", id: entity.standsFor }
    : undefined;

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
 * own word, about the entity of the page, or the one of theirs by the
 * name the page showed once nothing of it is left to read, or, for one
 * that stands for a shared entity, about that one (`onUndone` with the
 * entity it is on). Refused, its words stay, to add again.
 */
const ForgottenLine = ({
  forgotten: { memory, change, shown, again },
  about,
  onUndone,
}: {
  forgotten: Forgotten;
  about: BrainEntityRef;
  onUndone: (entity: string) => void;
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
                about: again ?? about,
                statement: memory.statement,
                type: memory.type,
                change,
                ...(shown === undefined ? {} : { shown }),
                ...(memory.attribute === null
                  ? {}
                  : { attribute: memory.attribute }),
                ...(memory.value === null ? {} : { value: memory.value }),
              }),
            (saved) => {
              if (saved === null) {
                // Its words stay here, the only copy left, to add again.
                sayChanged(
                  t`This can no longer be saved again here. Add it again from what you know.`
                );
              } else {
                onUndone(saved.entity);
              }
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
 * disagreement (a saved memory is otherwise taken as correct), or that
 * sources disagree on it while nobody settled it.
 */
const useMemoryFacts = (
  memory: BrainMemoryShown,
  unsettled: boolean
): ReactNode[] => {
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
    ...(unsettled ? [t`Sources disagree on this`] : []),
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
 * where it came from, its marks, and what the person can do.
 */
const MemoryLine = ({
  memory,
  open,
  onOpenChange,
  read,
  unsettled,
  onChanged,
  onShare,
  onForgotten,
}: {
  memory: BrainMemoryShown;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The read of the page it is on. */
  read: number;
  /** Whether it is a side of a fact sources disagree on that nobody settled. */
  unsettled: boolean;
  onChanged: () => void;
  /** Opens the share of `memory`: where what it is about is named. */
  onShare: ((memory: BrainMemoryShown) => void) | undefined;
  onForgotten: (forgotten: Forgotten) => void;
}) => {
  const [correcting, setCorrecting] = useState(false);
  const facts = useMemoryFacts(memory, unsettled);
  const { statement, quote } = memory;
  const current = memory.endedAt === null;
  return (
    <li {...stylex.props(memoryLineMarker, styles.divided)}>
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
            {...stylex.props(stylex.defaultMarker(), styles.sentence)}
          >
            <span {...stylex.props(styles.words)}>
              <Text as="span">{statement}</Text>
            </span>
            <span {...stylex.props(styles.aside)}>
              <Text as="span" color="muted" size="xs">
                <MemoryWhen memory={memory} />
              </Text>
              <span {...stylex.props(styles.chevron)}>
                <Icon icon={ChevronDownIcon} />
              </span>
            </span>
          </button>
        </CollapsibleTrigger>
        {/* The panel clips while it opens; the footnote's room is inside it. */}
        <CollapsibleContent asChild>
          <div>
            <div {...stylex.props(styles.footnote)}>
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

/**
 * The name of the open entity, as the person may read it now: the
 * person themselves, one a correction of theirs stands for that they may
 * no longer read, its name, or one without. One they may no longer read
 * at all is named as one there isn't; one whose every memory they may
 * read was forgotten names nothing, and its memories still come as
 * history: said so. Nothing while it is read.
 */
const useEntityTitle = (): ((
  entity: BrainEntityListed | null | undefined,
  you: boolean,
  remembered: boolean
) => string) => {
  const { t } = useLingui();
  return (entity, you, remembered) => {
    if (entity === undefined) {
      return "";
    }
    if (entity === null) {
      return remembered
        ? t`Forgotten, kept as history`
        : t`Nothing you can read`;
    }
    if (you) {
      return t({
        message: "You",
        context: "the person themselves, as the Brain names them",
      });
    }
    if (entity.unreadable) {
      return t`Something you corrected, which you can no longer read`;
    }
    return entity.name ?? t`Without a name`;
  };
};

/** Where in the Inbox a disagreement the person settles waits: its own item. */
const settleSearch = (
  opened: BrainEntityRef,
  dispute: Dispute
): { item: string } => ({ item: conflictItemId(opened, dispute.attribute) });

/**
 * The sheet's head: the entity's tile beside its name, what it is and how
 * many memories, and how many disagreements wait, with the way to the
 * Inbox where the first that is the person's waits.
 */
const DocumentHead = ({
  opened: ref,
  entity,
  named,
  heading,
  count,
  complete,
  unsettled,
  theirs,
}: {
  opened: BrainEntityRef;
  /** The entity as read: null when there is none to read, undefined while read. */
  entity: BrainEntityListed | null | undefined;
  named: string;
  heading: string;
  /** How many current memories. */
  count: number;
  /** Whether every page was read: otherwise `count` is the least there are. */
  complete: boolean;
  /** The facts that wait to be settled. */
  unsettled: readonly Dispute[];
  /** The first of them the person settles. */
  theirs: Dispute | undefined;
}) => {
  const kindName = useKindName();
  const onlyYou = useOnlyYou();
  const disputes = unsettled.length;
  const waiting =
    disputes === 0
      ? []
      : [
          plural(disputes, {
            one: "# disagreement",
            other: "# disagreements",
          }),
          ...(theirs === undefined
            ? []
            : [
                <TextLink asChild key="inbox">
                  <Link
                    search={settleSearch(ref, theirs)}
                    to="/inbox"
                    {...stylex.props(styles.settle)}
                  >
                    <Trans>Settle in Inbox</Trans>
                    <Icon icon={ArrowUpRightIcon} />
                  </Link>
                </TextLink>,
              ]),
        ];
  return (
    <header {...stylex.props(styles.head)}>
      <div {...stylex.props(styles.hero)}>
        {entity === undefined || entity === null ? null : (
          <IconTile
            icon={entityIcon(ref, entity.kind)}
            variant={ref.store === "own" ? "default" : "tinted"}
          />
        )}
        <div {...stylex.props(styles.title)}>
          <Heading id={heading} level={1} size="lg">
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
                memoryCount(count, !complete),
                ...waiting,
              ]}
            />
          )}
        </div>
      </div>
    </header>
  );
};

/**
 * The inspector: what the entity is, whose it is, how much it holds and
 * when it last changed, how much history it has, and the way to the
 * Inbox where a disagreement of the person's waits.
 */
const DocumentDetails = ({
  opened,
  entity,
  current,
  history,
  complete,
  theirs,
}: {
  opened: BrainEntityRef;
  entity: BrainEntityListed;
  current: readonly BrainMemoryShown[];
  history: readonly BrainMemoryShown[];
  /** Whether every page was read: otherwise the counts are the least there are. */
  complete: boolean;
  theirs: Dispute | undefined;
}) => {
  const { t } = useLingui();
  const kindName = useKindName();
  const onlyYou = useOnlyYou();
  // ISO moments sort as their words do: the last is the newest.
  const latest = current
    .map(({ learnedAt }) => learnedAt)
    .toSorted()
    .at(-1);
  const historyCount = history.length;
  let historyWords = plural(historyCount, {
    one: "#+ earlier memory",
    other: "#+ earlier memories",
  });
  if (complete) {
    historyWords =
      historyCount === 0
        ? t`No earlier history yet.`
        : plural(historyCount, {
            one: "# earlier memory",
            other: "# earlier memories",
          });
  }
  return (
    <div {...stylex.props(styles.details)}>
      <KeyValueList
        divided
        items={[
          { id: "kind", label: t`Kind`, value: kindName(entity.kind) },
          {
            id: "scope",
            label: t`Who can read it`,
            value:
              opened.store === "own"
                ? onlyYou
                : t({
                    message: "Shared",
                    context: "a memory others may read too",
                  }),
          },
          {
            id: "memories",
            label: t({ message: "Memories", context: "how many memories" }),
            value: memoryCount(current.length, !complete),
          },
          ...(latest === undefined
            ? []
            : [
                {
                  id: "updated",
                  label: t`Last updated`,
                  value: formatDate(latest),
                },
              ]),
          {
            id: "history",
            label: t`History`,
            value: historyWords,
          },
        ]}
        orientation="horizontal"
      />
      {theirs === undefined ? null : (
        <Button asChild size="sm" variant="outline">
          <Link search={settleSearch(opened, theirs)} to="/inbox">
            <Trans>Settle in Inbox</Trans>
            <Icon icon={ArrowUpRightIcon} />
          </Link>
        </Button>
      )}
    </div>
  );
};

/**
 * The memories that no longer hold, folded away under History, with how
 * many ("+" while pages are still read): none, no section.
 */
const HistorySection = ({
  complete,
  children,
}: {
  complete: boolean;
  children: ReactNode[];
}) => {
  if (children.length === 0) {
    return null;
  }
  return (
    <section {...stylex.props(styles.history)}>
      <Collapsible fitContent variant="plain">
        <CollapsibleTrigger weight="normal">
          <span {...stylex.props(styles.historyTrigger)}>
            <Trans>History</Trans>
            <Badge size="sm" variant="outline">
              {complete ? children.length : `${children.length}+`}
            </Badge>
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <ul {...stylex.props(styles.lines, styles.paper, styles.faded)}>
            {children}
          </ul>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
};

/**
 * Reads every page of `listing`, one after another: the counts, what
 * disagrees and the download hold the whole of it, never the part read so
 * far. A failed page stops it, said with Show more to go on (`ShowMore`).
 * Whether every page is read.
 */
const useEveryPage = (listing: {
  first: { state: string } | undefined;
  next: unknown;
  busy: boolean;
  failure: string | undefined;
  showMore: () => void;
}): boolean => {
  const { first, next, busy, failure, showMore } = listing;
  useEffect(() => {
    if (next !== null && !busy && failure === undefined) {
      showMore();
    }
  }, [next, busy, failure, showMore]);
  return first?.state === "ready" && next === null;
};

/**
 * The memories the person forgot here, each with its Undo; one saved
 * again on a new entity of theirs, by the name the page showed, opens it.
 */
const ForgottenList = ({
  about,
  forgotten,
  onUndone,
}: {
  about: BrainEntityRef;
  forgotten: readonly Forgotten[];
  onUndone: (gone: Forgotten) => void;
}) => {
  const navigate = useNavigate();
  if (forgotten.length === 0) {
    return null;
  }
  return (
    <ul {...stylex.props(styles.lines, styles.forgottenList)}>
      {forgotten.map((gone) => (
        <ForgottenLine
          about={about}
          forgotten={gone}
          key={gone.change}
          onUndone={(on) => {
            onUndone(gone);
            if (on !== about.id) {
              void navigate({
                to: "/brain/memories",
                search: { store: "own", entity: on },
              });
            }
          }}
        />
      ))}
    </ul>
  );
};

/** What the Brain remembers about one entity that the person may read, as a document. */
export const MemoryDocument = ({
  entity: ref,
  you,
  decides,
  changes,
  onChanged,
  onShare,
}: {
  /** The open entity, by its store and id alone. */
  entity: BrainEntityRef;
  /** Whether it is the person themselves. */
  you: boolean;
  /** Whether the person settles what the company's sources disagree on (an admin). */
  decides: boolean;
  /** How many changes the person made: each reads it again. */
  changes: number;
  onChanged: () => void;
  /** Opens the share of `memory`, about what the page names `about`. */
  onShare: (memory: BrainMemoryShown, about: string) => void;
}) => {
  const { t } = useLingui();
  const navigate = useNavigate();
  const kindName = useKindName();
  const onlyYou = useOnlyYou();
  const titleOf = useEntityTitle();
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
  const [details, setDetails] = useState(false);
  const { first, head: entity, items } = memories;
  const complete = useEveryPage(memories);
  const current = items.filter(({ endedAt }) => endedAt === null);
  const history = items.filter(({ endedAt }) => endedAt !== null);
  // Two sides of one fact may sit on two pages: only the whole is judged.
  const disputes = complete ? disputesOf(current) : [];
  const disputed = new Set(
    disputes.flatMap(({ sides }) => sides.map(memoryKeyOf))
  );
  // The first the person settles waits in their Inbox, under its own item.
  const theirs = disputes.find(({ sides }) =>
    isConflictFor(ref, sides, decides)
  );
  // Shared only as named here, by the page's own read: one it can't name
  // as the person may read it now, or one about a person, never (core's
  // `publishAs`).
  const share = shareFor(entity, onShare);
  const line = (memory: BrainMemoryShown) => {
    const key = memoryKeyOf(memory);
    return (
      <MemoryLine
        key={key}
        memory={memory}
        onChanged={onChanged}
        onForgotten={(gone) => {
          setForgotten((now) => [
            ...now,
            {
              ...gone,
              shown: shownOf(ref, entity),
              again: againOf(entity),
            },
          ]);
          setOpenLine(undefined);
          onChanged();
        }}
        onOpenChange={(open) => {
          setOpenLine(open ? key : undefined);
        }}
        onShare={share}
        open={openLine === key}
        read={changes}
        unsettled={disputed.has(key)}
      />
    );
  };
  const heading = useId();
  const named = titleOf(entity, you, items.length > 0);
  const read = entity ?? undefined;
  const kind = read === undefined ? undefined : kindName(read.kind);
  const historyWord = t`History`;
  return (
    <ArtifactWorkspace
      actions={
        theirs === undefined ? undefined : (
          <Button asChild size="sm" variant="outline">
            <Link search={settleSearch(ref, theirs)} to="/inbox">
              <Trans>Settle in Inbox</Trans>
              <Icon icon={ArrowUpRightIcon} />
            </Link>
          </Button>
        )
      }
      backLabel={t`Back to Memories`}
      badge={
        kind === undefined ? undefined : (
          <Badge size="sm" variant="secondary">
            {ref.store === "own" ? onlyYou : kind}
          </Badge>
        )
      }
      icon={
        read === undefined ? undefined : (
          <Icon icon={entityIcon(ref, read.kind)} />
        )
      }
      inspector={
        read === undefined
          ? undefined
          : {
              label: t`History & details`,
              open: details,
              onOpenChange: setDetails,
              content: (
                <DocumentDetails
                  complete={complete}
                  current={current}
                  entity={read}
                  history={history}
                  opened={ref}
                  theirs={theirs}
                />
              ),
            }
      }
      onClose={() => {
        void navigate({ to: "/brain/memories" });
      }}
      onDownload={
        kind === undefined || current.length === 0 || !complete
          ? undefined
          : () => {
              downloadText(
                memoryFileOf(named),
                memoryMarkdownOf(named, kind, current, history, {
                  history: historyWord,
                })
              );
            }
      }
      searchable
      title={
        named === ""
          ? t({ message: "Memories", context: "the Brain's memories page" })
          : named
      }
    >
      <article aria-labelledby={heading} {...stylex.props(styles.page)}>
        <DocumentHead
          complete={complete}
          count={current.length}
          entity={entity}
          heading={heading}
          named={named}
          opened={ref}
          theirs={theirs}
          unsettled={disputes}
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
        {current.length === 0 ? null : (
          <ul {...stylex.props(styles.lines, styles.paper)}>
            {current.map((memory) => line(memory))}
          </ul>
        )}
        <ForgottenList
          about={ref}
          forgotten={forgotten}
          onUndone={(gone) => {
            setForgotten((now) =>
              now.filter(({ change }) => change !== gone.change)
            );
            onChanged();
          }}
        />
        {read === undefined ? null : (
          <AddLine about={ref} onAdded={onChanged} />
        )}
        <ShowMore listing={memories} />
        <HistorySection complete={complete}>
          {history.map((memory) => line(memory))}
        </HistorySection>
      </article>
    </ArtifactWorkspace>
  );
};
