import type { HomeWriter } from "@grasp-os/shared/home-preferences";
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
import type { ReactNode, Ref } from "react";

import { CollapsibleSection } from "./collapsible-section.tsx";
import { CardHead } from "./home-card-head.tsx";
import type { HomeItem } from "./home-items.ts";
import { Chevron, MailLines, Receipt, WhoLine } from "./home-mail-parts.tsx";
import type { ReceiptProps } from "./home-mail-parts.tsx";
import type { MailItem } from "./home-mail-stack.ts";
import { layout, surface } from "./home-mail-styles.ts";

// A card in a tray of its own, for all that is no mail; and a mail in the
// one tray of them all (home-mail-tray.tsx), which opens to the whole reply
// and folds to two lines, who it is from and what about. What was settled
// stays as a line, with Undo.

const styles = stylex.create({
  title: { margin: 0, fontWeight: font.weightNormal },
  // The whole first row opens and folds the mail; its parts ask how wide it is.
  press: {
    containerType: "inline-size",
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
  // Brought into view, a mail shows the receipt over it and the start of
  // its reply.
  mail: { scrollMarginBlock: `calc(${size.controlLg} + ${space["6"]}) 20rem` },
});

/** One card in a tray of its own: all of it while it waits, then the line it leaves. */
export const CardTray = ({
  item,
  receipt,
  ref,
  children,
}: {
  item: HomeItem;
  /** What became of it, once it left. */
  receipt: ReceiptProps | undefined;
  ref: Ref<HTMLElement>;
  children: ReactNode;
}) => (
  <article aria-label={item.title} ref={ref} {...stylex.props(surface.tray)}>
    <div {...stylex.props(surface.block, surface.raised)}>
      {receipt === undefined ? (
        <>
          <CardHead item={item} />
          {children}
        </>
      ) : (
        <Receipt {...receipt} heading />
      )}
    </div>
  </article>
);

/** Whether a mail among others is open, and what opens and folds it. */
export interface Disclosure {
  open: boolean;
  onChange: (open: boolean) => void;
}

/** What stands over a mail's body: what it is, among others as what opens and folds it. */
const MailHead = ({
  item,
  word,
  writer,
  disclosure,
}: {
  item: MailItem;
  word: string | undefined;
  writer: HomeWriter | undefined;
  disclosure: Disclosure | undefined;
}) =>
  disclosure === undefined ? (
    <Heading level={2} size="2xs" tabIndex={-1}>
      <WhoLine item={item} />
    </Heading>
  ) : (
    <h3 {...stylex.props(styles.title)}>
      <button
        aria-expanded={disclosure.open}
        onClick={() => {
          disclosure.onChange(!disclosure.open);
        }}
        type="button"
        {...stylex.props(
          styles.press,
          styles.mail,
          layout.edge,
          disclosure.open && styles.open,
          focusRingInset
        )}
      >
        <MailLines
          end={<Chevron turned={disclosure.open} />}
          item={item}
          word={disclosure.open ? undefined : word}
          writer={disclosure.open ? undefined : writer}
        />
      </button>
    </h3>
  );

/**
 * One mail: two lines that open to all of it, or what became of it. With no
 * others beside it (no `disclosure`) it is always open, and has the same
 * place on the page as it has among them.
 */
export const MailRow = ({
  item,
  word,
  writer,
  disclosure,
  receipt,
  ref,
  children,
}: {
  item: MailItem;
  /** What it still needs, for its folded lines. */
  word: string | undefined;
  /** The Soul that wrote its reply, for its folded lines too. */
  writer: HomeWriter | undefined;
  disclosure: Disclosure | undefined;
  receipt: ReceiptProps | undefined;
  ref: Ref<HTMLLIElement>;
  children: ReactNode;
}) => {
  const alone = disclosure === undefined;
  return (
    <li
      aria-label={alone ? undefined : item.title}
      data-home-mail={item.id}
      ref={ref}
      role={alone ? "presentation" : undefined}
      {...stylex.props(surface.block, surface.raised)}
    >
      {receipt === undefined ? (
        <MailHead
          disclosure={disclosure}
          item={item}
          word={word}
          writer={writer}
        />
      ) : (
        <Receipt {...receipt} heading={alone} />
      )}
      <CollapsibleSection
        open={receipt === undefined && (alone || disclosure.open)}
      >
        {children}
      </CollapsibleSection>
    </li>
  );
};
