import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowUpIcon,
  CheckIcon,
  Icon,
  UndoIcon,
  WandSparklesIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef } from "react";
import type { FocusEvent, ReactNode } from "react";

import { arrival } from "../home/collapsible-section.tsx";
import { Why } from "../why-tooltip.tsx";
import { EnvelopeRows } from "./envelope.tsx";
import type { Envelope } from "./fixtures.ts";
import { signatureOf } from "./look-state.ts";
import type { Look } from "./look-state.ts";
import { layout, prose, surface } from "./look-styles.ts";
import { tones } from "./rewriting.ts";
import type { Rewriting } from "./use-rewrite.ts";
import { useTakesFocus } from "./use-takes-focus.ts";

// What goes out in the person's name, all of it changed where it is read:
// the envelope and the words, and under them one strip of what belongs to
// this mail alone: Rewrite, and whether it is signed. Words picked in the
// field turn the strip into the ways to rewrite them, in the same place, so
// nothing is covered and nothing over it moves.

const styles = stylex.create({
  angles: { paddingBlockStart: space["4"], paddingInline: space["4"] },
  // The field and a hidden copy of its words share one cell, so the field
  // is always as tall as what is written in it, and the copy can light up
  // a part of it.
  words: { display: "grid", minWidth: 0 },
  text: {
    gridArea: "1 / 1",
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    minHeight: "7rem",
    paddingBlockStart: space["4"],
    paddingBlockEnd: space["3"],
    paddingInline: space["4"],
    borderWidth: 0,
    color: colors.foreground,
  },
  /** A file's note is a line, not a letter. */
  short: { minHeight: 0 },
  copy: { color: "transparent", pointerEvents: "none" },
  lit: {
    color: "transparent",
    borderRadius: radius.xs,
    boxDecorationBreak: "clone",
  },
  picked: { backgroundColor: colors.inputSelection },
  placed: {
    backgroundColor: `color-mix(in oklab, ${colors.mint} 28%, transparent)`,
  },
  field: {
    resize: "none",
    overflow: "hidden",
    backgroundColor: "transparent",
    caretColor: colors.pine,
    "::placeholder": { color: colors.mutedForeground, opacity: 1 },
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
    outlineWidth: size.ringWidth,
    outlineColor: colors.ring,
    outlineStyle: {
      default: "none",
      ":focus-visible:not([data-focus-pointer])": "solid",
    },
    borderRadius: radius.sm,
    cornerShape: radius.shape,
  },
  strip: {
    [ghostVars.ink]: colors.mutedForeground,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["1"],
    rowGap: space["1"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: { default: "3rem", [media.maxSmOrCoarse]: "3.25rem" },
    paddingBlock: space["2"],
    // With an `xs` button's own room, its words stand on the letter's edge.
    paddingInline: space["1"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
    borderEndStartRadius: `calc(${radius.lg} - ${size.hairline})`,
    borderEndEndRadius: `calc(${radius.lg} - ${size.hairline})`,
    cornerShape: radius.shape,
    outline: "none",
  },
  // While it rewrites, it stays in sight at the foot of the page as a long
  // text scrolls under it, on the block's own ground.
  docked: {
    position: "sticky",
    insetBlockEnd: `calc(-1 * ${size.appShellPageRoomBelow})`,
    zIndex: 1,
  },
  ways: {
    display: "flex",
    flexWrap: "wrap",
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  away: { display: "inline-flex", flexShrink: 0, alignSelf: "flex-start" },
  telling: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    flexBasis: "100%",
    minWidth: 0,
    margin: 0,
  },
  // Why nothing changed, on a line of its own under the instruction.
  note: { flexBasis: "100%", minWidth: 0, paddingInline: space["2"] },
});

/** A press on one of its parts keeps the bar; one anywhere else puts it away. */
const staysIn = (event: FocusEvent<HTMLElement>): boolean =>
  // Another window has the focus now: the field has it again on the way back.
  document.activeElement === event.currentTarget ||
  (event.relatedTarget instanceof Node &&
    event.currentTarget
      .closest("[data-rewriting]")
      ?.contains(event.relatedTarget) === true);

/** Takes the last rewrite back, for as long as nothing was typed after it. */
const UndoRewrite = ({
  rewriting,
  among = false,
}: {
  rewriting: Rewriting;
  /** Among the controls it is an icon, as their room is for the ways to rewrite. */
  among?: boolean;
}) => {
  if (rewriting.placed === undefined) {
    return null;
  }
  return among ? (
    <Button
      aria-label="Undo rewrite"
      onClick={() => {
        rewriting.undo();
      }}
      size="icon-xs"
      variant="ghost"
    >
      <Icon icon={UndoIcon} />
    </Button>
  ) : (
    <Button
      onClick={() => {
        rewriting.undo();
      }}
      size="xs"
      variant="ghost"
    >
      <Icon icon={UndoIcon} />
      Undo rewrite
    </Button>
  );
};

/** What to make of the part picked, in the person's own words: the strip's whole width. */
const Telling = ({
  rewriting,
  whole,
}: {
  rewriting: Rewriting;
  /** Whether all of the text is picked. */
  whole: boolean;
}) => {
  const { asked } = rewriting;
  const field = useTakesFocus<HTMLInputElement>(true);
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (asked.trim() !== "") {
          rewriting.apply({ instruction: asked });
        }
      }}
      {...stylex.props(styles.telling)}
    >
      <InputGroup size="sm">
        <InputGroupInput
          aria-label={whole ? "Rewrite your reply" : "Rewrite selection"}
          autoComplete="off"
          onValueChange={(next) => {
            rewriting.ask(next);
          }}
          placeholder="Describe how to rewrite this…"
          ref={field}
          value={asked}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            aria-label="Rewrite"
            disabled={asked.trim() === ""}
            type="submit"
          >
            <Icon icon={ArrowUpIcon} />
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <Button
        aria-label="Back to the options"
        onClick={() => {
          rewriting.tell(false);
        }}
        size="icon-xs"
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
    </form>
  );
};

/** The ways to rewrite the part picked that are ready to press, and Other, to say how. */
const Ways = ({ rewriting }: { rewriting: Rewriting }) => {
  const row = useRef<HTMLFieldSetElement>(null);
  const { asking } = rewriting;
  useLayoutEffect(() => {
    // Focus comes here when Rewrite was pressed, and when what had it is
    // gone: the line to say how in. From words picked it stays in them.
    if (asking || document.activeElement === document.body) {
      row.current?.focus({ preventScroll: true });
    }
  }, [asking]);
  return (
    <>
      <fieldset
        aria-label="Ways to rewrite"
        ref={row}
        tabIndex={-1}
        {...stylex.props(styles.ways, layout.landing)}
      >
        {tones.map(({ tone, label }) => (
          <Button
            key={tone}
            onClick={() => {
              rewriting.apply({ tone });
            }}
            size="xs"
            variant="ghost"
          >
            {label}
          </Button>
        ))}
        <Button
          onClick={() => {
            rewriting.tell(true);
          }}
          size="xs"
          variant="ghost"
        >
          Other
        </Button>
      </fieldset>
      <span {...stylex.props(styles.away)}>
        <UndoRewrite among rewriting={rewriting} />
        <Button
          aria-label="Close rewrite"
          onClick={() => {
            rewriting.drop();
          }}
          size="icon-xs"
          variant="ghost"
        >
          <Icon icon={XIcon} />
        </Button>
      </span>
    </>
  );
};

/**
 * What rewrites the part picked, in the strip's place: the ways ready to
 * press, or the line that says how. They stand after the field, so Tab goes
 * from the words picked to them and they stay.
 */
const RewriteControls = ({
  rewriting,
  whole,
}: {
  rewriting: Rewriting;
  whole: boolean;
}) => {
  const { note, telling } = rewriting;
  return (
    <>
      {telling ? (
        <Telling rewriting={rewriting} whole={whole} />
      ) : (
        <Ways rewriting={rewriting} />
      )}
      <output
        {...stylex.props(note === undefined ? visuallyHidden : styles.note)}
      >
        {note === undefined ? null : (
          <Text as="span" color="muted" size="xs">
            {note}
          </Text>
        )}
      </output>
    </>
  );
};

/** Whether the mail goes out signed, as its mailbox signs; a press changes that. */
const Signature = ({
  look,
  id,
  ready,
}: {
  look: Look;
  id: string;
  ready: Envelope;
}) => {
  const signed = signatureOf(look, id, ready) !== undefined;
  return (
    <span {...stylex.props(layout.atEnd)}>
      <Button
        onClick={() => {
          look.change({ do: "sign", id, signed: !signed });
        }}
        size="xs"
        tooltip={signed ? "Send without it" : "Add your signature"}
        variant="ghost"
      >
        {signed ? <Icon icon={CheckIcon} /> : null}
        {signed ? "Signature included" : "No signature"}
      </Button>
    </span>
  );
};

/** Under the words: Rewrite and the signature, or the ways to rewrite what is picked. */
const Strip = ({
  look,
  id,
  ready,
  rewriting,
}: {
  look: Look;
  id: string;
  ready: Envelope;
  rewriting: Rewriting;
}) => {
  const { picked, text, whole } = rewriting;
  const empty = text.trim() === "";
  return (
    <div
      aria-label={picked === undefined ? undefined : "Rewrite"}
      onBlur={(event) => {
        if (picked !== undefined && !staysIn(event)) {
          rewriting.close();
        }
      }}
      onKeyDown={(event) => {
        if (
          event.key === "Escape" &&
          picked !== undefined &&
          !event.nativeEvent.isComposing
        ) {
          event.stopPropagation();
          if (rewriting.telling) {
            rewriting.tell(false);
          } else {
            rewriting.drop();
          }
        }
      }}
      role="toolbar"
      // A press between its buttons stays in the strip.
      tabIndex={-1}
      {...stylex.props(
        styles.strip,
        surface.ground,
        picked !== undefined && styles.docked
      )}
    >
      {picked === undefined ? (
        <>
          <Why why={empty ? "Write your message first." : undefined}>
            <Button
              disabled={empty}
              focusableWhenDisabled
              onClick={() => {
                rewriting.pickAll();
              }}
              size="xs"
              variant="ghost"
            >
              <Icon icon={WandSparklesIcon} />
              Rewrite
            </Button>
          </Why>
          <UndoRewrite rewriting={rewriting} />
          <Signature id={id} look={look} ready={ready} />
        </>
      ) : (
        <RewriteControls rewriting={rewriting} whole={whole} />
      )}
    </div>
  );
};

/**
 * Words that are always a field: a press anywhere in them starts writing,
 * with no mode to enter or leave. The part picked, or the one just
 * rewritten, is lit in the copy behind it, so it shows while the caret is
 * in the strip under it.
 */
const Words = ({
  rewriting,
  label,
  short,
  onSend,
}: {
  rewriting: Rewriting;
  label: string;
  short: boolean;
  /** ⌘ or Ctrl and Enter. */
  onSend?: () => void;
}) => {
  const { field, text, picked, placed } = rewriting;
  const lit = picked ?? placed ?? { start: 0, end: 0 };
  const room = [styles.text, prose.text, prose.field, short && styles.short];
  return (
    <div {...stylex.props(styles.words)}>
      <p aria-hidden="true" {...stylex.props(room, styles.copy)}>
        {text.slice(0, lit.start)}
        <span
          {...stylex.props(
            styles.lit,
            picked === undefined ? styles.placed : styles.picked
          )}
        >
          {text.slice(lit.start, lit.end)}
        </span>
        {text.slice(lit.end)}
        {"\u200B"}
      </p>
      <textarea
        aria-label={label}
        onBlur={(event) => {
          if (staysIn(event)) {
            rewriting.hold();
          } else {
            rewriting.close();
          }
        }}
        onChange={({ currentTarget }) => {
          rewriting.write(currentTarget.value);
        }}
        onKeyDown={(event) => {
          // A key that writes an accent or a character of another script is
          // the keyboard's own, never a shortcut.
          if (event.nativeEvent.isComposing) {
            return;
          }
          const command = event.metaKey || event.ctrlKey;
          const key = event.key.toLowerCase();
          if (key === "enter" && command) {
            event.preventDefault();
            onSend?.();
          } else if (key === "escape" && picked !== undefined) {
            event.stopPropagation();
            rewriting.drop();
          } else if (key === "z" && command) {
            event.preventDefault();
            if (event.shiftKey) {
              rewriting.redo();
            } else {
              rewriting.undo();
            }
          }
        }}
        placeholder="Write your message"
        ref={field}
        rows={1}
        value={text}
        {...stylex.props(room, styles.field)}
      />
    </div>
  );
};

/** A mail as it goes out. `children` stand between its envelope and its words. */
export const Compose = ({
  look,
  id,
  ready,
  wordsKey,
  label,
  rewriting,
  short = false,
  onSend,
  children,
  under,
}: {
  look: Look;
  /** The mail or the action it belongs to. */
  id: string;
  ready: Envelope;
  /** What its words are kept by. */
  wordsKey: string;
  label: string;
  rewriting: Rewriting;
  short?: boolean;
  onSend?: () => void;
  children?: ReactNode;
  /** What goes with its words: a file. */
  under?: ReactNode;
}) => (
  <div {...stylex.props(surface.block, surface.outgoing)}>
    <EnvelopeRows id={id} look={look} ready={ready} />
    {children === undefined ? null : (
      <div {...stylex.props(styles.angles)}>{children}</div>
    )}
    <div data-rewriting="" {...stylex.props(layout.stack)}>
      <div key={wordsKey} {...stylex.props(arrival.fade)}>
        <Words
          label={label}
          onSend={onSend}
          rewriting={rewriting}
          short={short}
        />
      </div>
      {under}
      <Strip id={id} look={look} ready={ready} rewriting={rewriting} />
    </div>
  </div>
);
