// An app's own page, in one centred column (46rem), read from the top, in two views: its overview,
// and its settings on their own (`view`), which Settings in the overview's head opens.
//
// The overview:
//   head      on the page's ground: the app's mark, its name and the host's one quiet line under it
//             (what kind of app it is, how it stands), and its actions at the line's end: connected,
//             the ⋯ that manages it, Settings and the host's main action (Try now); else Settings
//             and Connect, or for a member who can't, who does
//   hero      the host's: what to ask of the app
//   about     what the app is for, as body copy; the workflows and agents that use it, only when
//             something does; then the host's facts (Information) and its notices
//
// The settings, under the host's way back to the overview and a head of the mark, the name and
// "Settings" under it:
//   settings  whether it is offered (an admin), a setting of its own; one card, a row for each account it is connected with (the
//             account, who connected it and when, its state, and signing in again and disconnecting,
//             which wrap under the account on a phone); "What Grasp may do", one card, its presets
//             over every tool the first row (an admin's), its search the next, then each group of
//             tools a setting row with its three-way pill at its edge, a group opening in place to
//             its tools, each with a quiet Select (a member sees the words, not the controls); and
//             what the host adds (`children`): its notices, a connection's access
import { Button } from "@grasp-os/ui/components/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import {
  Item,
  ItemContent,
  ItemDetail,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import {
  ChevronRightIcon,
  EyeIcon,
  Icon,
  PencilIcon,
  SearchIcon,
  SettingsIcon,
  WandSparklesIcon,
  WorkflowIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size as sizes,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { Fragment, useId, useState } from "react";
import type { ReactNode } from "react";

import { useFollow } from "../follow-links.tsx";
import { SectionCard } from "../section-card.tsx";
import type { App, AppConnection, AppTool, AppToolChoice } from "./model.ts";
import {
  AppMark,
  asksConnect,
  canConnect,
  ChoiceWord,
  ConnectAction,
  groupChoice,
  GroupPills,
  ManageMenu,
  OfferSetting,
  StateWord,
  ToolPresets,
  ToolSelect,
  underChoice,
} from "./parts.tsx";
import type { AppActions } from "./parts.tsx";
import { rowFrame, RowFrame, SettingsRows } from "./rows.tsx";
import { choicesFor, groupTools, matches } from "./tools.ts";
import type { ToolGroup } from "./tools.ts";
import { useAppIntegrationWords } from "./words.ts";
import type { AppIntegrationWords } from "./words.ts";

/** The column's measure: an editorial width, centred. */
const COLUMN = "46rem";

const styles = stylex.create({
  // The column stands centred in the page.
  page: { position: "relative", isolation: "isolate", minWidth: 0 },
  column: {
    display: "grid",
    gap: space["8"],
    width: "100%",
    maxWidth: COLUMN,
    marginInline: "auto",
    minWidth: 0,
  },
  // The head, on the page's ground: the mark, the name and its one quiet line, and the actions at
  // the line's end, which go under the words on a phone.
  head: {
    display: "grid",
    gridTemplateColumns: {
      default: "auto minmax(0, 1fr) auto",
      [media.maxSm]: "auto minmax(0, 1fr)",
    },
    columnGap: space["4"],
    rowGap: space["4"],
    alignItems: "center",
  },
  headWords: { display: "grid", gap: space["1"], minWidth: 0 },
  headActions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: { default: "flex-end", [media.maxSm]: "flex-start" },
    gap: space["2"],
    gridColumn: { default: "auto", [media.maxSm]: "1 / -1" },
  },
  name: {
    margin: 0,
    fontFamily: font.serif,
    fontSize: font.headingMd,
    lineHeight: font.headingMdLine,
    fontWeight: font.weightNormal,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // What the app is for, under the hero: body copy, nothing round it.
  description: {
    margin: 0,
    maxWidth: "100%",
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    color: colors.foreground,
    textWrap: "pretty",
  },
  // A section of the page: its title over a hairline, its count quiet beside it.
  section: { display: "grid", gap: space["4"], minWidth: 0 },
  sectionTitle: {
    display: "flex",
    alignItems: "baseline",
    gap: space["2"],
    margin: 0,
    paddingBlockEnd: space["3"],
    borderBlockEnd: `${sizes.hairline} solid ${colors.border}`,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    outline: "none",
  },
  count: { color: colors.mutedForeground, fontWeight: font.weightNormal },
  // Settings, set apart from what the page tells: more room over it, and its own title.
  // The settings view: its parts with room between them, under the head.
  settings: { display: "grid", gap: space["6"], minWidth: 0 },
  // In the settings view's head, under the name: the word that says which view it is.
  view: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // Whether it is offered: a setting of its own, on the card's ground.
  offerRow: {
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderRadius: radius.base,
    cornerShape: radius.shape,
    boxShadow: `inset 0 0 0 ${sizes.hairline} ${colors.border}`,
    backgroundColor: colors.card,
  },
  // The search over the groups it finds in: the card's first row, across it, a hairline under it.
  search: {
    display: "block",
    paddingBlock: space["3"],
    paddingInline: space.tableCellInline,
    borderBlockEnd: `${sizes.hairline} solid ${colors.border}`,
  },
  // A block switch and the word of its state, before it.
  state: { display: "inline-flex", alignItems: "center", gap: space["3"] },
  // A control at the row's edge.
  edge: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: space["2"],
  },
  // A text select at a row's end: past its own end padding and the chevron's side bearing, so its
  // chevron's ink ends on the card's inset with the values in the rows around it.
  pull: {
    display: "inline-flex",
    marginInlineEnd: `calc(-1 * (${space["1"]} + ${sizes.iconSm} * 5 / 24))`,
  },
  // A row of one line: its words at the start, its control at the end, at any width.
  line: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["4"],
  },
  // A group and what it opened, a line between it and the group before.
  group: {
    borderBlockStartWidth: { default: sizes.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  // An open group's row: the ground of what it opened, so the two read as one.
  lineOpen: { backgroundColor: colors.muted },
  // A group's name side: the disclosure's chevron before its name and counts, the whole of it the toggle.
  toggle: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    marginInlineStart: `calc(-1 * ${space["1"]})`,
    paddingBlock: space["1"],
    paddingInline: space["1"],
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    textAlign: "start",
    cursor: "pointer",
  },
  chevron: {
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
    transitionProperty: "transform",
    transitionDuration: duration.hover,
    transform: { default: "none", ":dir(rtl)": "scaleX(-1)" },
  },
  chevronOpen: {
    transform: { default: "rotate(90deg)", ":dir(rtl)": "rotate(-90deg)" },
  },
  words: { display: "grid", minWidth: 0 },
  label: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  help: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  kind: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  // An open group's tools: one line each on the open group's ground, their names on the group's
  // name's line, a hairline between them, the last closing the group.
  tools: {
    margin: 0,
    padding: 0,
    listStyle: "none",
    backgroundColor: colors.muted,
    borderBlockStart: `${sizes.hairline} solid ${colors.border}`,
  },
  tool: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["4"],
    minHeight: space["10"],
    paddingBlock: space["1"],
    paddingInlineStart: `calc(${space.tableCellInline} + ${sizes.iconSm} + ${space["2"]})`,
    paddingInlineEnd: space.tableCellInline,
    borderBlockStart: {
      default: `${sizes.hairline} solid ${colors.border}`,
      ":first-child": "none",
    },
  },
  toolName: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  // A tool's name, and under it why its choice can't stand, where it can't.
  toolWords: { display: "grid", minWidth: 0 },
  toolText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  // A tool's kind, as a small badge before its name: sage for one that reads, amber for one that
  // asks before it changes something.
  toolKind: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    gap: space["1"],
    paddingBlock: "1px",
    paddingInline: space["2"],
    borderRadius: radius.full,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
    [iconVars.size]: "0.75rem",
    [iconVars.stroke]: sizes.iconStroke,
    boxShadow: {
      default: "none",
      [media.forcedColors]: "inset 0 0 0 1px CanvasText",
    },
  },
  readKind: {
    backgroundColor: `color-mix(in oklch, ${colors.pine} 9%, ${colors.muted})`,
    color: colors.pine,
  },
  asksKind: {
    backgroundColor: `color-mix(in oklch, ${colors.warning} 12%, ${colors.muted})`,
    color: colors.warning,
  },
  // What a tool does, quiet under its name, on one line.
  toolNote: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  quiet: {
    margin: 0,
    paddingBlock: space["3"],
    paddingInline: space["4"],
    color: colors.mutedForeground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  // The accounts: one grid for every row, so each row's state stands in one column at the same x and
  // its actions in the column after; the rows are its subgrid. Measured by the card's own width: under
  // 28rem the actions wrap under the words, at their start.
  accountsBox: { containerType: "inline-size" },
  accounts: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) auto auto",
      "@container (width < 28rem)": "minmax(0, 1fr) auto",
    },
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // An account's row: the setting row's height and sides, a hairline over every row but the first.
  account: {
    display: "grid",
    gridColumn: "1 / -1",
    gridTemplateColumns: "subgrid",
    alignItems: "center",
    columnGap: space["4"],
    rowGap: space["2"],
    borderBlockStartWidth: { default: sizes.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  accountWords: { display: "grid", minWidth: 0 },
  // The account, on one line: a long address ends in an ellipsis, never breaks.
  accountName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  // Its state: the dot and its word on one line, at any width, on the row's middle with its actions.
  accountState: {
    display: "inline-flex",
    alignSelf: "center",
    whiteSpace: "nowrap",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  accountActions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: {
      default: "flex-end",
      "@container (width < 28rem)": "flex-start",
    },
    gap: space["2"],
    gridColumn: { default: "auto", "@container (width < 28rem)": "1 / -1" },
  },
  // Who can use it, wrapped under the account: its word starts on the account's own start.
  who: {
    display: "inline-flex",
    marginInlineStart: {
      default: 0,
      "@container (width < 28rem)": `calc(-1 * ${space["2"]})`,
    },
  },
});

/** Every prop an AppPage takes. */
export interface AppPageProps extends AppActions {
  app: App;
  /** The person may change what Grasp may do and who uses it (an admin). */
  editable?: boolean;
  /** A change of what Grasp may do with some tools: the host keeps it. */
  onToolsChange?: (
    changes: readonly { id: string; choice: AppToolChoice }[]
  ) => void;
  /**
   * At the end of "What Grasp may do"'s title: the host's control that picks which connection's
   * choices it shows, where there is a choice; nothing where the account row above already says.
   */
  toolsHead?: ReactNode;
  /** The host's notices across the card, above its groups (`RowAlert`): what to do before anything works. */
  toolsNotes?: ReactNode;
  /**
   * Blocks a tool over every connection, or lets it through again: with it, the card is the admin's
   * block view, a switch on each tool (on while `AppTool.unavailable` is `blocked`, and pressed
   * only while `editable`) and none on a group. The switch saves through it (its `onSave`): it
   * holds still while the promise runs and turns once it resolves, so the host shows the tool
   * blocked by then; a rejection leaves it where it was, marked as failed. The host keeps it.
   */
  onBlock?: (id: string, blocked: boolean) => Promise<unknown>;
  /** A change of who may use an account: the host keeps it. Without it, who may use it is shown as words. */
  onForWhomChange?: (
    forWhom: AppConnection["forWhom"],
    connection: AppConnection
  ) => void;
  /**
   * An account row's own actions, in place of Sign in again and Disconnect from `onSignIn` and
   * `onDisconnect`: the host's triggers, so the dialogs they open grow from them.
   */
  accountActions?: (connection: AppConnection) => ReactNode;
  /** A line of the host's under an account's words: a notice of what can be done to it. */
  accountNote?: (connection: AppConnection) => ReactNode;
  /** What the host adds under the settings view's own sections, in the same column: a connection's access. */
  children?: ReactNode;
  /** Whether the app is offered in the organization. With `onOfferedChange`, a setting of its own at the top of the settings (an admin). */
  offered?: boolean;
  /** A change of whether it is offered: the host keeps it. */
  onOfferedChange?: (offered: boolean) => void;
  /**
   * Whether members connect accounts of their own, so the offer's words say they sign in; else they
   * use the connections an admin shares. @default false
   */
  membersConnect?: boolean;
  /**
   * A connection keeps at least one tool allowed (a Composio toolkit's): the presets offer no Turn
   * all off. @default false
   */
  requiresOneTool?: boolean;
  /** Which view the page shows: its overview, or its settings alone. @default "overview" */
  view?: "overview" | "settings";
  /**
   * The host's link to the settings view, drawn as the overview head's Settings button: given the
   * button's words, it returns the one link that holds them.
   */
  settingsLink?: (words: ReactNode) => ReactNode;
  /** Over the settings view's head: the host's way back to the overview. */
  back?: ReactNode;
  /** The host's notices, in either view: why the page can't say all it would. */
  notices?: ReactNode;
  /** The one quiet line under the name: what kind of app it is, and how it stands. */
  meta?: ReactNode;
  /** The host's main action for a connected app, last at the head's end (Try now). */
  primary?: ReactNode;
  /** Under the head: the host's showcase of what to ask of the app. */
  hero?: ReactNode;
  /** After what uses it: the host's facts about the app (Information). */
  about?: ReactNode;
}

/** Why a tool, or every tool of a group, can't be chosen: blocked, or its kind of access off. */
const Unavailable = ({
  blocked,
  words,
}: {
  blocked: boolean;
  words: AppIntegrationWords;
}) => (
  <span {...stylex.props(styles.help)}>
    {blocked ? words.blockedWord : words.unavailableWord}
  </span>
);

/** One tool's control: its switch in the block view, its choice, or why it has none. */
const ToolControl = ({
  tool,
  editable,
  connected,
  words,
  onChange,
  onBlock,
}: {
  tool: AppTool;
  editable: boolean;
  connected: boolean;
  words: AppIntegrationWords;
  onChange: (choice: AppToolChoice) => void;
  onBlock: ((blocked: boolean) => Promise<unknown>) | undefined;
}) => {
  if (onBlock !== undefined) {
    // On while it is blocked, and said in words beside it, as Stephen's
    // "Outside Grasp" says its state: the view is for blocking.
    const blocked = tool.unavailable === "blocked";
    return (
      <span {...stylex.props(styles.state)}>
        <Text as="span" size="sm" color="muted">
          {blocked ? words.blockedState : words.notBlockedState}
        </Text>
        <Switch
          aria-label={words.blockTool(tool.name)}
          checked={blocked}
          disabled={!editable}
          onSave={onBlock}
        />
      </span>
    );
  }
  if (!connected) {
    return null;
  }
  if (tool.unavailable !== undefined) {
    return (
      <Unavailable blocked={tool.unavailable === "blocked"} words={words} />
    );
  }
  return editable ? (
    <ToolSelect tool={tool} words={words} onChange={onChange} />
  ) : (
    <ChoiceWord choice={tool.choice} words={words} />
  );
};

/** One tool, under its opened group: its name, whether it reads or changes, and what Grasp may do. */
const ToolLine = ({
  tool,
  editable,
  connected,
  words,
  onChange,
  onBlock,
}: {
  tool: AppTool;
  editable: boolean;
  connected: boolean;
  words: AppIntegrationWords;
  onChange: (choice: AppToolChoice) => void;
  onBlock: ((blocked: boolean) => Promise<unknown>) | undefined;
}) => {
  const reads = tool.kind === "read";
  // What it does, under its name, where its catalogue says more than its name.
  const note =
    tool.description === undefined ||
    tool.description.trim() === "" ||
    tool.description === tool.name
      ? undefined
      : tool.description;
  // A choice kept that it can't take now: said under its name, as its
  // Select shows it.
  const stale =
    connected &&
    onBlock === undefined &&
    tool.unavailable === undefined &&
    !choicesFor(tool).includes(tool.choice);
  const selects =
    connected &&
    editable &&
    onBlock === undefined &&
    tool.unavailable === undefined;
  return (
    <li data-slot="app-tool" {...stylex.props(styles.tool)}>
      <span {...stylex.props(styles.toolWords)}>
        <span {...stylex.props(styles.toolName)}>
          <span
            {...stylex.props(
              styles.toolKind,
              reads ? styles.readKind : styles.asksKind
            )}
          >
            <Icon icon={reads ? EyeIcon : PencilIcon} />
            {reads ? words.readBadge : words.asksBadge}
          </span>
          <span {...stylex.props(styles.toolText)}>{tool.name}</span>
        </span>
        {note === undefined ? null : (
          <span {...stylex.props(styles.toolNote)} title={note}>
            {note}
          </span>
        )}
        {stale ? (
          <span {...stylex.props(styles.help)}>{words.staleNote}</span>
        ) : null}
      </span>
      <span {...stylex.props(styles.edge, selects && styles.pull)}>
        <ToolControl
          tool={tool}
          editable={editable}
          connected={connected}
          words={words}
          onChange={onChange}
          onBlock={onBlock}
        />
      </span>
    </li>
  );
};

/** One group: a setting row with its Select and its disclosure, and its tools under it when open. */
const GroupLine = ({
  group,
  open,
  onOpen,
  shown,
  editable,
  connected,
  words,
  onChange,
  onBlock,
}: {
  group: ToolGroup;
  open: boolean;
  onOpen: (open: boolean) => void;
  /** The tools shown when it is open: all, or those a search found. */
  shown: readonly AppTool[];
  editable: boolean;
  connected: boolean;
  words: AppIntegrationWords;
  onChange: (changes: readonly { id: string; choice: AppToolChoice }[]) => void;
  onBlock: ((id: string, blocked: boolean) => Promise<unknown>) | undefined;
}) => {
  const name = group.name ?? words.other;
  const control = editable ? (
    <GroupPills
      group={group}
      label={name}
      words={words}
      onChange={(next) => {
        onChange(underChoice(group, next));
      }}
    />
  ) : (
    <ChoiceWord choice={groupChoice(group)} words={words} />
  );
  // Before it is connected nothing is set: the counts alone, as in the
  // block view. A group none of whose tools can be chosen says why.
  let choice: ReactNode = null;
  if (connected && onBlock === undefined) {
    choice =
      group.open.length > 0 ? (
        control
      ) : (
        <Unavailable
          blocked={group.tools.every(
            ({ unavailable }) => unavailable === "blocked"
          )}
          words={words}
        />
      );
  }
  const toolsId = useId();
  return (
    <div
      data-slot="app-group"
      data-open={open ? "" : undefined}
      {...stylex.props(styles.group)}
    >
      <RowFrame data-state={open ? "open" : undefined} inner={[styles.line]}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={toolsId}
          onClick={() => {
            onOpen(!open);
          }}
          {...stylex.props(styles.toggle, focusRing)}
        >
          <span
            aria-hidden="true"
            {...stylex.props(styles.chevron, open && styles.chevronOpen)}
          >
            <Icon icon={ChevronRightIcon} />
          </span>
          <span {...stylex.props(styles.words)}>
            <span {...stylex.props(styles.label)}>{name}</span>
            <span {...stylex.props(styles.help)}>
              {words.counts(group.reads, group.writes)}
            </span>
          </span>
        </button>
        <span {...stylex.props(styles.edge)}>{choice}</span>
      </RowFrame>
      {open ? (
        <ul id={toolsId} aria-label={name} {...stylex.props(styles.tools)}>
          {shown.map((tool) => (
            <ToolLine
              key={tool.id}
              tool={tool}
              editable={editable}
              connected={connected}
              words={words}
              onChange={(next) => {
                onChange([{ id: tool.id, choice: next }]);
              }}
              onBlock={
                onBlock === undefined
                  ? undefined
                  : async (blocked) => await onBlock(tool.id, blocked)
              }
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
};

/** Every group of tools as a setting row, each opening in place to its tools; a search opens what it found. */
export const GroupRows = ({
  tools,
  query = "",
  editable,
  connected,
  words,
  onChange,
  onBlock,
}: {
  tools: readonly AppTool[];
  query?: string;
  editable: boolean;
  connected: boolean;
  words: AppIntegrationWords;
  onChange: (changes: readonly { id: string; choice: AppToolChoice }[]) => void;
  /** The block view's change (`AppPageProps.onBlock`). */
  onBlock?: (id: string, blocked: boolean) => Promise<unknown>;
}) => {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const searching = query.trim() !== "";
  const found = groupTools(tools, words.toolGroup)
    .map((group) => ({
      group,
      shown: searching
        ? group.tools.filter(
            (tool) =>
              matches(tool, query) ||
              (group.name ?? "")
                .toLowerCase()
                .includes(query.trim().toLowerCase())
          )
        : group.tools,
    }))
    .filter((entry) => entry.shown.length > 0);
  if (found.length === 0) {
    return <p {...stylex.props(styles.quiet)}>{words.noMatch}</p>;
  }
  return (
    <SettingsRows>
      {found.map(({ group, shown }) => {
        const key = group.name ?? "other";
        return (
          <GroupLine
            key={key}
            group={group}
            open={searching || opened.has(key)}
            onOpen={(open) => {
              const next = new Set(opened);
              if (open) {
                next.add(key);
              } else {
                next.delete(key);
              }
              setOpened(next);
            }}
            shown={shown}
            editable={editable}
            connected={connected}
            words={words}
            onChange={onChange}
            onBlock={onBlock}
          />
        );
      })}
    </SettingsRows>
  );
};

/**
 * What Grasp may do: every group as a setting row, under a search across the card; at its title's
 * end the host's picker of whose choices they are, and its notices above the groups.
 */
const MayDo = ({
  app,
  editable,
  words,
  onToolsChange,
  head,
  notes,
  onBlock,
  requiresOneTool,
}: {
  app: App;
  editable: boolean;
  words: AppIntegrationWords;
  onToolsChange: AppPageProps["onToolsChange"];
  head: ReactNode;
  notes: ReactNode;
  onBlock: AppPageProps["onBlock"];
  requiresOneTool: boolean;
}) => {
  const [query, setQuery] = useState("");
  const tools = app.tools ?? [];
  const connected = app.chosen ?? app.connection !== undefined;
  return (
    <SectionCard
      variant="grouped"
      flush
      headingLevel={3}
      title={words.mayDo}
      actions={head}
    >
      {notes}
      {connected && editable && onBlock === undefined && tools.length > 0 ? (
        <ToolPresets
          allowsNone={!requiresOneTool}
          app={app.name}
          onChange={(changes) => {
            onToolsChange?.(changes);
          }}
          tools={tools}
          words={words}
        />
      ) : null}
      {tools.length === 0 ? null : (
        <div {...stylex.props(styles.search)}>
          <InputGroup size="sm">
            <InputGroupAddon>
              <Icon icon={SearchIcon} />
            </InputGroupAddon>
            <InputGroupInput
              type="search"
              aria-label={words.searchTools}
              placeholder={words.searchTools}
              value={query}
              onValueChange={setQuery}
            />
          </InputGroup>
        </div>
      )}
      {tools.length === 0 ? null : (
        <GroupRows
          tools={tools}
          query={query}
          editable={editable}
          connected={connected}
          words={words}
          onChange={(changes) => {
            onToolsChange?.(changes);
          }}
          onBlock={onBlock}
        />
      )}
    </SectionCard>
  );
};

/**
 * The head's actions. Connected: the quiet ⋯ that manages it, Settings, and the host's main action
 * (Try now). Waiting to be connected: Settings where there are any, and Connect (or, for a member who
 * can't, who does).
 */
const HeadActions = ({
  app,
  actions,
  words,
  settings,
  primary,
}: {
  app: App;
  actions: AppActions;
  words: AppIntegrationWords;
  /** The host's link to the settings view, where the page has any. */
  settings: ((words: ReactNode) => ReactNode) | undefined;
  primary: ReactNode;
}) => {
  const toThem =
    settings === undefined ? null : (
      <Button asChild size="sm" variant="outline">
        {settings(
          <>
            <Icon icon={SettingsIcon} />
            {words.settings}
          </>
        )}
      </Button>
    );
  if (!asksConnect(app, actions)) {
    return (
      <>
        <ManageMenu app={app} actions={actions} words={words} size="sm" icon />
        {toThem}
        {primary}
      </>
    );
  }
  let connect: ReactNode = null;
  if (actions.member === true) {
    connect = <span {...stylex.props(styles.help)}>{words.adminConnects}</span>;
  } else if (canConnect(actions)) {
    connect = (
      <ConnectAction app={app} actions={actions} words={words} size="sm" />
    );
  }
  return (
    <>
      {toThem}
      {connect}
    </>
  );
};

/** Who can use an account, as a quiet Select: where the person may change it and the host keeps it. */
const WhoSelect = ({
  connection,
  words,
  onChange,
}: {
  connection: AppConnection;
  words: AppIntegrationWords;
  onChange: (
    forWhom: AppConnection["forWhom"],
    connection: AppConnection
  ) => void;
}) => (
  <Select
    value={connection.forWhom}
    items={[
      { value: "everyone", label: words.forEveryone },
      { value: "you", label: words.forYou },
    ]}
    onValueChange={(next) => {
      if (next === "everyone" || next === "you") {
        onChange(next, connection);
      }
    }}
  >
    <SelectTrigger aria-label={words.whoCanUse} size="sm" variant="ghost">
      <SelectValue />
    </SelectTrigger>
    <SelectContent />
  </Select>
);

/** What can be done to one account: the host's own, else Sign in again (where it asks) and Disconnect. */
const AccountActions = ({
  app,
  connection,
  actions,
  words,
}: {
  app: App;
  connection: AppConnection;
  actions: AppActions;
  words: AppIntegrationWords;
}) => (
  <>
    {actions.onSignIn === undefined || connection.state !== "sign-in" ? null : (
      <Button
        onClick={() => {
          actions.onSignIn?.(app, connection);
        }}
        size="sm"
        variant="outline"
      >
        {words.signInAgain}
      </Button>
    )}
    {actions.onDisconnect === undefined ? null : (
      <Button
        onClick={() => {
          actions.onDisconnect?.(app, connection);
        }}
        size="sm"
        variant="outline"
      >
        {words.disconnect}
      </Button>
    )}
  </>
);

/** One account: who it is, who connected it and when, who can use it, its state, and its actions. */
const AccountRow = ({
  app,
  connection,
  onForWhomChange,
  actions,
  words,
  own,
  note,
}: {
  app: App;
  connection: AppConnection;
  onForWhomChange: AppPageProps["onForWhomChange"];
  actions: AppActions;
  words: AppIntegrationWords;
  own: ReactNode;
  note: ReactNode;
}) => {
  const name = connection.signedInAs ?? connection.account;
  const forWhom =
    connection.forWhom === "everyone" ? words.forEveryone : words.forYou;
  // Who can use it: a Select among its actions where it may be changed, else words after when.
  const who =
    onForWhomChange === undefined ? null : (
      <span {...stylex.props(styles.who)}>
        <WhoSelect
          connection={connection}
          words={words}
          onChange={onForWhomChange}
        />
      </span>
    );
  const when =
    who === null
      ? `${connection.by}, ${connection.on} · ${forWhom}`
      : `${connection.by}, ${connection.on}`;
  const acts = own ?? (
    <AccountActions
      app={app}
      connection={connection}
      actions={actions}
      words={words}
    />
  );
  return (
    <li
      data-slot="app-account"
      data-state={connection.state}
      {...stylex.props(rowFrame.pad, styles.account)}
    >
      <span {...stylex.props(styles.accountWords)}>
        <span {...stylex.props(styles.accountName)} title={name}>
          {name}
        </span>
        <span {...stylex.props(styles.help)}>{when}</span>
        {note === undefined || note === null ? null : (
          <span {...stylex.props(styles.help)}>{note}</span>
        )}
      </span>
      {/* Said only when it asks for something: the head's menu already says it is connected. */}
      <span {...stylex.props(styles.accountState)}>
        {connection.state === "works" ? null : (
          <StateWord state={connection.state} words={words} />
        )}
      </span>
      <span {...stylex.props(styles.accountActions)}>
        {who}
        {acts}
      </span>
    </li>
  );
};

/** Used by: the workflows and agents that use it; nothing at all while nothing does. */
const UsedByRows = ({
  app,
  words,
}: {
  app: App;
  words: AppIntegrationWords;
}) => {
  const follow = useFollow();
  return (
    <ItemGroup aria-label={words.usedBy}>
      {(app.workflows ?? []).map(({ href, ...user }, index) => (
        <Fragment key={href ?? user.name}>
          {index > 0 && <ItemSeparator />}
          <Item
            onClick={
              href === undefined
                ? undefined
                : (event) => {
                    follow(href, event);
                  }
            }
            size="xs"
          >
            <ItemMedia>
              <Icon
                icon={user.kind === "agent" ? WandSparklesIcon : WorkflowIcon}
              />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>
                {user.name}
                <ItemDetail>
                  <span {...stylex.props(styles.kind)}>
                    {user.kind === "agent" ? words.agent : words.workflow}
                    {href === undefined ? null : (
                      <span
                        aria-hidden="true"
                        {...stylex.props(styles.chevron)}
                      >
                        <Icon icon={ChevronRightIcon} />
                      </span>
                    )}
                  </span>
                </ItemDetail>
              </ItemTitle>
            </ItemContent>
          </Item>
        </Fragment>
      ))}
    </ItemGroup>
  );
};

/** A section of the page, the host's too (Information): its title over a hairline, with its count where it has one. */
export const PageSection = ({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) => {
  const id = useId();
  return (
    <section aria-labelledby={id} {...stylex.props(styles.section)}>
      <h2 id={id} {...stylex.props(styles.sectionTitle)}>
        {title}
        {count === undefined ? null : (
          <span {...stylex.props(styles.count)}>{count}</span>
        )}
      </h2>
      {children}
    </section>
  );
};

/**
 * An app's own page. Its overview: its head, the host's hero, what it is for, what uses it, the
 * host's facts. Its settings, on their own: whether it is offered, its accounts, what Grasp may do,
 * and the host's own.
 */
export const AppPage = ({
  app,
  editable = false,
  onToolsChange,
  toolsHead,
  toolsNotes,
  onBlock,
  onForWhomChange,
  accountActions,
  accountNote,
  offered,
  onOfferedChange,
  membersConnect,
  requiresOneTool,
  view = "overview",
  settingsLink,
  back,
  notices,
  meta,
  primary,
  hero,
  about,
  children,
  ...actions
}: AppPageProps) => {
  const words = useAppIntegrationWords();
  const accounts =
    app.connections ?? (app.connection === undefined ? [] : [app.connection]);
  const workflows = app.workflows ?? [];
  const tools =
    (app.tools ?? []).length === 0 && toolsNotes === undefined ? null : (
      <MayDo
        app={app}
        editable={editable}
        words={words}
        onToolsChange={onToolsChange}
        head={toolsHead}
        notes={toolsNotes}
        onBlock={onBlock}
        requiresOneTool={requiresOneTool === true}
      />
    );
  const offer =
    offered === undefined || onOfferedChange === undefined ? null : (
      <OfferSetting
        app={app.name}
        membersConnect={membersConnect === true}
        offered={offered}
        onChange={onOfferedChange}
        words={words}
      />
    );
  const hasSettings = offer !== null || accounts.length > 0 || tools !== null;
  if (view === "settings") {
    return (
      <div data-slot="app-page" {...stylex.props(styles.page)}>
        <div {...stylex.props(styles.column)}>
          {back}
          <header {...stylex.props(styles.head)}>
            <AppMark app={app} size="lg" />
            <div {...stylex.props(styles.headWords)}>
              <h1 {...stylex.props(styles.name)}>{app.name}</h1>
              <p {...stylex.props(styles.view)}>{words.settings}</p>
            </div>
          </header>
          <div {...stylex.props(styles.settings)}>
            {offer === null ? null : (
              <div {...stylex.props(styles.offerRow)}>{offer}</div>
            )}
            {accounts.length === 0 ? null : (
              <SectionCard aria-label={words.connection} flush>
                <div {...stylex.props(styles.accountsBox)}>
                  <ul
                    aria-label={words.connection}
                    {...stylex.props(styles.accounts)}
                  >
                    {accounts.map((each) => (
                      <AccountRow
                        key={each.id ?? each.signedInAs ?? each.account}
                        app={app}
                        connection={each}
                        // Changed only where the host can keep the change.
                        onForWhomChange={editable ? onForWhomChange : undefined}
                        actions={actions}
                        words={words}
                        own={accountActions?.(each)}
                        note={accountNote?.(each)}
                      />
                    ))}
                  </ul>
                </div>
              </SectionCard>
            )}
            {tools}
            {notices}
            {children}
          </div>
        </div>
      </div>
    );
  }
  return (
    <div data-slot="app-page" {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.column)}>
        <header {...stylex.props(styles.head)}>
          <AppMark app={app} size="lg" />
          <div {...stylex.props(styles.headWords)}>
            <h1 {...stylex.props(styles.name)}>{app.name}</h1>
            {meta === undefined ? null : (
              <p {...stylex.props(styles.meta)}>{meta}</p>
            )}
          </div>
          <div {...stylex.props(styles.headActions)}>
            <HeadActions
              actions={actions}
              app={app}
              primary={primary}
              settings={hasSettings ? settingsLink : undefined}
              words={words}
            />
          </div>
        </header>
        {hero}
        {app.description === "" ? null : (
          <p {...stylex.props(styles.description)}>{app.description}</p>
        )}
        {workflows.length > 0 ? (
          <PageSection count={workflows.length} title={words.usedBy}>
            <UsedByRows app={app} words={words} />
          </PageSection>
        ) : null}
        {about}
        {notices}
      </div>
    </div>
  );
};
