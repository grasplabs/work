import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { Card, CardDescription, CardTitle } from "@grasp-os/ui/components/card";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import { ChevronDownIcon, Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { PeekLead } from "./peek.tsx";

// The clean card (Strak), as Grasp reviewed it on 1 December: the app's
// mark on its tile (rested on, which app and which account), the title
// and one quiet line, then what it holds. No pill repeats what the mark
// says. Its text is three styles only: the card's title, the body, and
// muted meta (Damsko's CardTitle, text-sm, text-sm muted). Every card has
// a small state too: one line, the mark, the title and its key detail,
// which opens into the whole card.

const styles = stylex.create({
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
    padding: space["6"],
  },
  head: { display: "flex", alignItems: "center", gap: space["4"] },
  words: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    flexGrow: 1,
    minWidth: 0,
  },
  // The small state: one line, its press the whole row.
  compact: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    width: "100%",
    minWidth: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
  },
  compactWords: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
  },
  // The title gives way first, cut at its end; on a phone the detail goes.
  compactTitle: { flexShrink: 1, minWidth: 0 },
  cut: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  compactDetail: {
    display: { default: "block", "@media (max-width: 30rem)": "none" },
    flexShrink: 2,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  trigger: { display: "inline-flex", flexShrink: 0 },
  // Open, the chevron turns over to say it folds again.
  turned: { transform: "rotate(180deg)" },
});

/** An app the card's work is in: its mark, its name, and the account or a short line about it. */
export interface CleanApp {
  mark?: IconData | undefined;
  name: string;
  /** "sanne@noordkade.nl", "Noordkade workspace". */
  line: string;
  /** The app itself. */
  href: string;
}

/** What an app tile's hover card holds: the app and the account it reads. */
export const AppPeek = ({ app }: { app: CleanApp }) => (
  <PeekLead
    media={<BrandIcon logo={app.mark} name={app.name} size="sm" />}
    meta={app.line}
    name={app.name}
  />
);

/** The app's tile; rested on, which app it is and the account it reads. */
export const AppTile = ({
  app,
  size = "lg",
}: {
  app: CleanApp;
  size?: "xs" | "sm" | "lg";
}) => (
  <HoverCard>
    <HoverCardTrigger href={app.href} style={styles.trigger} variant="default">
      <BrandIcon logo={app.mark} name={app.name} size={size} />
    </HoverCardTrigger>
    <HoverCardContent width="content">
      <AppPeek app={app} />
    </HoverCardContent>
  </HoverCard>
);

/** The card's head: the app's tile, the title, and its one line. */
const Head = ({
  app,
  title,
  why,
}: {
  app: CleanApp;
  title: string;
  why: string;
}) => (
  <div {...stylex.props(styles.head)}>
    <AppTile app={app} />
    <span {...stylex.props(styles.words)}>
      <CardTitle>{title}</CardTitle>
      <CardDescription>{why}</CardDescription>
    </span>
  </div>
);

/**
 * A clean card. Given `detail`, it can stand small: one line with the
 * mark, the title and the detail, a press that opens it whole; `small`
 * is where it starts.
 */
export const CleanCard = ({
  app,
  title,
  why,
  detail,
  small = false,
  children,
}: {
  app: CleanApp;
  title: string;
  why: string;
  /** The small state's key detail ("3 pages · due Friday"). */
  detail?: string;
  small?: boolean;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(!small);
  if (!open && detail !== undefined) {
    return (
      <Card asChild padding="none">
        <li>
          <div {...stylex.props(styles.compact)}>
            <AppTile app={app} size="sm" />
            <span {...stylex.props(styles.compactWords)}>
              <span {...stylex.props(styles.compactTitle)}>
                <CardTitle>
                  <span {...stylex.props(styles.cut)}>{title}</span>
                </CardTitle>
              </span>
              <span {...stylex.props(styles.compactDetail)}>
                <CardDescription>
                  <span {...stylex.props(styles.cut)}>{detail}</span>
                </CardDescription>
              </span>
            </span>
            <Button
              aria-expanded={false}
              aria-label={t({
                message: `Open ${title}`,
                context: "opens a small card whole",
              })}
              onClick={() => {
                setOpen(true);
              }}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={ChevronDownIcon} />
            </Button>
          </div>
        </li>
      </Card>
    );
  }
  return (
    <Card asChild padding="none">
      <li>
        <div {...stylex.props(styles.body)}>
          <div {...stylex.props(styles.head)}>
            <span {...stylex.props(styles.words)}>
              <Head app={app} title={title} why={why} />
            </span>
            {detail === undefined ? null : (
              <Button
                aria-expanded
                aria-label={t({
                  message: `Fold ${title}`,
                  context: "folds a card to one line",
                })}
                onClick={() => {
                  setOpen(false);
                }}
                size="icon-sm"
                variant="ghost"
              >
                <span {...stylex.props(styles.trigger, styles.turned)}>
                  <Icon icon={ChevronDownIcon} />
                </span>
              </Button>
            )}
          </div>
          {children}
        </div>
      </li>
    </Card>
  );
};
