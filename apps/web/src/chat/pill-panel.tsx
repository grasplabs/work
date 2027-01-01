import type { Look } from "@grasp-os/souls/design";
import { Button } from "@grasp-os/ui/components/button";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRef, useState } from "react";
import type { ReactNode } from "react";

import { PagePanel, PagePanelClose } from "../frame/page-panel.tsx";
import { PillHead } from "../souls/pill-head.tsx";
import { SoulHead } from "../souls/soul-head.tsx";
import { chatPill } from "./chat-bar.tsx";
import { ConnectionMark } from "./connection-mark.tsx";
import type { SourceName } from "./thread/sources.tsx";

// Whom a chat is with, on the pill over it, and what a press on that opens
// beside the chat: who it is and what it does, and under that whatever the
// bar puts there (soul-bar.tsx, stephen-bar.tsx).

/** The rows of a section of that panel. */
export const rows = stylex.create({
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // The section's card draws its edge.
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: space["1"],
    listStyleType: "none",
  },
  row: {
    [iconVars.size]: size.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    minHeight: "2.25rem",
    paddingBlock: space["2"],
    paddingInline: space["2"],
    borderRadius: radius.lg,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    textDecorationLine: "none",
  },
  leads: {
    backgroundColor: {
      default: "transparent",
      ":hover": { default: null, [media.hover]: colors.muted },
    },
  },
  what: { flexGrow: 1 },
  // A longer one goes on under itself, before the name beside it gives way.
  whole: { flexShrink: 0, maxWidth: "100%" },
  holds: {
    minWidth: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    textAlign: "end",
    color: colors.mutedForeground,
  },
  stands: {
    flexShrink: 0,
    fontSize: font.textXs,
    color: colors.mutedForeground,
  },
});

const styles = stylex.create({
  // Forced colours drop the fill: an edge keeps the button plain to see.
  pill: {
    borderWidth: { default: 0, [media.forcedColors]: 1 },
    borderStyle: "solid",
    borderColor: {
      default: "currentColor",
      [media.forcedColors]: "ButtonText",
    },
  },
  // It comes out from under the name's end as the pill is pointed at.
  more: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    overflow: "hidden",
    width: {
      default: 0,
      [stylex.when.ancestor(":hover")]: "0.875rem",
      [stylex.when.ancestor(":focus-visible")]: "0.875rem",
    },
    marginInlineStart: {
      default: "-0.375rem",
      [stylex.when.ancestor(":hover")]: "-0.125rem",
      [stylex.when.ancestor(":focus-visible")]: "-0.125rem",
    },
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover")]: 1,
      [stylex.when.ancestor(":focus-visible")]: 1,
    },
    color: "inherit",
    transitionProperty: "width, margin-inline-start, opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  who: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["1"],
    textAlign: "center",
    paddingBlock: `${space["8"]} ${space["4"]}`,
  },
  does: {
    margin: 0,
    marginBlockStart: space["2"],
    maxWidth: "20rem",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    textWrap: "pretty",
  },
  page: { marginBlockStart: space["3"] },
});

/** What the chat read, by name; what the page can't name stays out. */
export const ReadSources = ({
  ids,
  names,
}: {
  ids: readonly string[];
  names: ReadonlyMap<string, SourceName>;
}) => {
  const { t } = useLingui();
  const known = ids.flatMap((id) => {
    const source = names.get(id);
    return source === undefined ? [] : [{ id, source }];
  });
  return known.length === 0 ? null : (
    <SidePanelSection title={t`Sources`}>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(rows.list)}
      >
        {known.map(({ id, source }) => (
          <li key={id} {...stylex.props(rows.row)}>
            <ConnectionMark source={source} />
            <span {...stylex.props(rows.name)}>{source.name}</span>
          </li>
        ))}
      </ul>
    </SidePanelSection>
  );
};

/** The pill, and the panel it opens. */
export const PillPanel = ({
  look,
  mood,
  name,
  role,
  does,
  action,
  children,
}: {
  look: Look | "stephen";
  mood: "paused" | "watching";
  name: string;
  role: string;
  /** What it does, in a sentence or two. */
  does: string;
  /** The link under that; none where there is nowhere to go. */
  action?: ReactNode;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const pill = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const about = t`About ${name}`;
  return (
    <>
      <button
        aria-expanded={open}
        aria-label={about}
        onClick={() => {
          setOpen(!open);
        }}
        ref={pill}
        type="button"
        {...stylex.props(
          chatPill,
          styles.pill,
          stylex.defaultMarker(),
          focusRing
        )}
      >
        <PillHead look={look} mood={mood} />
        <span {...stylex.props(rows.name)}>{name}</span>
        <span aria-hidden="true" {...stylex.props(styles.more)}>
          <Icon icon={ChevronRightIcon} />
        </span>
      </button>
      <PagePanel
        byRequest
        finalFocus={() => pill.current}
        label={about}
        onOpenChange={setOpen}
        open={open}
      >
        <SidePanel aria-label={about}>
          <PagePanelClose
            onClose={() => {
              setOpen(false);
            }}
          />
          <SidePanelContent>
            <div {...stylex.props(styles.who)}>
              <SoulHead look={look} mood={mood} size="xl" />
              <Text size="lg" weight="medium">
                {name}
              </Text>
              <Text color="muted" size="sm">
                {role}
              </Text>
              <p {...stylex.props(styles.does)}>{does}</p>
              {action === undefined ? null : (
                <Button
                  asChild
                  size="sm"
                  style={styles.page}
                  variant="secondary"
                >
                  {action}
                </Button>
              )}
            </div>
            {children}
          </SidePanelContent>
        </SidePanel>
      </PagePanel>
    </>
  );
};
