import type { CatalogGroup } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ConnectionWorkflows } from "@grasp-os/shared/workflows";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  ChevronRightIcon,
  EllipsisIcon,
  Icon,
  LockIcon,
  PlusIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { formatList, formatNumber } from "../format.ts";
import { useAppOf } from "./app-of.tsx";
import type { AppState } from "./app/model.ts";
import { useAppIntegrationWords } from "./app/words.ts";
import { canConnect, ConnectDialog, waitsForAdmin } from "./connect-dialog.tsx";
import { fixOf } from "./fix.ts";
import {
  aboutOf,
  isNotOffered,
  useNotOfferedTip,
} from "./integration-facts.ts";
import type { Integration } from "./integrations.ts";
import { ProviderMark } from "./provider-mark.tsx";

// A connector on the Connectors page as one calm row, the skills library's (brain/skill-row.tsx):
// its mark, its name and one line of what it is for (or why it is recommended), and at its end one
// quiet control. The row opens the connector's own page. At its end: for a connected one, ⋯, which
// opens it in the panel over the list; for one this person can connect, +, which opens the connect
// dialog; for one an admin connects, a lock that says so. A word beside the name asks for attention
// only where something needs someone, in amber; one not offered is muted instead and says why on
// hover or focus. Rows stand one to four to a line by the page's width, edgeless until the pointer
// lights one, their words on the section title's start; a line's rows share its height, so the
// grid stays even. A kind shows its first rows, then one line that names what follows and opens
// the kind whole.

/** How many rows a kind shows on the overview before its line that opens the rest. */
export const rowsShown = 6;

/** Opens a connector in the panel over the list, by its key, growing from its row. */
export type OpenApp = (key: string, row: HTMLElement | null) => void;

const ring = `${sizes.ringWidth} solid ${colors.ring}`;

// How many rows stand to a line, by the page's room (not the window: the sidebar and a docked chat
// take from it): three on a laptop's or desktop's page, sidebar open or not; four only on a
// widescreen's; two and one as it narrows.
const columns = (count: number) => `repeat(${count}, minmax(0, 1fr))`;

const styles = stylex.create({
  room: { containerType: "inline-size", width: "100%", minWidth: 0 },
  // The rows' insides stand on the titles' start: the grid reaches past the column by their padding.
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: columns(1),
      "@container (44rem <= width < 60rem)": columns(2),
      "@container (60rem <= width < 100rem)": columns(3),
      "@container (width >= 100rem)": columns(4),
    },
    columnGap: space["6"],
    rowGap: space["1"],
    margin: 0,
    marginInline: `calc(-1 * ${space["3"]})`,
    padding: 0,
    listStyle: "none",
  },
  item: { display: "grid", minWidth: 0 },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    paddingInlineEnd: space["2"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": { default: "transparent", [media.hover]: colors.muted },
      ":focus-within": colors.muted,
    },
    transitionProperty: "background-color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // One not offered has no trailing control, so its link covers the whole row for hover and focus.
  rowMuted: { paddingInlineEnd: 0 },
  // The row's press: the mark and the words, the whole row but its end.
  open: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    flexGrow: 1,
    minWidth: 0,
    paddingBlock: space["2"],
    paddingInlineStart: space["3"],
    borderRadius: radius.xl,
    color: colors.foreground,
    textDecorationLine: "none",
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: `calc(-1 * ${sizes.ringWidth})`,
  },
  openMuted: { paddingInlineEnd: space["3"] },
  mark: { display: "inline-flex", flexShrink: 0 },
  // Muted inside the link, leaving the link's own focus ring at full strength.
  markMuted: { opacity: sizes.opacityDisabled, filter: "grayscale(1)" },
  words: { display: "grid", flexGrow: 1, minWidth: 0 },
  wordsMuted: { opacity: sizes.opacityDisabled },
  titleLine: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  title: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
  },
  description: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // Beside the name: a dot and a word in amber where it needs someone.
  note: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 0,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.warning,
    whiteSpace: "nowrap",
  },
  dot: {
    width: "6px",
    height: "6px",
    borderRadius: radius.full,
    flexShrink: 0,
    forcedColorAdjust: "none",
    backgroundColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
  },
  end: { display: "inline-flex", flexShrink: 0, alignItems: "center" },
  // The row's trailing icon control (+, ⋯, or lock): no background box on hover — only the icon
  // ink deepens quietly inside the row's own surface.
  endButton: {
    display: "inline-grid",
    placeItems: "center",
    width: sizes.controlSm,
    height: sizes.controlSm,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: "transparent",
    color: {
      default: colors.mutedForeground,
      ":hover": {
        default: colors.mutedForeground,
        [media.hover]: colors.foreground,
      },
      ":focus-visible": colors.foreground,
    },
    [iconVars.size]: sizes.iconSm,
    cursor: "pointer",
    outline: { default: "none", ":focus-visible": ring },
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // A section: its title, maybe its line, then its rows.
  section: { display: "grid", gap: space["3"], minWidth: 0 },
  // A section the catalog follows: a hairline under it, with room above the line.
  divided: {
    paddingBlockEnd: space["8"],
    borderBlockEnd: `${sizes.hairline} solid ${colors.border}`,
  },
  head: { display: "grid", gap: space["1"], minWidth: 0 },
  heading: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  count: {
    fontSize: font.textSm,
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  // A kind's title opens it whole: its words, then a chevron that leans on under the pointer.
  headingLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    color: "inherit",
    textDecorationLine: "none",
    borderRadius: radius.sm,
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: sizes.ringOffset,
  },
  chevron: {
    display: "inline-flex",
    color: colors.mutedForeground,
    [iconVars.size]: sizes.iconSm,
    transitionProperty: "transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
    transform: {
      default: "none",
      ":dir(rtl)": "scaleX(-1)",
    },
  },
  chevronLit: {
    transform: {
      default: "translateX(2px)",
      ":dir(rtl)": "scaleX(-1) translateX(2px)",
      [media.reducedMotion]: "none",
    },
  },
  lineDescription: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // The line that opens the rest: plain muted words on the rows' start, darker under the pointer.
  more: {
    justifySelf: "start",
    marginBlockStart: space["1"],
    paddingBlock: space["1"],
    borderRadius: radius.sm,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: {
      default: colors.mutedForeground,
      ":hover": {
        default: colors.mutedForeground,
        [media.hover]: colors.foreground,
      },
    },
    textDecorationLine: "none",
    outline: { default: "none", ":focus-visible": ring },
    outlineOffset: sizes.ringOffset,
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
});

/** The word beside a row's name, where something needs someone. */
export const useNoteOf = (identity: Pick<Identity, "role" | "userId">) => {
  const { t } = useLingui();
  const words = useAppIntegrationWords();
  return (
    integration: Integration,
    state: AppState | undefined
  ): { text: string } | undefined => {
    if (state === "needs-you") {
      return { text: words.needsYou };
    }
    if (state === "sign-in") {
      return { text: t`Needs sign-in` };
    }
    if (state === "reconnect") {
      // One an admin connects again, which this person can't, waits for them.
      return {
        text:
          fixOf(integration, identity) === "none"
            ? t`Waiting for an admin`
            : words.needsConnect,
      };
    }
    return undefined;
  };
};

/** What stands at a row's end: ⋯ for a connected one, + to connect, or a lock where an admin does. */
const RowEnd = ({
  integration,
  identity,
  onOpen,
}: {
  integration: Integration;
  identity: Identity;
  onOpen: OpenApp;
}) => {
  const { t } = useLingui();
  // Held above the swap below, so the dialog stays as the row changes.
  const [connecting, setConnecting] = useState(false);
  const app = integration.name;
  if (integration.connections.length > 0) {
    return (
      <button
        aria-label={t`Quick view ${app}`}
        onClick={(event) => {
          onOpen(
            integration.key,
            event.currentTarget.closest<HTMLElement>("[data-connector-row]")
          );
        }}
        type="button"
        {...stylex.props(styles.endButton)}
      >
        <Icon icon={EllipsisIcon} />
      </button>
    );
  }
  if (canConnect(integration, identity)) {
    return (
      <>
        <button
          aria-label={t`Connect ${app}`}
          onClick={() => {
            setConnecting(true);
          }}
          type="button"
          {...stylex.props(styles.endButton)}
        >
          <Icon icon={PlusIcon} />
        </button>
        <ConnectDialog
          identity={identity}
          integration={integration}
          onOpenChange={setConnecting}
          open={connecting}
        />
      </>
    );
  }
  if (waitsForAdmin(integration, identity) && integration.offered) {
    const why = t`An admin connects this for the company.`;
    return (
      // An icon button as the info mark (`frame/info-tip.tsx`): the keyboard
      // reaches it, and a tap on a phone opens what it says.
      <Tooltip toggleable>
        <TooltipTrigger asChild>
          <button
            aria-label={why}
            type="button"
            {...stylex.props(styles.endButton)}
          >
            <Icon icon={LockIcon} />
          </button>
        </TooltipTrigger>
        <TooltipContent>{why}</TooltipContent>
      </Tooltip>
    );
  }
  return null;
};

/** One connector as a row: its mark, its name and one line, and its one control. */
export const ConnectorRow = ({
  integration,
  identity,
  uses,
  fact,
  onOpen,
}: {
  integration: Integration;
  identity: Identity;
  /** Which workflows use each connection, once read. */
  uses?: readonly ConnectionWorkflows[] | undefined;
  /** The line under its name in place of what it is for: why it is recommended. */
  fact?: ReactNode;
  onOpen: OpenApp;
}) => {
  const appOf = useAppOf(identity);
  const noteOf = useNoteOf(identity);
  const notOfferedTip = useNotOfferedTip(identity);
  const app = appOf(integration, { size: "default", uses });
  const note = noteOf(integration, app.connection?.state);
  const notOffered = isNotOffered(integration);
  const line =
    fact ??
    aboutOf(integration) ??
    (integration.products === undefined
      ? undefined
      : formatList(integration.products));
  const open = (
    <Link
      params={{ integration: integration.key }}
      to="/connectors/$integration"
      {...stylex.props(styles.open, notOffered && styles.openMuted)}
    >
      <span {...stylex.props(styles.mark, notOffered && styles.markMuted)}>
        <ProviderMark
          id={integration.id}
          logo={integration.logo}
          name={integration.name}
          size="default"
        />
      </span>
      <span {...stylex.props(styles.words, notOffered && styles.wordsMuted)}>
        <span {...stylex.props(styles.titleLine)}>
          <span {...stylex.props(styles.title)}>{integration.name}</span>
          {note === undefined ? null : (
            <span {...stylex.props(styles.note)}>
              <span aria-hidden="true" {...stylex.props(styles.dot)} />
              {note.text}
            </span>
          )}
        </span>
        {line === undefined ? null : (
          <span {...stylex.props(styles.description)}>{line}</span>
        )}
      </span>
    </Link>
  );
  return (
    <div
      data-connector-row=""
      data-not-offered={notOffered ? "" : undefined}
      {...stylex.props(styles.row, notOffered && styles.rowMuted)}
    >
      {notOffered ? (
        <Tooltip>
          <TooltipTrigger asChild>{open}</TooltipTrigger>
          <TooltipContent>{notOfferedTip}</TooltipContent>
        </Tooltip>
      ) : (
        <>
          {open}
          <span {...stylex.props(styles.end)}>
            <RowEnd
              identity={identity}
              integration={integration}
              onOpen={onOpen}
            />
          </span>
        </>
      )}
    </div>
  );
};

/**
 * A section of the Connectors page: its title, which opens its kind whole where it names one
 * (`group`), its count, its line, and what it holds.
 */
export const ConnectorSection = ({
  title,
  count,
  description,
  group,
  divided = false,
  children,
}: {
  title: string;
  count?: number;
  description?: string;
  /** The kind it shows a few of: its title opens it whole. */
  group?: CatalogGroup;
  /** A hairline under it, where the catalog follows. */
  divided?: boolean;
  children: ReactNode;
}) => {
  const id = useId();
  const [lit, setLit] = useState(false);
  return (
    <section
      aria-labelledby={id}
      {...stylex.props(styles.section, divided && styles.divided)}
    >
      <div {...stylex.props(styles.head)}>
        <h2 id={id} {...stylex.props(styles.heading)}>
          {group === undefined ? (
            title
          ) : (
            <Link
              from="/connectors/"
              onBlur={() => {
                setLit(false);
              }}
              onFocus={() => {
                setLit(true);
              }}
              onPointerEnter={() => {
                setLit(true);
              }}
              onPointerLeave={() => {
                setLit(false);
              }}
              search={(last) => ({ ...last, group, show: undefined })}
              to="."
              {...stylex.props(styles.headingLink)}
            >
              {title}
              <span
                aria-hidden="true"
                {...stylex.props(styles.chevron, lit && styles.chevronLit)}
              >
                <Icon icon={ChevronRightIcon} />
              </span>
            </Link>
          )}
          {count === undefined ? null : (
            <span {...stylex.props(styles.count)}>{formatNumber(count)}</span>
          )}
        </h2>
        {description === undefined ? null : (
          <p {...stylex.props(styles.lineDescription)}>{description}</p>
        )}
      </div>
      {children}
    </section>
  );
};

/**
 * Rows of connectors, one to four to a line by the room there is, as one list named `label`. With `group`,
 * the first `rowsShown`, then a line naming the next two and how many more, which opens the kind
 * whole.
 */
export const ConnectorRows = ({
  label,
  rows,
  group,
}: {
  label: string;
  /** Each row, with its name for the line that names what follows. */
  rows: readonly { key: string; name: string; row: ReactNode }[];
  group?: CatalogGroup;
}) => {
  const { t } = useLingui();
  const cut = group !== undefined && rows.length > rowsShown;
  const shown = cut ? rows.slice(0, rowsShown) : rows;
  const hidden = cut ? rows.slice(rowsShown) : [];
  const named = hidden.slice(0, 2).map(({ name }) => name);
  const rest = hidden.length - named.length;
  const list = formatList(
    rest === 0
      ? named
      : [...named, plural(rest, { one: "# more", other: "# more" })]
  );
  return (
    <>
      <div {...stylex.props(styles.room)}>
        <ul aria-label={label} {...stylex.props(styles.grid)}>
          {shown.map(({ key, row }) => (
            <li key={key} {...stylex.props(styles.item)}>
              {row}
            </li>
          ))}
        </ul>
      </div>
      {hidden.length === 0 || group === undefined ? null : (
        <Link
          from="/connectors/"
          search={(last) => ({ ...last, group, show: undefined })}
          to="."
          {...stylex.props(styles.more)}
        >
          {t({ message: `See ${list}`, context: "connectors not shown yet" })}
        </Link>
      )}
    </>
  );
};
