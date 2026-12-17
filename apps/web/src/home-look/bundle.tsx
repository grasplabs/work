import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Heading } from "@grasp-os/ui/components/heading";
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
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";

import { CollapsibleSection } from "../home/collapsible-section.tsx";
import type { Bundle, Mail } from "./fixtures.ts";
import { draftsOf, mailWords, nextDraft, progressWords } from "./look-state.ts";
import type { Look, Outcome } from "./look-state.ts";
import { layout, surface } from "./look-styles.ts";
import {
  About,
  Chevron,
  MailLines,
  NextButton,
  OutcomeMark,
  Receipt,
  Reply,
} from "./mail.tsx";
import { useSettledScroll } from "./use-settled-scroll.ts";
import { useTakesFocus } from "./use-takes-focus.ts";

// Several drafts in one tray: each a white card that opens to the whole
// reply and folds to two lines, who it is for and what about. One that was
// sent or put aside stays as a line, with Undo, and the next one opens.

const styles = stylex.create({
  // Its words stand on the cards' own edge, the tray's room in from them.
  head: {
    [ghostVars.ink]: colors.mutedForeground,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minHeight: size.controlSm,
  },
  count: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  // The button's words end where the chevrons under it do.
  all: {
    marginInlineStart: "auto",
    marginInlineEnd: `calc(-1 * ${space["3"]})`,
  },
  title: { margin: 0, fontWeight: font.weightNormal },
  // The whole first row opens and folds the draft.
  press: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    minHeight: "4rem",
    margin: 0,
    paddingBlock: space["3"],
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
  // Brought into view, a draft shows the receipt over it and the start of
  // its reply.
  draft: { scrollMarginBlock: `calc(${size.controlLg} + ${space["6"]}) 20rem` },
  drafts: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
});

const DraftHead = ({
  mail,
  open,
  focus,
  onToggle,
}: {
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
        data-home-look-draft={mail.id}
        onClick={onToggle}
        ref={press}
        type="button"
        {...stylex.props(
          styles.press,
          styles.draft,
          layout.edge,
          open && styles.open,
          focusRingInset
        )}
      >
        <MailLines end={<Chevron turned={open} />} mail={mail} open={open} />
      </button>
    </h3>
  );
};

/** Where a press that takes itself away leads: a draft's first row, or the tray's own heading after the last. */
interface Landing {
  id: string | undefined;
}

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
  const { waiting, open } = draftsOf(look, bundle);
  const among = drafts.map(({ id }) => id);
  const [landing, setLanding] = useState<Landing>();
  const tray = useRef<HTMLElement>(null);
  const heading = useTakesFocus<HTMLHeadingElement>(
    landing !== undefined && landing.id === undefined ? landing : undefined
  );
  useSettledScroll(landing, tray, () =>
    landing?.id === undefined
      ? heading.current
      : tray.current?.querySelector<HTMLElement>(
          `[data-home-look-draft="${landing.id}"]`
        )
  );
  const leave = (id: string, outcome: Outcome) => {
    setLanding({ id: nextDraft(look.state, id, among) });
    look.change({ do: "leave", id, outcome, among });
  };
  const all = open.length === waiting.length;
  return (
    <article
      aria-label={bundle.title}
      ref={tray}
      {...stylex.props(surface.tray)}
    >
      <div {...stylex.props(styles.head, layout.edge)}>
        <output {...stylex.props(styles.count)}>
          {waiting.length === 0 ? (
            <OutcomeMark look={look} mails={drafts} />
          ) : null}
          <Heading level={2} ref={heading} size="2xs" tabIndex={-1}>
            {progressWords(look, bundle)}
          </Heading>
        </output>
        {waiting.length > 1 ? (
          <span {...stylex.props(styles.all)}>
            <Button
              onClick={() => {
                look.change({
                  do: "unfold",
                  ids: waiting.map(({ id }) => id),
                  open: !all,
                });
              }}
              size="xs"
              variant="ghost"
            >
              {all ? "Collapse all" : "Expand all"}
            </Button>
          </span>
        ) : null}
        {waiting.length === 0 ? (
          <span {...stylex.props(layout.atEnd)}>
            <NextButton item={bundle} look={look} onItem={onItem} />
          </span>
        ) : null}
      </div>
      <ul
        aria-label="Drafts"
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(styles.drafts)}
      >
        {drafts.map((draft) => {
          const { id } = draft;
          const unfolded = open.includes(draft);
          return (
            <li key={id} {...stylex.props(surface.block, surface.raised)}>
              {look.left(draft) ? (
                <Receipt
                  mark={<OutcomeMark look={look} mails={[draft]} />}
                  title={draft.subject}
                  words={mailWords(look, draft)}
                >
                  <Button
                    aria-label={`Undo: ${draft.subject}`}
                    onClick={() => {
                      look.change({ do: "back", id });
                      setLanding({ id });
                    }}
                    size="sm"
                    variant="ghost"
                  >
                    Undo
                  </Button>
                </Receipt>
              ) : (
                <DraftHead
                  focus={landing?.id === id ? landing : undefined}
                  mail={draft}
                  onToggle={() => {
                    look.change({ do: "unfold", ids: [id], open: !unfolded });
                  }}
                  open={unfolded}
                />
              )}
              <CollapsibleSection open={unfolded}>
                <About mail={draft} />
                <Reply
                  look={look}
                  mail={draft}
                  onLeave={(outcome) => {
                    leave(id, outcome);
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
