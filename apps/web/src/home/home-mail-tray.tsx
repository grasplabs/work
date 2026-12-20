import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Heading } from "@grasp-os/ui/components/heading";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { CardSlot } from "./home-card-slot.tsx";
import type { DepartStage } from "./home-departed.ts";
import { OutcomeMark } from "./home-mail-parts.tsx";
import { mailSlot } from "./home-mail-stack.ts";
import type { useMailStack } from "./home-mail-stack.ts";
import { layout, surface } from "./home-mail-styles.ts";
import { useRestsIn } from "./use-rests-in.ts";
import { useSettledScroll } from "./use-settled-scroll.ts";

// All of Home's mail in one tray: over it how it stands and Expand all, and
// each mail a white card of its own (home-mail-card.tsx). One that was sent
// or put aside stays as a line, with Undo, and the next one opens. Once all
// of it left, the head says what became of it. A single mail has no such
// head: the tray is that mail's card.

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
  mails: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
});

/** What opens and folds the mail of `id` in `box`, or the line it left: what focus and scrolling land on. */
export const mailToggle = (box: HTMLElement | null, id: string) =>
  box
    ?.querySelector(`[data-home-mail="${CSS.escape(id)}"]`)
    ?.querySelector<HTMLElement>(
      "h3 button[aria-expanded], [data-home-receipt]"
    );

/** The tray of all mail. `children`: a MailRow for each. */
export const MailTray = ({
  card,
  stage,
  held,
  onRest,
  children,
}: {
  card: NonNullable<ReturnType<typeof useMailStack>["card"]>;
  /** Where its last mail is in its leave. */
  stage: DepartStage | undefined;
  /** The mouse rests where a mail just left: nothing scrolls until it goes. */
  held: boolean;
  /** Someone rests on it once all of it left: it stays while they do. */
  onRest: (rests: boolean) => void;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const tray = useRef<HTMLElement>(null);
  const { all, finished, grouped, landing, mark, progress, title, waiting } =
    card;
  useSettledScroll(held ? undefined : landing, tray, () =>
    landing?.id === undefined
      ? tray.current?.querySelector<HTMLElement>("h2")
      : mailToggle(tray.current, landing.id)
  );
  const rests = useRestsIn(tray, finished);
  useEffect(() => {
    onRest(rests);
    return () => {
      onRest(false);
    };
  }, [onRest, rests]);
  return (
    <CardSlot itemId={card.id} slot={mailSlot} stage={stage}>
      <article aria-label={title} ref={tray} {...stylex.props(surface.tray)}>
        {grouped ? (
          <div {...stylex.props(styles.head, layout.edge)}>
            <output {...stylex.props(styles.count)}>
              {mark === undefined ? null : <OutcomeMark mark={mark} />}
              <Heading level={2} size="2xs" tabIndex={-1}>
                {progress}
              </Heading>
            </output>
            {waiting > 1 ? (
              <span {...stylex.props(styles.all)}>
                <Button
                  onClick={() => {
                    card.onAll(!all);
                  }}
                  size="xs"
                  variant="ghost"
                >
                  {all ? t`Collapse all` : t`Expand all`}
                </Button>
              </span>
            ) : null}
          </div>
        ) : null}
        <ul
          aria-label={grouped ? t`Emails` : undefined}
          // Safari drops a list's role once its markers are hidden; a single mail is no list.
          role={grouped ? "list" : "presentation"}
          {...stylex.props(styles.mails)}
        >
          {children}
        </ul>
      </article>
    </CardSlot>
  );
};
