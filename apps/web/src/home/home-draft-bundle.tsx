import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import { Heading } from "@grasp-os/ui/components/heading";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

import { arrival } from "./collapsible-section.tsx";
import { cardStyles } from "./home-card-styles.ts";
import { OutcomeMark } from "./home-mail-parts.tsx";
import type { useMailStack } from "./home-mail-stack.ts";
import { layout, surface } from "./home-mail-styles.ts";
import { useRestsIn } from "./use-rests-in.ts";
import { useSettledScroll } from "./use-settled-scroll.ts";

// Several drafts in one tray: over them how they stand and Expand all, and
// each a white card of its own (home-mail-card.tsx). One that was sent or
// put aside stays as a line, with Undo, and the next one opens. Once all of
// them left, the head says what became of them, with the way on.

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
  drafts: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
});

/** The bundle's tray. `children`: a DraftRow for each of its drafts. */
export const DraftBundle = ({
  bundle,
  flash,
  leaving,
  onNext,
  onRest,
  children,
}: {
  bundle: NonNullable<ReturnType<typeof useMailStack>["bundle"]>;
  flash: boolean;
  /** All of it left and it fades out now. */
  leaving: boolean;
  /** On to the next item that waits, if one does. */
  onNext: (() => void) | undefined;
  /** Someone rests on it once all of it left: it stays while they do. */
  onRest: (rests: boolean) => void;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const tray = useRef<HTMLElement>(null);
  const { all, finished, landing, mark, progress, title, waiting } = bundle;
  useSettledScroll(landing, tray, () =>
    landing?.id === undefined
      ? tray.current?.querySelector<HTMLElement>("h2")
      : tray.current?.querySelector<HTMLElement>(
          `[data-home-draft="${CSS.escape(landing.id)}"] button[aria-expanded]`
        )
  );
  const rests = useRestsIn(tray, finished);
  useEffect(() => {
    onRest(rests);
    return () => {
      onRest(false);
    };
  }, [onRest, rests]);
  return (
    <li
      aria-hidden={leaving ? true : undefined}
      data-home-card-stage={finished ? "done" : "open"}
      data-home-item={bundle.id}
      data-home-mail=""
      inert={leaving}
      {...stylex.props(
        cardStyles.slot,
        !leaving && arrival.rise,
        leaving && cardStyles.slotLeaving
      )}
    >
      <div
        {...stylex.props(
          cardStyles.slotInner,
          leaving && cardStyles.slotClipping
        )}
      >
        <article
          aria-label={title}
          ref={tray}
          {...stylex.props(surface.tray, flash && cardStyles.flash)}
        >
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
                    bundle.onAll(!all);
                  }}
                  size="xs"
                  variant="ghost"
                >
                  {all ? t`Collapse all` : t`Expand all`}
                </Button>
              </span>
            ) : null}
            {finished && onNext !== undefined ? (
              <span {...stylex.props(layout.atEnd)}>
                <Button onClick={onNext} size="sm" variant="outline">
                  {t({
                    message: "Next",
                    context: "goes to the next item on Home",
                  })}
                </Button>
              </span>
            ) : null}
          </div>
          <ul
            aria-label={t`Drafts`}
            // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
            role="list"
            {...stylex.props(styles.drafts)}
          >
            {children}
          </ul>
        </article>
      </div>
    </li>
  );
};
