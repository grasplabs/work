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
  Icon,
  UndoIcon,
  WandSparklesIcon,
  XIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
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

// What goes out in the person's name, all of it changed where it is read:
// the envelope, the words, and the signature. Words picked in the field
// bring up the bar that rewrites them (RewriteBar), over the envelope, so
// nothing moves under the pointer.

/** The bar's tones and its instruction side by side, where both have their room (a container query takes no var()). */
const beside = "@container (width >= 36rem)";

/** Room for the four tones on one line; with less, they stand two by two. */
const abreast = "@container (width >= 22rem)";

const styles = stylex.create({
  // The bar lies over the parts above the words, never clipped by the block.
  block: { position: "relative", containerType: "inline-size" },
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
  // No height of its own, right over the words: the bar hangs up from it,
  // and stays in sight while a long text scrolls.
  anchor: {
    position: "sticky",
    insetBlockStart: "8rem",
    zIndex: 1,
    height: 0,
  },
  bar: {
    position: "absolute",
    insetBlockEnd: `calc(-1 * ${space["2"]})`,
    insetInline: space["1"],
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    margin: 0,
    padding: space["3"],
    borderWidth: 0,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.popover,
    boxShadow: shadow.menuShadow,
    outline: "none",
  },
  cue: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    flexBasis: "100%",
    minWidth: 0,
    minHeight: size.controlXs,
  },
  tones: {
    display: { default: "grid", [abreast]: "flex" },
    gridTemplateColumns: "1fr 1fr",
    flexBasis: { default: "100%", [abreast]: "auto" },
    gap: space["1"],
  },
  ask: {
    flexGrow: 1,
    flexBasis: { default: "100%", [beside]: 0 },
    minWidth: 0,
    margin: 0,
  },
  signature: {
    [ghostVars.ink]: colors.mutedForeground,
    display: "flex",
    alignItems: "flex-start",
    gap: space["2"],
    minWidth: 0,
    marginInline: space["4"],
    paddingBlock: space["3"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  // As tall as the lines it takes the place of, so the card keeps its height.
  unsigned: {
    alignItems: "center",
    minHeight: `calc(2 * ${font.textSmLine})`,
  },
  hides: {
    marginInlineEnd: `calc((${size.iconSm} - ${size.controlXs}) / 2)`,
  },
  adds: { marginInlineStart: `calc(-1 * ${space["3"]})` },
  // The foot's own Undo keeps its place while the bar shows one, so nothing
  // beside it moves as a press there puts the bar away.
  kept: { visibility: "hidden" },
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
const UndoRewrite = ({ rewriting }: { rewriting: Rewriting }) =>
  rewriting.placed === undefined ? null : (
    <Button
      onClick={() => {
        rewriting.undo();
      }}
      size="xs"
      variant="outline"
    >
      <Icon icon={UndoIcon} />
      Undo rewrite
    </Button>
  );

/** Rewrites the words picked: four ways in one press, or as asked in a line. */
const RewriteBar = ({ rewriting }: { rewriting: Rewriting }) => {
  const { picked, text, note } = rewriting;
  const [asked, setAsked] = useState("");
  if (picked === undefined) {
    return null;
  }
  const whole = text.trim() === text.slice(picked.start, picked.end);
  const cue = whole
    ? "All of your reply"
    : `“${text.slice(picked.start, picked.end).replaceAll(/\s+/gu, " ")}”`;
  return (
    <div {...stylex.props(styles.anchor)}>
      <div
        aria-label="Rewrite"
        onBlur={(event) => {
          if (!staysIn(event)) {
            rewriting.close();
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            rewriting.drop();
          }
        }}
        role="toolbar"
        // A press between its buttons stays in the bar.
        tabIndex={-1}
        {...stylex.props(styles.bar, arrival.fade)}
      >
        <div {...stylex.props(styles.cue)}>
          <output {...stylex.props(layout.grow)}>
            <Text
              as="span"
              color="muted"
              size="xs"
              style={layout.inline}
              truncate
            >
              {note ?? cue}
            </Text>
          </output>
          <UndoRewrite rewriting={rewriting} />
        </div>
        <div {...stylex.props(styles.tones)}>
          {tones.map(({ tone, label }) => (
            <Button
              key={tone}
              onClick={() => {
                rewriting.apply({ tone });
              }}
              size="xs"
              variant="outline"
            >
              {label}
            </Button>
          ))}
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (
              asked.trim() !== "" &&
              rewriting.apply({ instruction: asked })
            ) {
              setAsked("");
            }
          }}
          {...stylex.props(styles.ask)}
        >
          <InputGroup size="sm">
            <InputGroupInput
              aria-label={whole ? "Rewrite your reply" : "Rewrite selection"}
              autoComplete="off"
              onValueChange={setAsked}
              placeholder={whole ? "Rewrite your reply…" : "Rewrite selection…"}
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
        </form>
      </div>
    </div>
  );
};

/**
 * Words that are always a field: a press anywhere in them starts writing,
 * with no mode to enter or leave. The part picked, or the one just
 * rewritten, is lit in the copy behind it, so it shows while the caret is
 * in the bar.
 */
const Words = ({
  rewriting,
  label,
  short,
  onChange,
  onSend,
}: {
  rewriting: Rewriting;
  label: string;
  short: boolean;
  onChange: (text: string) => void;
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
          if (!staysIn(event)) {
            rewriting.close();
          }
        }}
        onChange={({ currentTarget }) => {
          rewriting.close();
          onChange(currentTarget.value);
        }}
        onKeyDown={(event) => {
          const command = event.metaKey || event.ctrlKey;
          if (event.key === "Enter" && command) {
            event.preventDefault();
            onSend?.();
          } else if (event.key === "Escape" && picked !== undefined) {
            event.stopPropagation();
            rewriting.drop();
          } else if (
            event.key.toLowerCase() === "z" &&
            command &&
            !event.shiftKey &&
            placed !== undefined
          ) {
            event.preventDefault();
            rewriting.undo();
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

/** How the mail is signed, as its mailbox signs, and the way to leave that off. */
const Signature = ({
  look,
  id,
  ready,
}: {
  look: Look;
  id: string;
  ready: Envelope;
}) => {
  const signature = signatureOf(look, id, ready);
  const sign = (signed: boolean) => {
    look.change({ do: "sign", id, signed });
  };
  if (signature === undefined) {
    return (
      <div {...stylex.props(styles.signature, styles.unsigned)}>
        <Button
          onClick={() => {
            sign(true);
          }}
          size="xs"
          style={styles.adds}
          variant="ghost"
        >
          Add signature
        </Button>
      </div>
    );
  }
  return (
    <div {...stylex.props(styles.signature)}>
      <div key={signature.line} {...stylex.props(layout.grow, arrival.fade)}>
        <Text color="muted" size="sm">
          {signature.name}
        </Text>
        <Text color="muted" size="sm">
          {signature.line}
        </Text>
      </div>
      <Button
        aria-label="Hide signature"
        onClick={() => {
          sign(false);
        }}
        size="icon-xs"
        style={styles.hides}
        variant="ghost"
      >
        <Icon icon={XIcon} />
      </Button>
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
  <div {...stylex.props(surface.block, surface.outgoing, styles.block)}>
    <EnvelopeRows id={id} look={look} ready={ready} />
    {children === undefined ? null : (
      <div {...stylex.props(styles.angles)}>{children}</div>
    )}
    <div data-rewriting="" {...stylex.props(layout.stack)}>
      <RewriteBar rewriting={rewriting} />
      <div key={wordsKey} {...stylex.props(arrival.fade)}>
        <Words
          label={label}
          onChange={(text) => {
            look.change({ do: "write", key: wordsKey, text });
          }}
          onSend={onSend}
          rewriting={rewriting}
          short={short}
        />
      </div>
    </div>
    {under}
    <Signature id={id} look={look} ready={ready} />
  </div>
);

/** Rewrites all of the words: brings up the bar with everything picked. Undo stands beside it once the bar is gone. */
export const RewriteButton = ({ rewriting }: { rewriting: Rewriting }) => {
  const empty = rewriting.text.trim() === "";
  return (
    <>
      <Why why={empty ? "Write your message first." : undefined}>
        <Button
          disabled={empty}
          focusableWhenDisabled
          onClick={() => {
            rewriting.pickAll();
          }}
          size="sm"
          variant="ghost"
        >
          <Icon icon={WandSparklesIcon} />
          Rewrite
        </Button>
      </Why>
      {rewriting.placed === undefined ? null : (
        <span {...stylex.props(rewriting.picked !== undefined && styles.kept)}>
          <UndoRewrite rewriting={rewriting} />
        </span>
      )}
    </>
  );
};
