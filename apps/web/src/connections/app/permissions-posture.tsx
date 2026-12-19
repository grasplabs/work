// "What Grasp may do" on an app's settings (page.tsx), posture first: its heading, the host's
// picker of whose choices it shows at the heading's end and one quiet line under it; the host's
// notices; then, for whoever may change it, one rule for the whole app as three cards (Read & ask,
// Read only, Off), none marked where its services or tools are set apart from all three; under them
// each service on a line of its own, its state in plain words ("Reads & asks · except Send email")
// and a menu of its mode at its end; and last, closed until asked, every tool one by one under
// "Fine-tune N actions", each service's reads, changes and what costs money apart, each tool with its
// switch.
//
// The model (permissions-model.ts) works the same over a connection's own choices and the admin's
// company-wide block list; before the app is connected the section only says what it can do.
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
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
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Switch } from "@grasp-os/ui/components/switch";
import { Toggle } from "@grasp-os/ui/components/toggle";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  ChevronDownIcon,
  Icon,
  LockIcon,
  SearchIcon,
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
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { formatList } from "../../format.ts";
import type { App, AppTool, AppToolChoice } from "./model.ts";
import { ChoiceWord } from "./parts.tsx";
import {
  foundIn,
  servicesOf,
  standingOf,
  surfaceOf,
  usePermissions,
} from "./permissions-model.ts";
import type {
  Permissions,
  Posture,
  Service,
  Standing,
} from "./permissions-model.ts";
import { allowsReads, asksFirst, isStale, shortToolLabel } from "./tools.ts";
import type { AppIntegrationWords } from "./words.ts";

/** Past this many tools, the fine-tune panel offers a search. */
const SEARCH_FROM = 8;

/** The most exceptions a service's line names; past them it counts them. */
const NAMED = 2;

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
  // The postures side by side, one under another on a phone.
  postures: {
    display: "grid",
    gap: space["3"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  columns: (count: number) => ({
    gridTemplateColumns: {
      default: `repeat(${count}, minmax(0, 1fr))`,
      [media.maxSm]: "minmax(0, 1fr)",
    },
  }),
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
  // The services, a hairline between each and over the first, nothing round them.
  services: {
    margin: 0,
    padding: 0,
    listStyle: "none",
    borderBlockStartWidth: sizes.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  service: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["3"],
    paddingBlock: space["3"],
    borderBlockEndWidth: { default: sizes.hairline, ":last-child": 0 },
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  // Each service's icon on a small framed tile, so the rows read in one rhythm.
  serviceIcon: {
    [iconVars.size]: sizes.iconSm,
    display: "inline-grid",
    placeItems: "center",
    boxSizing: "border-box",
    width: space["7"],
    height: space["7"],
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    boxShadow: `inset 0 0 0 ${sizes.hairline} ${colors.border}`,
    color: colors.foreground,
  },
  serviceWords: { display: "grid", minWidth: 0 },
  serviceName: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  serviceState: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
  // The fine-tune panel: a soft ground, each service's tools under its name.
  panel: {
    display: "grid",
    gap: space["4"],
    marginBlockStart: space["2"],
    paddingBlock: space["4"],
    paddingInline: space["4"],
    borderRadius: radius.base,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
    color: colors.foreground,
  },
  bar: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  search: { flexGrow: 1, minWidth: "12rem", maxWidth: "20rem" },
  end: { marginInlineStart: "auto" },
  group: { display: "grid", gap: space["2"], minWidth: 0 },
  groupName: {
    [iconVars.size]: sizes.iconSm,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightSemibold,
    color: colors.foreground,
  },
  part: { display: "grid", minWidth: 0 },
  partHead: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["2"],
    margin: 0,
    paddingBlockStart: space["1"],
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  partName: {
    fontWeight: font.weightSemibold,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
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
    gap: space["2"],
    minWidth: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  toolOff: { color: colors.mutedForeground },
  ellipsis: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  toolId: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
    flexShrink: 1,
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  help: {
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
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
  lock: { color: colors.mutedForeground },
});

/** What each posture is called and means, as the section offers it. */
interface PostureOption {
  posture: Posture;
  name: string;
  note: string;
  recommended: boolean;
}

/** The postures an app's tools can take: no Read & ask without any that asks first. */
const postureOptions = (
  tools: readonly AppTool[],
  perms: Permissions,
  words: AppIntegrationWords
): PostureOption[] => {
  const settable = tools.filter((tool) => perms.canSet(tool));
  const asks = settable.some(asksFirst);
  const reads = settable.some((tool) => !asksFirst(tool));
  const paid = settable.some((tool) => tool.paid === true);
  let askNote = paid ? words.postureAskNotePaid : words.postureAskNote;
  if (paid && !reads) {
    askNote = words.postureAskNoteAlways;
  }
  return [
    ...(asks
      ? [
          {
            posture: "ask" as const,
            name: words.postureAsk,
            note: askNote,
            recommended: true,
          },
        ]
      : []),
    ...(reads
      ? [
          {
            posture: "read" as const,
            name: words.postureRead,
            note: paid ? words.postureReadNotePaid : words.postureReadNote,
            recommended: !asks,
          },
        ]
      : []),
    {
      posture: "off" as const,
      name: words.off,
      note:
        perms.surface === "block"
          ? words.postureOffBlockNote
          : words.postureOffNote,
      recommended: false,
    },
  ];
};

/** One rule for the whole app, as cards: the one its tools stand at marked, none where they are set apart. */
const Postures = ({
  services,
  tools,
  perms,
  words,
  labelledBy,
}: {
  services: readonly Service[];
  tools: readonly AppTool[];
  perms: Permissions;
  words: AppIntegrationWords;
  labelledBy: string;
}) => {
  const standing = standingOf(perms.surface, tools);
  const holds = standing.except.length === 0 ? standing.posture : null;
  const options = postureOptions(tools, perms, words);
  const name = useId();
  return (
    <fieldset
      aria-labelledby={labelledBy}
      data-slot="postures"
      {...stylex.props(styles.postures, styles.columns(options.length))}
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
                perms.setPosture(services, option.posture);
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
              {option.recommended ? (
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

/** A service's mode, as its menu's trigger says it. */
const modeWords = (standing: Standing, words: AppIntegrationWords) => {
  const off = standing.except.length;
  if (standing.posture === "off") {
    return words.off;
  }
  if (standing.posture === "ask") {
    return off === 0 ? words.modeAsk : words.modeAskOff(off);
  }
  return off === 0 ? words.modeRead : words.modeReadOff(off);
};

/** A service's line where its reads and all that asks first are on: what asks, said as its tools are. */
const askLine = (tools: readonly AppTool[], words: AppIntegrationWords) => {
  if (!tools.some((tool) => tool.paid === true)) {
    return words.stateAsk;
  }
  return tools.every(asksFirst) ? words.stateAskAlways : words.stateAskPaid;
};

/** A service's line, in plain words: what it can do before it is connected, else how it stands. */
const stateLine = (
  service: Service,
  perms: Permissions,
  words: AppIntegrationWords
) => {
  if (perms.surface === "preview") {
    return words.counts(service.reads.length, service.writes.length);
  }
  const { tools } = service.group;
  if (!tools.some((tool) => perms.canSet(tool))) {
    return tools.every((tool) => tool.unavailable === "blocked")
      ? words.blockedWord
      : words.unavailableWord;
  }
  const standing = standingOf(perms.surface, tools);
  const { posture, except } = standing;
  if (posture === "off") {
    return words.off;
  }
  if (except.length === 0) {
    return posture === "ask" ? askLine(tools, words) : words.stateRead;
  }
  if (except.length > NAMED) {
    return modeWords(standing, words);
  }
  const names = formatList(except.map((tool) => shortToolLabel(tool)));
  return posture === "ask"
    ? words.stateAskExcept(names)
    : words.stateReadExcept(names);
};

/** A service's mode as a menu: Reads & asks where anything asks first, Reads only where it reads, Off. */
const ServiceMenu = ({
  service,
  perms,
  words,
}: {
  service: Service;
  perms: Permissions;
  words: AppIntegrationWords;
}) => {
  const settable = service.group.tools.filter((tool) => perms.canSet(tool));
  const standing = standingOf(perms.surface, settable);
  const asks = settable.some(asksFirst);
  const reads = settable.some((tool) => !asksFirst(tool));
  const modes: { posture: Posture; label: string }[] = [
    ...(asks ? [{ posture: "ask" as const, label: words.modeAsk }] : []),
    ...(reads ? [{ posture: "read" as const, label: words.modeRead }] : []),
    { posture: "off", label: words.off },
  ];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          aria-label={words.choiceOf(service.name)}
          size="xs"
          variant="outline"
        >
          {modeWords(standing, words)}
          <Icon icon={ChevronDownIcon} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={standing.except.length === 0 ? standing.posture : null}
          onValueChange={(next: unknown) => {
            const picked = modes.find(({ posture }) => posture === next);
            if (picked !== undefined) {
              perms.setPosture([service], picked.posture);
            }
          }}
        >
          {modes.map(({ posture, label }) => (
            <DropdownMenuRadioItem key={posture} value={posture} closeOnSelect>
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** One service on a line: its icon, its name and state in words, and its menu where it may be changed. */
const ServiceRow = ({
  service,
  perms,
  words,
}: {
  service: Service;
  perms: Permissions;
  words: AppIntegrationWords;
}) => {
  const changes =
    perms.editable && service.group.tools.some((tool) => perms.canSet(tool));
  return (
    <li data-slot="app-service" {...stylex.props(styles.service)}>
      <span aria-hidden="true" {...stylex.props(styles.serviceIcon)}>
        <Icon icon={service.icon} />
      </span>
      <span {...stylex.props(styles.serviceWords)}>
        <span {...stylex.props(styles.serviceName)}>{service.name}</span>
        <span {...stylex.props(styles.serviceState)}>
          {stateLine(service, perms, words)}
        </span>
      </span>
      <span>
        {changes ? (
          <ServiceMenu service={service} perms={perms} words={words} />
        ) : null}
      </span>
    </li>
  );
};

/** Why a tool can't be turned on here, as a quiet lock that says it in a tooltip, on a press too. */
const Lock = ({
  words,
  tool,
}: {
  words: AppIntegrationWords;
  tool: AppTool;
}) => {
  const why =
    tool.unavailable === "blocked" ? words.blockedWord : words.unavailableWord;
  return (
    <Tooltip toggleable>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={why}
          {...stylex.props(styles.bare, styles.lock, focusRing)}
        >
          <Icon icon={LockIcon} />
        </button>
      </TooltipTrigger>
      <TooltipContent>{why}</TooltipContent>
    </Tooltip>
  );
};

/** One tool's control: its switch, a lock where it can't be chosen, or its choice in words. */
const ToolControl = ({
  tool,
  label,
  perms,
  words,
}: {
  tool: AppTool;
  label: string;
  perms: Permissions;
  words: AppIntegrationWords;
}) => {
  if (perms.surface === "preview") {
    return null;
  }
  if (perms.surface === "choose" && tool.unavailable !== undefined) {
    return <Lock tool={tool} words={words} />;
  }
  if (!perms.editable || !perms.canSet(tool)) {
    return perms.surface === "choose" ? (
      <ChoiceWord
        choice={isStale(tool) ? "never" : tool.choice}
        words={words}
      />
    ) : null;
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
const staleNoteOf = (tool: AppTool, words: AppIntegrationWords): string => {
  if (tool.paid === true) {
    return words.stalePaidNote;
  }
  return tool.kind === "read" ? words.staleReadNote : words.staleNote;
};

/** One tool: its short name (a press or a hover says all it does), its id where asked, and its control. */
const ToolRow = ({
  tool,
  ids,
  perms,
  words,
}: {
  tool: AppTool;
  ids: boolean;
  perms: Permissions;
  words: AppIntegrationWords;
}) => {
  const label = shortToolLabel(tool);
  const description = tool.description?.trim() ?? "";
  // A choice kept that it can't take now: said under its name.
  const stale = perms.surface === "choose" && isStale(tool);
  const off = perms.surface !== "preview" && !perms.isOn(tool);
  const name =
    description === "" || description === label ? (
      <span {...stylex.props(styles.ellipsis)}>{label}</span>
    ) : (
      <Tooltip toggleable>
        <TooltipTrigger asChild>
          <button type="button" {...stylex.props(styles.bare, focusRing)}>
            <span {...stylex.props(styles.ellipsis)}>{label}</span>
          </button>
        </TooltipTrigger>
        <TooltipContent>{description}</TooltipContent>
      </Tooltip>
    );
  return (
    <li data-slot="app-tool" {...stylex.props(styles.tool)}>
      <span {...stylex.props(styles.toolWords)}>
        <span {...stylex.props(styles.toolName, off && styles.toolOff)}>
          {name}
          {ids ? (
            <code title={tool.id} {...stylex.props(styles.toolId)}>
              {tool.id}
            </code>
          ) : null}
        </span>
        {stale ? (
          <span {...stylex.props(styles.help)}>{staleNoteOf(tool, words)}</span>
        ) : null}
      </span>
      <ToolControl tool={tool} label={label} perms={perms} words={words} />
    </li>
  );
};

/** The fine-tune panel's parts of a service: its tools that cost money, whether they read or change, apart. */
const PARTS = ["reads", "changes", "paid"] as const;

/** Which part of its service a tool stands in. */
const partOf = (tool: AppTool): (typeof PARTS)[number] => {
  if (tool.paid === true) {
    return "paid";
  }
  return tool.kind === "read" ? "reads" : "changes";
};

/** One part of a service's tools, under a quiet head of what they do. */
const ToolPart = ({
  part,
  tools,
  ids,
  perms,
  words,
}: {
  part: (typeof PARTS)[number];
  tools: readonly AppTool[];
  ids: boolean;
  perms: Permissions;
  words: AppIntegrationWords;
}) => {
  const headId = useId();
  return (
    <div {...stylex.props(styles.part)}>
      <p {...stylex.props(styles.partHead)}>
        <span id={headId} {...stylex.props(styles.partName)}>
          {words[part]}
        </span>
        <span>{part === "reads" ? words.readsHint : words.changesHint}</span>
      </p>
      <ul aria-labelledby={headId} {...stylex.props(styles.tools)}>
        {tools.map((tool) => (
          <ToolRow
            key={tool.id}
            tool={tool}
            ids={ids}
            perms={perms}
            words={words}
          />
        ))}
      </ul>
    </div>
  );
};

/** Every tool one by one, closed until asked: a search where there are many, and their ids on ask. */
const FineTune = ({
  services,
  count,
  perms,
  words,
}: {
  services: readonly Service[];
  count: number;
  perms: Permissions;
  words: AppIntegrationWords;
}) => {
  const [query, setQuery] = useState("");
  const [ids, setIds] = useState(false);
  const found = services
    .map((service) => ({ service, shown: foundIn(service, query) }))
    .filter(({ shown }) => shown.length > 0);
  return (
    <Collapsible variant="plain" fitContent>
      <CollapsibleTrigger>{words.fineTune(count)}</CollapsibleTrigger>
      <CollapsibleContent>
        <div data-slot="fine-tune" {...stylex.props(styles.panel)}>
          <div {...stylex.props(styles.bar)}>
            {count > SEARCH_FROM ? (
              <InputGroup size="sm" style={styles.search}>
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
            ) : null}
            <Toggle
              size="sm"
              pressed={ids}
              onPressedChange={setIds}
              style={styles.end}
            >
              {words.developerIds}
            </Toggle>
          </div>
          {found.length === 0 ? (
            <p {...stylex.props(styles.line)}>{words.noMatch}</p>
          ) : null}
          {found.map(({ service, shown }) => {
            const parts = PARTS.map((part) => ({
              part,
              tools: shown.filter((tool) => partOf(tool) === part),
            })).filter(({ tools }) => tools.length > 0);
            return (
              <div key={service.key} {...stylex.props(styles.group)}>
                <h4 {...stylex.props(styles.groupName)}>
                  <Icon icon={service.icon} />
                  {service.name}
                </h4>
                {parts.map(({ part, tools }) => (
                  <ToolPart
                    key={part}
                    part={part}
                    tools={tools}
                    ids={ids}
                    perms={perms}
                    words={words}
                  />
                ))}
              </div>
            );
          })}
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
};

/** What Grasp may do with an app, posture first, over a connection's choices or the company's block list. */
export const PosturePermissions = ({
  app,
  editable,
  words,
  onToolsChange,
  onBlock,
  head,
  notes,
}: {
  app: App;
  editable: boolean;
  words: AppIntegrationWords;
  onToolsChange:
    | ((changes: readonly { id: string; choice: AppToolChoice }[]) => unknown)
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
  const connected = app.chosen ?? app.connection !== undefined;
  const surface = surfaceOf(connected, onBlock);
  const perms = usePermissions({
    tools: app.tools ?? [],
    surface,
    editable,
    onToolsChange,
    onBlock,
  });
  const { tools } = perms;
  const services = servicesOf(tools, words.toolGroup, words.other);
  // A connection's line says how its tools stand now; with none on there is none, as the
  // host's notice says it (connection-tools.tsx), and the Off card is the one marked.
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
    line = words.mayDoBlock(app.name);
  } else if (surface === "preview") {
    line = words.mayDoPreview;
  }
  return (
    <section
      aria-labelledby={titleId}
      data-slot="permissions"
      {...stylex.props(styles.section)}
    >
      <div data-slot="permissions-head" {...stylex.props(styles.head)}>
        <div {...stylex.props(styles.headWords)}>
          <h3 id={titleId} {...stylex.props(styles.title)}>
            {words.mayDo}
          </h3>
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
            <Postures
              services={services}
              tools={tools}
              perms={perms}
              words={words}
              labelledBy={titleId}
            />
          ) : null}
          <ul aria-labelledby={titleId} {...stylex.props(styles.services)}>
            {services.map((service) => (
              <ServiceRow
                key={service.key}
                service={service}
                perms={perms}
                words={words}
              />
            ))}
          </ul>
          <FineTune
            services={services}
            count={tools.length}
            perms={perms}
            words={words}
          />
        </div>
      )}
    </section>
  );
};
