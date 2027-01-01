import { interviewLimits } from "@grasp-os/shared/interview-links";
import type { InterviewLine } from "@grasp-os/shared/interview-links";
import { interviewerName } from "@grasp-os/shared/onboarding";
import { Icon, PencilIcon, TrashIcon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { FocusEvent, KeyboardEvent } from "react";

import { useBeat } from "./beat.ts";
import { face } from "./face.stylex.ts";
import { Marked } from "./marked-words.tsx";
import { wordsOf } from "./spoken.ts";
import { lineRow } from "./transcript-looks.stylex.ts";
import { useInterviewWords } from "./words.ts";

// A line of the transcript, as in a chat with a Soul: what each says in a
// bubble, his at the start and theirs at the end, nobody's name on it. Words
// come in one after another on an even beat. Their own line has a pencil
// beside it: in the line they put right what they said, or take it out.

/** A line where it stands in the conversation. */
export interface Placed {
  line: InterviewLine;
  /** Its place in the conversation as kept, which it is put right and removed by; none for one that isn't kept, or not yet. */
  place: number | null;
  /** It is being said now. */
  saying: boolean;
  /** It came after the talk opened: its words come in one after another. */
  fresh: boolean;
  /** The last of theirs: its pencil stands there without being pointed at. */
  newest: boolean;
}

const focus = stylex.keyframes({ from: { opacity: 0, filter: "blur(4px)" } });
const appears = stylex.keyframes({ from: { opacity: 0 } });

const styles = stylex.create({
  row: { display: "flex", width: "100%", minWidth: 0 },
  end: { justifyContent: "flex-end" },
  bubble: {
    position: "relative",
    boxSizing: "border-box",
    minWidth: 0,
    maxWidth: "88%",
    paddingInline: "13px",
    paddingBlock: "7px",
    borderRadius: "19px",
    fontFamily: font.sans,
    fontSize: "1rem",
    lineHeight: "1.5rem",
    color: face.ink,
  },
  his: { backgroundColor: face.his },
  theirs: {
    maxWidth: "calc(88% - 8px)",
    backgroundColor: face.theirs,
  },
  // From the bubble to its button nothing lets go of it.
  bridge: {
    "::before": {
      content: "",
      position: "absolute",
      insetBlock: 0,
      insetInline: "-40px 100%",
    },
  },
  words: { margin: 0, overflowWrap: "anywhere" },
  word: {
    animationName: { default: focus, [media.reducedMotion]: "none" },
    animationDuration: "300ms",
    animationTimingFunction: "ease-out",
    animationFillMode: "backwards",
  },
  removed: { color: face.soft, fontStyle: "italic" },
  // In the middle of the bubble's height, beside it.
  beside: {
    position: "absolute",
    insetBlockStart: "50%",
    display: "grid",
    placeItems: "center",
    width: "2rem",
    height: "2rem",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "50%",
    color: face.ink,
    backgroundColor: {
      default: "transparent",
      ":hover": face.touch,
      ":focus-visible": face.touch,
    },
    cursor: "pointer",
    transform: "translateY(-50%)",
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover", lineRow)]: 0.55,
      ":hover": 1,
      ":focus-visible": 1,
    },
    transitionProperty: "opacity, background-color",
    transitionDuration: "150ms",
    animationName: appears,
    animationDuration: "250ms",
  },
  before: { insetInlineEnd: "calc(100% + 5px)" },
  after: { insetInlineStart: "calc(100% + 5px)" },
  // Without a mouse nothing is pointed at: every pencil stands there, quietly.
  stands: {
    opacity: { default: 0.55, ":hover": 1, ":focus-visible": 1 },
  },
  standsOnTouch: {
    opacity: {
      default: 0,
      "@media (hover: none)": 0.55,
      [stylex.when.ancestor(":hover", lineRow)]: 0.55,
      ":hover": 1,
      ":focus-visible": 1,
    },
  },
  editing: {
    width: "100%",
    maxWidth: "100%",
    boxShadow: `0 0 0 2px ${face.mark}`,
  },
  // Typed where the words stood: the bubble is the field.
  field: {
    display: "block",
    width: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    resize: "none",
    outline: "none",
    fieldSizing: "content",
    caretColor: face.mark,
  },
  editor: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: space["2"],
    width: "calc(88% - 8px)",
  },
  acts: { display: "flex", gap: space["2"] },
  act: {
    minHeight: "2.25rem",
    margin: 0,
    paddingBlock: 0,
    paddingInline: "14px",
    borderWidth: 0,
    borderRadius: "99px",
    fontFamily: font.sans,
    fontSize: "0.9rem",
    color: face.ink,
    backgroundColor: { default: face.touch, ":hover": face.touchLit },
    cursor: "pointer",
  },
  keep: {
    color: "#fff",
    backgroundColor: { default: face.pill, ":hover": face.pillLit },
  },
});

/** How many words of a line its button names it by. */
const namingWords = 6;

/** The first words of `text`, to name its line by. */
const startOf = (text: string): string => {
  const words = text.trim().split(/\s+/u);
  const start = words.slice(0, namingWords).join(" ");
  return words.length > namingWords ? `${start}…` : start;
};

/** The words of one line, with what he marked in theirs once all of them stand. */
const Words = ({ line, fresh }: { line: InterviewLine; fresh: boolean }) => {
  const names = useInterviewWords().tag;
  const words = wordsOf(line.text);
  const shown = useBeat(words.length, fresh);
  // Those there when it was first drawn are no news.
  // oxlint-disable-next-line react/hook-use-state -- read once
  const [stood] = useState(shown);
  const marks = line.marks ?? [];
  return (
    <p {...stylex.props(styles.words)}>
      {marks.length > 0 && shown === words.length ? (
        <Marked marks={marks} names={names} text={line.text} />
      ) : (
        words.slice(0, shown).map(({ word, start }, at) => (
          <span key={start} {...stylex.props(at >= stood && styles.word)}>
            {word}
          </span>
        ))
      )}
    </p>
  );
};

/** A line of his; one that is kept can be taken out, from a bin beside it under the pointer or the keyboard. */
const HisLine = ({
  placed: { line, saying, fresh, place },
  onRemove,
}: {
  placed: Placed;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  const who = interviewerName;
  const words = startOf(line.text);
  const label = t`Remove ${who}’s message: ${words}`;
  return (
    <div {...stylex.props(styles.row, lineRow)}>
      <div {...stylex.props(styles.bubble, styles.his)}>
        <Words fresh={fresh} line={line} />
        {saying || place === null ? null : (
          <button
            aria-label={label}
            onClick={onRemove}
            title={t`Remove`}
            type="button"
            {...stylex.props(styles.beside, styles.after, focusRing)}
          >
            <Icon icon={TrashIcon} />
          </button>
        )}
      </div>
    </div>
  );
};

/**
 * Their line, open to put right in its own bubble: Enter keeps the words,
 * Escape leaves them as they were, and so it is taken out.
 */
const LineEditor = ({
  text,
  onSave,
  onCancel,
  onRemove,
}: {
  text: string;
  onSave: (text: string) => void;
  onCancel: () => void;
  onRemove: () => void;
}) => {
  const { t } = useLingui();
  const [draft, setDraft] = useState(text);
  const save = () => {
    const kept = draft.trim();
    if (kept === "") {
      onCancel();
    } else {
      onSave(kept);
    }
  };
  const editor = useRef<HTMLDivElement>(null);
  /** They went on with something else: what they wrote is kept. */
  const leaves = (event: FocusEvent) => {
    if (editor.current?.contains(event.relatedTarget) !== true) {
      save();
    }
  };
  /** Escape leaves the editor first without closing the transcript sheet behind it. */
  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopPropagation();
      onCancel();
    }
  };
  const words = startOf(text);
  return (
    <div ref={editor} {...stylex.props(styles.editor)}>
      <div {...stylex.props(styles.bubble, styles.theirs, styles.editing)}>
        <textarea
          aria-label={t`Your message`}
          autoFocus
          maxLength={interviewLimits.line}
          onBlur={leaves}
          onChange={(event) => {
            setDraft(event.target.value);
          }}
          onFocus={(event) => {
            const end = event.currentTarget.value.length;
            event.currentTarget.setSelectionRange(end, end);
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              !event.shiftKey &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              save();
            } else {
              cancelOnEscape(event);
            }
          }}
          rows={1}
          value={draft}
          {...stylex.props(styles.field)}
        />
      </div>
      <div {...stylex.props(styles.acts)}>
        <button
          aria-label={t`Remove your message: ${words}`}
          onBlur={leaves}
          onClick={onRemove}
          onKeyDown={cancelOnEscape}
          type="button"
          {...stylex.props(styles.act, focusRing)}
        >
          {t`Remove`}
        </button>
        <button
          onBlur={leaves}
          onClick={save}
          onKeyDown={cancelOnEscape}
          type="button"
          {...stylex.props(styles.act, styles.keep, focusRing)}
        >
          {t`Save`}
        </button>
      </div>
    </div>
  );
};

/** A line of theirs, with its pencil. */
const TheirLine = ({
  placed: { line, saying, fresh, place, newest },
  onRemove,
  onEdit,
}: {
  placed: Placed;
  onRemove: () => void;
  onEdit: ((text: string) => void) | undefined;
}) => {
  const { t } = useLingui();
  // The words the editor opened with, while it is open.
  const [editing, setEditing] = useState<string | null>(null);
  if (editing !== null && onEdit !== undefined) {
    return (
      <div {...stylex.props(styles.row, styles.end)}>
        <LineEditor
          onCancel={() => {
            setEditing(null);
          }}
          onRemove={() => {
            setEditing(null);
            onRemove();
          }}
          onSave={(text) => {
            setEditing(null);
            if (text !== editing) {
              // What they went on to say meanwhile was added to the line: it stays, after the words put right.
              const added = line.text.startsWith(editing)
                ? line.text.slice(editing.length)
                : "";
              // A line holds so much: what no longer fits goes from the words put right.
              const room = Math.max(0, interviewLimits.line - added.length);
              onEdit(`${text.slice(0, room)}${added}`);
            }
          }}
          text={editing}
        />
      </div>
    );
  }
  const words = startOf(line.text);
  return (
    <div {...stylex.props(styles.row, styles.end, lineRow)}>
      <div {...stylex.props(styles.bubble, styles.theirs, styles.bridge)}>
        <Words fresh={fresh} line={line} />
        {saying || place === null ? null : (
          <button
            aria-label={
              onEdit === undefined
                ? t`Remove your message: ${words}`
                : t`Edit your message: ${words}`
            }
            onClick={() => {
              if (onEdit === undefined) {
                onRemove();
              } else {
                setEditing(line.text);
              }
            }}
            title={
              onEdit === undefined
                ? t`Remove`
                : t({
                    message: "Edit",
                    context: "a message of theirs in the transcript",
                  })
            }
            type="button"
            {...stylex.props(
              styles.beside,
              styles.before,
              newest ? styles.stands : styles.standsOnTouch,
              focusRing
            )}
          >
            <Icon icon={onEdit === undefined ? TrashIcon : PencilIcon} />
          </button>
        )}
      </div>
    </div>
  );
};

/** A line of the talk: his at the start, theirs at the end. */
export const TalkLine = ({
  placed,
  onRemove,
  onEdit,
}: {
  placed: Placed;
  onRemove: () => void;
  /** Puts their words right; none where a line can only be removed. */
  onEdit: ((text: string) => void) | undefined;
}) => {
  const { t } = useLingui();
  const his = placed.line.from === "stephen";
  if (placed.line.removed === true) {
    return (
      <div {...stylex.props(styles.row, !his && styles.end)}>
        <p {...stylex.props(styles.words, styles.removed)}>
          {his ? t`A message of mine, removed.` : t`Removed.`}
        </p>
      </div>
    );
  }
  return his ? (
    <HisLine onRemove={onRemove} placed={placed} />
  ) : (
    <TheirLine onEdit={onEdit} onRemove={onRemove} placed={placed} />
  );
};
