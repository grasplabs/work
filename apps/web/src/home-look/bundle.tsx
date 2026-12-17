import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { focusRingInset } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useLayoutEffect, useRef, useState } from "react";

import { CollapsibleSection } from "../home/collapsible-section.tsx";
import { CompletionCheckmark } from "../home/completion-checkmark.tsx";
import type { Bundle, Mail } from "./fixtures.ts";
import { draftsOf, mailWords, replyOf } from "./look-state.ts";
import type { Look, Outcome } from "./look-state.ts";
import { layout, surface } from "./look-styles.ts";
import {
  About,
  Chevron,
  MailMark,
  NextButton,
  Receipt,
  Reply,
  SenderLine,
} from "./mail.tsx";
import { useTakesFocus } from "./use-takes-focus.ts";

// Several drafts in one tray: each a white card that opens to the whole
// reply and folds to who it is for, what about, and how it begins. One
// that was sent or put aside stays as a line, with Undo, and the next one
// opens.

/** A subject and the words after it on one line (a container query takes no var()). */
const beside = "@container (width >= 34rem)";

const styles = stylex.create({
  head: {
    [ghostVars.ink]: colors.mutedForeground,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minHeight: size.controlSm,
    paddingInlineStart: space["2"],
  },
  count: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  title: { margin: 0, fontWeight: font.weightNormal },
  // The whole first row opens and folds the draft.
  press: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    margin: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderWidth: 0,
    borderRadius: `calc(${radius.lg} - ${size.hairline})`,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    textAlign: "start",
    color: colors.foreground,
    cursor: "pointer",
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.accent },
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  /** Open, its words are the card's own title: no light under the pointer. */
  open: { backgroundColor: "transparent" },
  // The subject, and how the reply begins: beside it where there is room,
  // else under it, the same for every draft.
  drafts: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
    containerType: "inline-size",
  },
  about: {
    display: "flex",
    flexDirection: { default: "column", [beside]: "row" },
    columnGap: space["2"],
    minWidth: 0,
  },
  subject: { display: "block", flexShrink: 0, maxWidth: "100%" },
  begins: { display: "block", flexGrow: 1, flexBasis: 0, minWidth: 0 },
  // Its lines stand under the sender's name.
  why: {
    paddingBlockEnd: space["3"],
    paddingInlineStart: `calc(${space["4"]} + ${size.avatarSm} + ${space["3"]})`,
    paddingInlineEnd: space["4"],
  },
  receipt: { scrollMarginBlock: space["6"] },
});

/** How a reply begins: its first words after the greeting, on one line. */
const beginning = (text: string): string =>
  text
    .replace(/^[^\n]*,\s*\n+/u, "")
    .replaceAll(/\s+/gu, " ")
    .trim();

const DraftHead = ({
  look,
  mail,
  open,
  focus,
  onToggle,
}: {
  look: Look;
  mail: Mail;
  open: boolean;
  focus: object | undefined;
  onToggle: () => void;
}) => {
  const press = useTakesFocus<HTMLButtonElement>(focus);
  return (
    <h3 {...stylex.props(styles.title)}>
      <button
        aria-expanded={open}
        onClick={onToggle}
        ref={press}
        type="button"
        {...stylex.props(styles.press, open && styles.open, focusRingInset)}
      >
        <SenderLine mail={mail}>
          <span {...stylex.props(styles.about)}>
            <Text as="span" size="sm" style={styles.subject} truncate>
              {mail.subject}
            </Text>
            {open ? null : (
              <Text
                as="span"
                color="muted"
                size="sm"
                style={styles.begins}
                truncate
              >
                {beginning(replyOf(look, mail).text)}
              </Text>
            )}
          </span>
        </SenderLine>
        <Chevron turned={open} />
      </button>
    </h3>
  );
};

/** What became of a draft, brought into view as it takes the open draft's place. */
const DraftReceipt = ({
  look,
  mail,
  arrives,
  onBack,
}: {
  look: Look;
  mail: Mail;
  /** Whether it left just now, not on an earlier visit to the card. */
  arrives: boolean;
  onBack: () => void;
}) => {
  const line = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  useLayoutEffect(() => {
    if (arrives) {
      line.current?.scrollIntoView({
        block: "nearest",
        behavior: still ? "auto" : "smooth",
      });
    }
  }, [arrives, still]);
  return (
    <div ref={line} {...stylex.props(styles.receipt)}>
      <Receipt
        mark={<MailMark look={look} mail={mail} />}
        title={mail.subject}
        words={mailWords(look, mail)}
      >
        <Button onClick={onBack} size="sm" variant="ghost">
          Undo
        </Button>
      </Receipt>
    </div>
  );
};

/** How many still wait, or that all are done. */
const countWords = (total: number, waiting: number, sent: number): string => {
  if (waiting === total) {
    return `${total} drafts ready`;
  }
  if (waiting > 0) {
    return `${waiting} of ${total} remaining`;
  }
  return sent === total
    ? `All ${total} drafts sent`
    : `All ${total} done, ${sent} sent`;
};

export const BundleCard = ({
  look,
  bundle,
  onItem,
}: {
  look: Look;
  bundle: Bundle;
  onItem: (id: string) => void;
}) => {
  const { drafts } = bundle;
  const { waiting, open, sent } = draftsOf(look, bundle);
  /** The draft whose first row takes focus, once the part that had it is gone. */
  const [focused, setFocused] = useState<{ id: string }>();
  const unfold = (ids: readonly string[], unfolded: boolean) => {
    look.change({ do: "unfold", ids, open: unfolded });
  };
  const leave = (draft: Mail, outcome: Outcome) => {
    look.change({ do: "leave", id: draft.id, outcome });
    const at = drafts.indexOf(draft);
    const next = [...drafts.slice(at + 1), ...drafts.slice(0, at)].find(
      (each) => waiting.includes(each)
    );
    if (next !== undefined) {
      unfold([next.id], true);
      setFocused({ id: next.id });
    }
  };
  const all = open.length === waiting.length;
  return (
    <article aria-label={bundle.title} {...stylex.props(surface.tray)}>
      <div {...stylex.props(styles.head)}>
        <output {...stylex.props(styles.count)}>
          {waiting.length === 0 ? <CompletionCheckmark /> : null}
          <Heading level={2} size="2xs">
            {countWords(drafts.length, waiting.length, sent)}
          </Heading>
        </output>
        <span {...stylex.props(layout.atEnd)}>
          {waiting.length > 1 ? (
            <Button
              onClick={() => {
                unfold(
                  waiting.map(({ id }) => id),
                  !all
                );
              }}
              size="xs"
              variant="ghost"
            >
              {all ? "Collapse all" : "Expand all"}
            </Button>
          ) : null}
          {waiting.length === 0 ? (
            <NextButton item={bundle} look={look} onItem={onItem} />
          ) : null}
        </span>
      </div>
      <ul
        aria-label="Drafts"
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(styles.drafts)}
      >
        {drafts.map((draft) => {
          const left = look.left(draft);
          const unfolded = open.includes(draft);
          return (
            <li key={draft.id} {...stylex.props(surface.block, surface.raised)}>
              {left ? (
                <DraftReceipt
                  arrives={focused !== undefined}
                  look={look}
                  mail={draft}
                  onBack={() => {
                    look.change({ do: "back", id: draft.id });
                    unfold([draft.id], true);
                    setFocused({ id: draft.id });
                  }}
                />
              ) : (
                <DraftHead
                  focus={focused?.id === draft.id ? focused : undefined}
                  look={look}
                  mail={draft}
                  onToggle={() => {
                    unfold([draft.id], !unfolded);
                  }}
                  open={unfolded}
                />
              )}
              <CollapsibleSection open={unfolded}>
                <div {...stylex.props(styles.why)}>
                  <About mail={draft} />
                </div>
                <Reply
                  inset
                  look={look}
                  mail={draft}
                  onLeave={(outcome) => {
                    leave(draft, outcome);
                  }}
                />
              </CollapsibleSection>
            </li>
          );
        })}
      </ul>
    </article>
  );
};
