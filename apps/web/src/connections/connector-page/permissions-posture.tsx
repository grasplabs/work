// "What Grasp may do" on an app's settings (layout.tsx): its heading, the
// host's picker of whose choices it shows at the heading's end and one quiet
// line under it; the host's notices; then, for whoever may change it, one rule
// for the whole app as two cards (Read & ask, Read only), none marked where its
// tools stand at neither; and under them one list, in a soft outline: each
// service on a row with how many tools it has and its mode as a quiet menu
// (Read & ask, Read only, Off). A press on the row opens it on its tools, those
// that read, that change something and that cost money apart, each with its
// switch. An app of one service, or of few tools, lists its tools at once.
//
// The model (permissions-model.ts) works the same over a connection's own choices and the admin's
// company-wide block list; before the app is connected the section only says what it can do.
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import { Switch } from "@grasp-os/ui/components/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  Icon,
  LockIcon,
} from "@grasp-os/ui/lib/icons";
import {
  focusRing,
  focusWithin,
  visuallyHidden,
} from "@grasp-os/ui/lib/styles";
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
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import type {
  ConnectorDetails,
  ConnectorTool,
  ConnectorToolChoice,
} from "./model.ts";
import { standingOf, surfaceOf, usePermissions } from "./permissions-model.ts";
import type { Permissions, Posture, Standing } from "./permissions-model.ts";
import {
  allowsReads,
  asksFirst,
  groupTools,
  isStale,
  shortToolLabel,
} from "./tools.ts";
import type { ToolGroup } from "./tools.ts";
import type { ConnectorWords } from "./words.ts";

/** Up to this many tools, an app lists them at once: a level of services over them says no more. */
const FEW = 6;

const styles = stylex.create({
  section: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["4"],
    minWidth: 0,
  },
  // The heading, the host's picker at its end on the same line, the quiet line under it.
  head: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["2"],
    minWidth: 0,
  },
  headWords: { display: "grid", gap: space["1"], minWidth: 0 },
  title: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  line: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textWrap: "pretty",
  },
  headEnd: { display: "flex", alignItems: "center", minWidth: 0 },
  // The host's notices, flat on the page; nothing where it has none.
  notes: {
    display: { default: "grid", ":empty": "none" },
    gap: space["2"],
    minWidth: 0,
  },
  // The two postures side by side, one under another on a phone.
  postures: {
    display: "grid",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      [media.maxSm]: "minmax(0, 1fr)",
    },
    gap: space["3"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  posture: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    paddingBlock: space["4"],
    paddingInline: space["4"],
    borderWidth: 0,
    borderRadius: radius.base,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: {
      default: `inset 0 0 0 ${sizes.hairline} ${colors.border}`,
      ":hover": `inset 0 0 0 ${sizes.hairline} ${colors.borderStrongColor}`,
      [media.forcedColors]: "inset 0 0 0 1px CanvasText",
    },
    color: colors.foreground,
    fontFamily: font.sans,
    textAlign: "start",
    cursor: { default: "pointer", ":has(:disabled)": "default" },
    transitionProperty: "box-shadow, background-color",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  // The posture that holds: a pine edge and the faintest pine in its ground.
  postureOn: {
    backgroundColor: `color-mix(in oklch, ${colors.pine} 4%, ${colors.card})`,
    boxShadow: {
      default: `inset 0 0 0 ${sizes.lineStrong} ${colors.pine}`,
      ":hover": `inset 0 0 0 ${sizes.lineStrong} ${colors.pine}`,
      [media.forcedColors]: "inset 0 0 0 3px CanvasText",
    },
  },
  postureTop: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
  },
  postureName: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
  },
  postureNote: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textWrap: "pretty",
  },
  // The radio's ring; filled with pine, a dot of the card's ground in it, while its posture holds.
  radio: {
    display: "inline-grid",
    placeItems: "center",
    flexShrink: 0,
    boxSizing: "border-box",
    width: space["4"],
    height: space["4"],
    borderRadius: radius.full,
    borderWidth: sizes.lineStrong,
    borderStyle: "solid",
    borderColor: colors.controlBorder,
    transitionProperty: "border-color, background-color",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
  },
  radioOn: {
    borderColor: colors.pine,
    backgroundColor: { default: colors.pine, [media.forcedColors]: "Canvas" },
  },
  radioDot: {
    width: `calc(${space["2"]} - ${sizes.lineStrong})`,
    height: `calc(${space["2"]} - ${sizes.lineStrong})`,
    borderRadius: radius.full,
    backgroundColor: {
      default: colors.card,
      [media.forcedColors]: "CanvasText",
    },
  },
  // The list: one soft outline round every row.
  list: {
    minWidth: 0,
    margin: 0,
    padding: 0,
    listStyle: "none",
    borderRadius: radius.base,
    cornerShape: radius.shape,
    boxShadow: {
      default: `inset 0 0 0 ${sizes.hairline} ${colors.border}`,
      [media.forcedColors]: "inset 0 0 0 1px CanvasText",
    },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  // A service: a hairline over every one but the first, inside the outline.
  service: {
    marginInline: sizes.hairline,
    paddingInline: `calc(${space["4"]} - ${sizes.hairline})`,
    borderBlockStartWidth: { default: sizes.hairline, ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  // Where the name and the mode don't fit on one line, the mode takes the next, at its end.
  row: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["3"],
    minWidth: 0,
    paddingBlock: space["1"],
  },
  // The row's press, all of it but the menu at its end.
  open: {
    [iconVars.size]: sizes.iconSm,
    display: "flex",
    flexGrow: 1,
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    minHeight: space["10"],
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    fontSize: "inherit",
    lineHeight: "inherit",
    textAlign: "start",
    cursor: "pointer",
  },
  // It points at its row, and down while the row is open.
  chevron: {
    display: "inline-flex",
    flexShrink: 0,
    color: {
      default: colors.mutedForeground,
      [stylex.when.ancestor(":hover")]: colors.foreground,
    },
    transform: { default: "none", ":dir(rtl)": "scaleX(-1)" },
    transitionProperty: "transform, color",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  chevronOpen: { transform: "rotate(90deg)" },
  serviceName: {
    minWidth: 0,
    fontWeight: font.weightMedium,
    overflowWrap: "anywhere",
  },
  quiet: { color: colors.mutedForeground },
  // The mode's words end on the line the switches under them end on, past a ghost button's padding;
  // no wider than the row, so long ones wrap inside the list.
  mode: {
    [ghostVars.ink]: colors.mutedForeground,
    maxWidth: `calc(100% + ${space["3"]})`,
    marginInlineStart: "auto",
    marginInlineEnd: `calc(-1 * ${space["3"]})`,
  },
  // The same words with nothing to press.
  modeStill: {
    marginBlock: space["1"],
    marginInlineStart: "auto",
    fontWeight: font.weightMedium,
    color: colors.mutedForeground,
    textAlign: "end",
  },
  // An open service's tools, their names under its own; or the app's, where they stand at once.
  parts: { display: "grid", gap: space["2"], minWidth: 0 },
  under: {
    paddingBlockEnd: space["3"],
    paddingInlineStart: `calc(${sizes.iconSm} + ${space["2"]})`,
  },
  alone: { paddingBlock: space["3"], paddingInline: space["4"] },
  partName: {
    margin: 0,
    paddingBlock: space["1"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  tools: { margin: 0, padding: 0, listStyle: "none" },
  tool: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["4"],
    minHeight: space["10"],
    paddingBlock: space["1"],
  },
  toolWords: { display: "grid", minWidth: 0 },
  toolName: {
    display: "flex",
    alignItems: "center",
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  // A tooltip's trigger round a tool's name or its lock: no look of its own.
  bare: {
    [iconVars.size]: sizes.iconSm,
    display: "inline-flex",
    alignItems: "center",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    color: "inherit",
    fontFamily: "inherit",
    fontSize: "inherit",
    lineHeight: "inherit",
    textAlign: "start",
    cursor: "default",
  },
});

/** One rule for the whole app, as two cards: the one its tools stand at marked, none where they stand at neither. */
const Postures = ({
  perms,
  words,
  labelledBy,
}: {
  perms: Permissions;
  words: ConnectorWords;
  labelledBy: string;
}) => {
  const name = useId();
  const settable = perms.tools.filter((tool) => perms.canSet(tool));
  // One rule or the other only where it has both: tools that run on their own and that ask first.
  if (settable.every(asksFirst) || !settable.some(asksFirst)) {
    return null;
  }
  const standing = standingOf(perms.surface, perms.tools);
  const holds = standing.except.length === 0 ? standing.posture : null;
  const paid = settable.some((tool) => tool.paid === true);
  const options = [
    {
      posture: "ask",
      name: words.postureAsk,
      note: paid ? words.postureAskNotePaid : words.postureAskNote,
    },
    {
      posture: "read",
      name: words.postureRead,
      note: paid ? words.postureReadNotePaid : words.postureReadNote,
    },
  ] as const;
  return (
    <fieldset
      aria-labelledby={labelledBy}
      data-slot="postures"
      {...stylex.props(styles.postures)}
    >
      {options.map((option) => {
        const on = holds === option.posture;
        return (
          <label
            key={option.posture}
            {...stylex.props(
              styles.posture,
              on && styles.postureOn,
              focusWithin
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.posture}
              checked={on}
              onChange={() => {
                perms.setPosture(perms.tools, option.posture);
              }}
              {...stylex.props(visuallyHidden)}
            />
            <span {...stylex.props(styles.postureTop)}>
              <span
                aria-hidden="true"
                {...stylex.props(styles.radio, on && styles.radioOn)}
              >
                {on ? <span {...stylex.props(styles.radioDot)} /> : null}
              </span>
              <span {...stylex.props(styles.postureName)}>{option.name}</span>
              {option.posture === "ask" ? (
                <Badge size="sm" variant="success">
                  {words.recommended}
                </Badge>
              ) : null}
            </span>
            <span {...stylex.props(styles.postureNote)}>{option.note}</span>
          </label>
        );
      })}
    </fieldset>
  );
};

/** A service's mode, in words: its posture, and how many of the tools that allows are off. */
const modeWords = ({ posture, except }: Standing, words: ConnectorWords) => {
  const off = except.length;
  if (posture === "off") {
    return words.off;
  }
  if (posture === "ask") {
    return off === 0 ? words.postureAsk : words.postureAskOff(off);
  }
  return off === 0 ? words.postureRead : words.postureReadOff(off);
};

/**
 * How a service stands, at its row's end: its mode as a menu, Read & ask only where anything asks
 * first and Read only where anything runs on its own; the mode in words for whoever may not change
 * it, or why where none of it can be chosen. Nothing before the app is connected.
 */
const ServiceMode = ({
  name,
  tools,
  perms,
  words,
}: {
  name: string;
  tools: readonly ConnectorTool[];
  perms: Permissions;
  words: ConnectorWords;
}) => {
  const id = useId();
  if (perms.surface === "preview") {
    return null;
  }
  const settable = tools.filter((tool) => perms.canSet(tool));
  if (settable.length === 0) {
    return (
      <span {...stylex.props(styles.modeStill)}>
        {tools.every((tool) => tool.unavailable === "blocked")
          ? words.blockedWord
          : words.unavailableWord}
      </span>
    );
  }
  const standing = standingOf(perms.surface, tools);
  const mode = modeWords(standing, words);
  if (!perms.editable) {
    return <span {...stylex.props(styles.modeStill)}>{mode}</span>;
  }
  const modes: { posture: Posture; label: string }[] = [
    ...(settable.some(asksFirst)
      ? [{ posture: "ask" as const, label: words.postureAsk }]
      : []),
    ...(settable.every(asksFirst)
      ? []
      : [{ posture: "read" as const, label: words.postureRead }]),
    { posture: "off", label: words.off },
  ];
  return (
    <span {...stylex.props(styles.mode)}>
      <span id={`${id}-of`} {...stylex.props(visuallyHidden)}>
        {words.choiceOf(name)}
      </span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-labelledby={`${id}-of ${id}-mode`}
            size="xs"
            variant="ghost"
          >
            <span id={`${id}-mode`}>{mode}</span>
            <Icon icon={ChevronDownIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={standing.except.length === 0 ? standing.posture : null}
            onValueChange={(next: unknown) => {
              const picked = modes.find(({ posture }) => posture === next);
              if (picked !== undefined) {
                perms.setPosture(tools, picked.posture);
              }
            }}
          >
            {modes.map(({ posture, label }) => (
              <DropdownMenuRadioItem
                key={posture}
                value={posture}
                closeOnSelect
              >
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
};

/** Why a tool can't be turned on here, as a quiet lock that says it in a tooltip, on a press too. */
const Lock = ({
  words,
  tool,
}: {
  words: ConnectorWords;
  tool: ConnectorTool;
}) => {
  const why =
    tool.unavailable === "blocked" ? words.blockedWord : words.unavailableWord;
  return (
    <Tooltip toggleable>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={why}
          {...stylex.props(styles.bare, styles.quiet, focusRing)}
        >
          <Icon icon={LockIcon} />
        </button>
      </TooltipTrigger>
      <TooltipContent>{why}</TooltipContent>
    </Tooltip>
  );
};

/** One tool's control: its switch, a lock where it can't be chosen, or, for whoever may not change it, that it is off. */
const ToolControl = ({
  tool,
  label,
  perms,
  words,
}: {
  tool: ConnectorTool;
  label: string;
  perms: Permissions;
  words: ConnectorWords;
}) => {
  if (perms.surface === "preview") {
    return null;
  }
  if (perms.surface === "choose" && tool.unavailable !== undefined) {
    return <Lock tool={tool} words={words} />;
  }
  if (!perms.editable || !perms.canSet(tool)) {
    return perms.isOn(tool) ? null : (
      <span {...stylex.props(styles.quiet)}>{words.off}</span>
    );
  }
  // It turns at once; where the host refuses, it turns back and the host says why.
  return (
    <Switch
      aria-label={words.allowTool(label)}
      checked={perms.isOn(tool)}
      onCheckedChange={(on) => {
        perms.save(tool, on);
      }}
    />
  );
};

/** Why a tool whose choice it can't take now (`isStale`) is off, and what turning it on does. */
const staleNoteOf = (tool: ConnectorTool, words: ConnectorWords): string => {
  if (tool.paid === true) {
    return words.stalePaidNote;
  }
  return tool.kind === "read" ? words.staleReadNote : words.staleNote;
};

/** One tool: its short name (a press or a hover says all it does) and its control. */
const ToolRow = ({
  tool,
  perms,
  words,
}: {
  tool: ConnectorTool;
  perms: Permissions;
  words: ConnectorWords;
}) => {
  const label = shortToolLabel(tool);
  const description = tool.description?.trim() ?? "";
  // A choice kept that it can't take now: said under its name.
  const stale = perms.surface === "choose" && isStale(tool);
  const off = perms.surface !== "preview" && !perms.isOn(tool);
  const name =
    description === "" || description === label ? (
      label
    ) : (
      <Tooltip toggleable>
        <TooltipTrigger asChild>
          <button type="button" {...stylex.props(styles.bare, focusRing)}>
            {label}
          </button>
        </TooltipTrigger>
        <TooltipContent>{description}</TooltipContent>
      </Tooltip>
    );
  return (
    <li data-slot="connector-tool" {...stylex.props(styles.tool)}>
      <span {...stylex.props(styles.toolWords)}>
        <span {...stylex.props(styles.toolName, off && styles.quiet)}>
          {name}
        </span>
        {stale ? (
          <span {...stylex.props(styles.quiet)}>
            {staleNoteOf(tool, words)}
          </span>
        ) : null}
      </span>
      <ToolControl tool={tool} label={label} perms={perms} words={words} />
    </li>
  );
};

/** The parts tools stand in: those that cost money, whether they read or change, apart. */
const PARTS = ["reads", "changes", "paid"] as const;

/** Which of them a tool stands in. */
const partOf = (tool: ConnectorTool): (typeof PARTS)[number] => {
  if (tool.paid === true) {
    return "paid";
  }
  return tool.kind === "read" ? "reads" : "changes";
};

/** Tools one by one, in their parts, each part under a quiet word of what they do. */
const ToolParts = ({
  tools,
  alone = false,
  perms,
  words,
}: {
  tools: readonly ConnectorTool[];
  /** They are the whole list, with no service over them. */
  alone?: boolean;
  perms: Permissions;
  words: ConnectorWords;
}) => {
  const id = useId();
  return (
    <div {...stylex.props(styles.parts, alone ? styles.alone : styles.under)}>
      {PARTS.map((part) => {
        const own = tools.filter((tool) => partOf(tool) === part);
        const headId = `${id}-${part}`;
        return own.length === 0 ? null : (
          <div key={part}>
            <p id={headId} {...stylex.props(styles.partName)}>
              {words[part]}
            </p>
            <ul aria-labelledby={headId} {...stylex.props(styles.tools)}>
              {own.map((tool) => (
                <ToolRow
                  key={tool.id}
                  tool={tool}
                  perms={perms}
                  words={words}
                />
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
};

/** One service: a row that opens on its tools, with its mode at the end, beside the press. */
const ServiceRow = ({
  service,
  perms,
  words,
}: {
  service: ToolGroup;
  perms: Permissions;
  words: ConnectorWords;
}) => {
  const [open, setOpen] = useState(false);
  const { tools } = service;
  const name = service.name ?? words.other;
  return (
    <li data-slot="connector-service" {...stylex.props(styles.service)}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <div {...stylex.props(styles.row)}>
          <CollapsibleTrigger asChild>
            <button
              type="button"
              {...stylex.props(stylex.defaultMarker(), styles.open, focusRing)}
            >
              <span
                aria-hidden="true"
                {...stylex.props(styles.chevron, open && styles.chevronOpen)}
              >
                <Icon icon={ChevronRightIcon} />
              </span>
              <span {...stylex.props(styles.serviceName)}>{name}</span>{" "}
              <span aria-hidden="true" {...stylex.props(styles.quiet)}>
                {tools.length}
              </span>
              <span {...stylex.props(visuallyHidden)}>
                {words.toolCount(tools.length)}
              </span>
            </button>
          </CollapsibleTrigger>
          <ServiceMode name={name} tools={tools} perms={perms} words={words} />
        </div>
        <CollapsibleContent asChild>
          <div>
            <ToolParts tools={tools} perms={perms} words={words} />
          </div>
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
};

/** What Grasp may do with an app, one rule first and then tool by tool, over a connection's choices or the company's block list. */
export const PosturePermissions = ({
  details,
  editable,
  words,
  onToolsChange,
  onBlock,
  head,
  notes,
}: {
  details: ConnectorDetails;
  editable: boolean;
  words: ConnectorWords;
  onToolsChange:
    | ((
        changes: readonly { id: string; choice: ConnectorToolChoice }[]
      ) => unknown)
    | undefined;
  onBlock:
    | ((
        changes: readonly { id: string; blocked: boolean }[]
      ) => Promise<unknown>)
    | undefined;
  /** At the heading's end: the host's picker of whose choices are shown. */
  head: ReactNode;
  /** The host's notices, under the heading: what to do before anything works. */
  notes: ReactNode;
}) => {
  const titleId = useId();
  const connected = details.chosen ?? details.connection !== undefined;
  const surface = surfaceOf(connected, onBlock);
  const perms = usePermissions({
    tools: details.tools ?? [],
    surface,
    editable,
    onToolsChange,
    onBlock,
  });
  const { tools } = perms;
  const services = groupTools(tools, words.toolGroup);
  // A connection's line says how its tools stand now; with none on there is none, as the
  // host's notice says it (connection-tools.tsx).
  const { posture } = standingOf(surface, tools);
  // Of an app whose tools only read, no change is off: there is none.
  const reads = tools.every(({ kind }) => kind === "read");
  const own = allowsReads(tools);
  let line: string | undefined = tools.some((tool) => tool.paid === true)
    ? {
        ask: own ? words.mayDoChoosePaid : words.mayDoChangesPaid,
        read: words.mayDoChooseReadPaid,
        off: undefined,
      }[posture]
    : {
        ask: own ? words.mayDoChoose : words.mayDoChanges,
        read: reads ? words.mayDoReads : words.mayDoChooseRead,
        off: undefined,
      }[posture];
  if (surface === "block") {
    line = words.mayDoBlock(details.name);
  } else if (surface === "preview") {
    // Connected, with nothing to choose now: whose choice it is where that is the company's, else
    // the host's notice says what it waits for.
    line = details.connection === undefined ? words.mayDoPreview : undefined;
    if (details.companyDecides === true) {
      line = words.mayDoCompany;
    }
  }
  return (
    <section
      aria-labelledby={titleId}
      data-slot="permissions"
      {...stylex.props(styles.section)}
    >
      <div data-slot="permissions-head" {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.headWords)}>
          <h2 id={titleId} {...stylex.props(styles.title)}>
            {words.mayDo}
          </h2>
          {line === undefined ? null : (
            <p {...stylex.props(styles.line)}>{line}</p>
          )}
        </div>
        {head === undefined || head === null ? null : (
          <div {...stylex.props(styles.headEnd)}>{head}</div>
        )}
      </div>
      <div {...stylex.props(styles.notes)}>{notes}</div>
      {tools.length === 0 ? null : (
        <div {...stylex.props(styles.section)}>
          {perms.editable ? (
            <Postures perms={perms} words={words} labelledBy={titleId} />
          ) : null}
          {services.length === 1 || tools.length <= FEW ? (
            <div {...stylex.props(styles.list)}>
              <ToolParts alone tools={tools} perms={perms} words={words} />
            </div>
          ) : (
            <ul aria-labelledby={titleId} {...stylex.props(styles.list)}>
              {services.map((service) => (
                <ServiceRow
                  key={service.name ?? ""}
                  service={service}
                  perms={perms}
                  words={words}
                />
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
};
