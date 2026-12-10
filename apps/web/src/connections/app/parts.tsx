// The small parts an app's panel, page and connect dialog share: its mark
// and its colour, the words of what Grasp may do (Never, Read, Write, Mixed, each with an icon, so
// colour is never the only mark) and the controls that set them (a group's three-way pill, a tool's
// Select, the presets over every tool), how many tools read and change as one line over a two-tone
// bar, a connection's state as a dot and a word, whether the app is offered, and the Manage menu.
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Switch } from "@grasp-os/ui/components/switch";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ChevronDownIcon,
  EllipsisIcon,
  EyeIcon,
  Icon,
  LockIcon,
  PencilIcon,
  TableIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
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
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { useMarkTint } from "./mark-tint.ts";
import type {
  App,
  AppConnection,
  AppState,
  AppTool,
  AppToolChoice,
} from "./model.ts";
import { choiceUnder, choicesFor, presetOf, toolTally } from "./tools.ts";
import type { ToolGroup, ToolPreset } from "./tools.ts";
import type { AppIntegrationWords } from "./words.ts";

/** What Grasp may do with a group: one choice for all its tools, or Mixed where they differ. */
export type GroupChoice = AppToolChoice | "mixed";

const HOVER = media.hover;

const styles = stylex.create({
  // Whether it is offered: its title and state, the line of what that means, the switch at the end.
  offer: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["4"],
    minWidth: 0,
  },
  offerWords: { display: "grid", gap: space["1"], minWidth: 0 },
  offerTitle: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  offerLine: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textWrap: "pretty",
  },
  // A state as a small pill: pine on a pine tint while on, muted while off.
  pill: {
    display: "inline-flex",
    alignItems: "center",
    paddingBlock: "1px",
    paddingInline: space["2"],
    borderRadius: radius.full,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
    backgroundColor: colors.muted,
    color: colors.mutedForeground,
    boxShadow: {
      default: "none",
      [media.forcedColors]: "inset 0 0 0 1px CanvasText",
    },
  },
  pillOn: {
    backgroundColor: `color-mix(in oklch, ${colors.pine} 10%, ${colors.card})`,
    color: colors.pine,
  },
  // A group's three-way pill, and Custom before it where its tools are set one by one.
  groupPills: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
  },
  // The presets over every tool: the pills, then the sentence and its tally, then the bar.
  presets: {
    display: "grid",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space.tableCellInline,
    borderBlockEnd: `${sizes.hairline} solid ${colors.border}`,
  },
  presetPills: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  preset: {
    display: "inline-flex",
    alignItems: "center",
    minHeight: sizes.controlXs,
    margin: 0,
    paddingBlock: 0,
    paddingInline: space["3"],
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: {
      default: colors.card,
      [HOVER]: { default: colors.card, ":hover": colors.muted },
    },
    boxShadow: {
      default: `inset 0 0 0 ${sizes.hairline} ${colors.border}`,
      [media.forcedColors]: "inset 0 0 0 1px CanvasText",
    },
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
    cursor: "pointer",
    transitionProperty: "background-color, color, box-shadow",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  presetOn: {
    backgroundColor: {
      default: colors.pine,
      [HOVER]: { default: colors.pine, ":hover": colors.pine },
    },
    boxShadow: {
      default: `inset 0 0 0 ${sizes.hairline} ${colors.pine}`,
      [media.forcedColors]: "inset 0 0 0 3px CanvasText",
    },
    color: colors.primaryForegroundOnColor,
  },
  presetLine: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    justifyContent: "space-between",
    columnGap: space["4"],
    rowGap: space["1"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  presetTally: {
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  // The tools' balance: read solid in pine, asked hatched in amber, off the quiet track.
  slimBar: {
    display: "flex",
    height: "4px",
    overflow: "hidden",
    borderRadius: radius.full,
    backgroundColor: colors.progressTrack,
    forcedColorAdjust: "none",
  },
  slimRead: {
    backgroundColor: {
      default: colors.pine,
      [media.forcedColors]: "CanvasText",
    },
  },
  slimAsk: {
    backgroundColor: colors.warning,
    backgroundImage: {
      default: `repeating-linear-gradient(135deg, transparent 0 2px, color-mix(in oklch, ${colors.card} 45%, transparent) 2px 4px)`,
      [media.forcedColors]:
        "repeating-linear-gradient(135deg, CanvasText 0 2px, transparent 2px 4px)",
    },
  },
  // A host's action, laid out as if it stood there itself.
  slot: { display: "contents" },
  // A mark the host gave, in its own box at the size asked.
  mark: { display: "inline-flex", flexShrink: 0 },
  word: {
    [iconVars.size]: sizes.iconSm,
    [iconVars.stroke]: sizes.iconStroke,
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  // Allowed in some way: the word in ink, so what Grasp may use stands out from the rest.
  wordOn: { color: colors.foreground },
  // How many read and change: the line, then the bar.
  balance: { display: "grid", gap: space["2"], minWidth: 0 },
  balanceLine: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["3"],
    rowGap: space["1"],
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    fontVariantNumeric: "tabular-nums",
  },
  key: { display: "inline-flex", alignItems: "center", gap: space["1"] },
  // The bar: reading solid, changing hatched, a gap between, so the two read apart in shape too.
  bar: { display: "flex", gap: "2px", height: space["2"], minWidth: 0 },
  part: { minWidth: "2px", borderRadius: "999px", forcedColorAdjust: "none" },
  grow: (share: number) => ({ flexGrow: share }),
  reads: {
    backgroundColor: {
      default: colors.foreground,
      [media.forcedColors]: "CanvasText",
    },
  },
  writes: {
    backgroundColor: "transparent",
    backgroundImage: {
      default: `repeating-linear-gradient(135deg, ${colors.mutedForeground} 0 2px, transparent 2px 4px)`,
      [media.forcedColors]:
        "repeating-linear-gradient(135deg, CanvasText 0 2px, transparent 2px 4px)",
    },
    boxShadow: {
      default: `inset 0 0 0 1px ${colors.mutedForeground}`,
      [media.forcedColors]: "inset 0 0 0 1px CanvasText",
    },
  },
  // The bar's key: a small swatch of each part before its count.
  swatch: {
    display: "inline-block",
    width: space["2"],
    height: space["2"],
    borderRadius: "2px",
    forcedColorAdjust: "none",
  },
  // A connection's state: a dot and its word.
  state: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    verticalAlign: "top",
  },
  dot: {
    width: "6px",
    height: "6px",
    borderRadius: "999px",
    flexShrink: 0,
    forcedColorAdjust: "none",
  },
  works: {
    backgroundColor: {
      default: colors.success,
      [media.forcedColors]: "CanvasText",
    },
  },
  attention: {
    backgroundColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
  },
  // A description cut at its lines, and the quiet button that shows it whole.
  clampText: { display: "block", whiteSpace: "pre-line", textWrap: "pretty" },
  clamped: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
  },
  more: {
    display: "inline-flex",
    marginBlockStart: space["1"],
    marginInlineStart: `calc(-1 * ${space["1"]})`,
    paddingBlock: 0,
    paddingInline: space["1"],
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    cursor: "pointer",
    transitionProperty: "color",
    transitionDuration: duration.hover,
  },
  none: {
    boxShadow: {
      default: `inset 0 0 0 1px ${colors.mutedForeground}`,
      [media.forcedColors]: "inset 0 0 0 1px CanvasText",
    },
  },
});

/** The app's mark at a size: the host's, or its first letter on a tile. */
export const AppMark = ({
  app,
  size,
}: {
  app: App;
  size: "sm" | "default" | "lg";
}) =>
  app.mark === undefined ? (
    <BrandIcon decorative name={app.name} size={size} />
  ) : (
    <span aria-hidden="true" {...stylex.props(styles.mark)}>
      {app.mark}
    </span>
  );

/** The app's own colour for the dither behind its head: the host's, else read from its mark, else none (the mint). */
export const useAppTint = (app: App) => {
  const read = useMarkTint(app.tint === undefined ? app.markSrc : undefined);
  return app.tint ?? read;
};

/** A choice's icon: a lock for Never, an eye for Read, a pen for Write, rows for Mixed. */
const iconOf: Record<GroupChoice, IconData> = {
  never: LockIcon,
  read: EyeIcon,
  write: PencilIcon,
  mixed: TableIcon,
};

/** A choice's word. */
export const wordOf = (choice: GroupChoice, words: AppIntegrationWords) =>
  ({
    never: words.never,
    read: words.read,
    write: words.write,
    mixed: words.mixed,
  })[choice];

/** The words for a choice, with its icon: what a member sees, and a summary row's end. */
export const ChoiceWord = ({
  choice,
  words,
}: {
  choice: GroupChoice;
  words: AppIntegrationWords;
}) => (
  <span {...stylex.props(styles.word, choice !== "never" && styles.wordOn)}>
    <Icon icon={iconOf[choice]} />
    {wordOf(choice, words)}
  </span>
);

/** A group's choice: its preset in Never, Read, Write, or Mixed where its tools differ. */
export const groupChoice = (group: ToolGroup): GroupChoice =>
  ({ off: "never", read: "read", all: "write", mixed: "mixed" } as const)[
    presetOf(group.tools)
  ];

/** The tools of a group that can be chosen set to one choice: Never, reads only, or reads and asked changes. */
export const underChoice = (group: ToolGroup, choice: AppToolChoice) => {
  const preset = ({ never: "off", read: "read", write: "all" } as const)[
    choice
  ];
  return group.open.map((tool) => ({
    id: tool.id,
    choice: choiceUnder(preset, tool),
  }));
};

const isChoice = (value: unknown): value is AppToolChoice =>
  value === "never" || value === "read" || value === "write";

/**
 * What Grasp may do with a group, as three segments on one soft track: Off, Read (reads only) and
 * Read & Ask (reads, and changes after asking), named by what it is for. A group that only reads
 * has no Read & Ask, one that only changes has Ask first in its place and no Read. A group whose
 * tools are set one by one has no segment pressed, and says Custom before them.
 */
export const GroupPills = ({
  group,
  label,
  words,
  onChange,
}: {
  group: ToolGroup;
  label: string;
  words: AppIntegrationWords;
  onChange: (choice: AppToolChoice) => void;
}) => {
  const value = groupChoice(group);
  const reads = group.open.some((tool) => tool.kind === "read");
  const writes = group.open.some((tool) => tool.kind !== "read");
  return (
    <span {...stylex.props(styles.groupPills)}>
      {value === "mixed" ? (
        <span {...stylex.props(styles.pill)}>{words.custom}</span>
      ) : null}
      <ToggleGroup
        aria-label={words.choiceOf(label)}
        onValueChange={(next) => {
          const [choice] = next;
          if (isChoice(choice)) {
            onChange(choice);
          }
        }}
        value={value === "mixed" ? [] : [value]}
      >
        <ToggleGroupItem value="never">{words.groupOff}</ToggleGroupItem>
        {reads ? (
          <ToggleGroupItem value="read">{words.groupRead}</ToggleGroupItem>
        ) : null}
        {writes ? (
          <ToggleGroupItem value="write">
            {reads ? words.groupReadAsk : words.groupAsk}
          </ToggleGroupItem>
        ) : null}
      </ToggleGroup>
    </span>
  );
};

/** A quiet Select of what Grasp may do with one tool: a tool that changes something always asks. */
export const ToolSelect = ({
  tool,
  words,
  onChange,
}: {
  tool: AppTool;
  words: AppIntegrationWords;
  onChange: (choice: AppToolChoice) => void;
}) => {
  const note = {
    never: words.neverNote,
    read: words.toolReadNote,
    write: words.toolWriteNote,
  };
  const choices = choicesFor(tool);
  // A choice it can't take now (a Read kept of a tool that now changes
  // something): where it stands, shown, never picked, as Mixed is.
  const stale = choices.includes(tool.choice) ? [] : [tool.choice];
  return (
    <Select
      value={tool.choice}
      items={[
        ...choices.map((choice) => ({
          value: choice,
          label: wordOf(choice, words),
          description: note[choice],
        })),
        ...stale.map((choice) => ({
          value: choice,
          label: wordOf(choice, words),
          description: words.staleNote,
          disabled: true,
        })),
      ]}
      onValueChange={(next) => {
        if (isChoice(next)) {
          onChange(next);
        }
      }}
    >
      <SelectTrigger
        aria-label={words.choiceOf(tool.name)}
        size="sm"
        variant="ghost"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent />
    </Select>
  );
};

/** How many tools read and how many change: one line, then a thin bar of the two, reading solid and changing hatched. */
export const Balance = ({
  tools,
  words,
}: {
  tools: readonly AppTool[];
  words: AppIntegrationWords;
}) => {
  const reads = tools.filter((tool) => tool.kind === "read").length;
  const writes = tools.length - reads;
  return (
    <div data-slot="app-balance" {...stylex.props(styles.balance)}>
      <p {...stylex.props(styles.balanceLine)}>
        <span {...stylex.props(styles.key)}>
          <span
            aria-hidden="true"
            {...stylex.props(styles.swatch, styles.reads)}
          />
          {words.readCount(reads)}
        </span>
        <span {...stylex.props(styles.key)}>
          <span
            aria-hidden="true"
            {...stylex.props(styles.swatch, styles.writes)}
          />
          {words.changeCount(writes)}
        </span>
      </p>
      {/* The line above says the counts; the bar shows their share. */}
      <div aria-hidden="true" {...stylex.props(styles.bar)}>
        {reads > 0 ? (
          <span
            {...stylex.props(styles.part, styles.reads, styles.grow(reads))}
          />
        ) : null}
        {writes > 0 ? (
          <span
            {...stylex.props(styles.part, styles.writes, styles.grow(writes))}
          />
        ) : null}
      </div>
    </div>
  );
};

/** A connection's state as a quiet dot and its word; Not connected without one. */
export const StateWord = ({
  state,
  words,
}: {
  state: AppState | undefined;
  words: AppIntegrationWords;
}) => {
  const word =
    state === undefined
      ? words.notConnected
      : {
          works: words.works,
          "needs-you": words.needsYou,
          "sign-in": words.signedOut,
          reconnect: words.stopped,
        }[state];
  const looks = {
    works: styles.works,
    "needs-you": styles.attention,
    "sign-in": styles.attention,
    reconnect: styles.attention,
  };
  const look = state === undefined ? styles.none : looks[state];
  return (
    <span {...stylex.props(styles.state)}>
      <span aria-hidden="true" {...stylex.props(styles.dot, look)} />
      {word}
    </span>
  );
};

/**
 * The app's description cut at two lines, with Show more under it where it runs longer (a press,
 * not a hover, so a touch screen reaches it too), and Show less once it is whole.
 */
export const Clamped = ({
  text,
  words,
}: {
  text: string;
  words: AppIntegrationWords;
}) => {
  const [whole, setWhole] = useState(false);
  const [cut, setCut] = useState(false);
  const box = useRef<HTMLSpanElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || whole) {
      return () => {
        // Whole, it is not measured.
      };
    }
    const measure = () => {
      setCut(text !== "" && element.scrollHeight > element.clientHeight + 1);
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(element);
    return () => {
      seen.disconnect();
    };
  }, [text, whole]);
  return (
    <>
      <span
        ref={box}
        id={id}
        {...stylex.props(styles.clampText, !whole && styles.clamped)}
      >
        {text}
      </span>
      {cut || whole ? (
        <button
          type="button"
          aria-expanded={whole}
          aria-controls={id}
          onClick={() => {
            setWhole(!whole);
          }}
          {...stylex.props(styles.more, focusRing)}
        >
          {whole ? words.showLess : words.showMore}
        </button>
      ) : null}
    </>
  );
};

/**
 * Whether the app is offered in the organization, as a setting of its own: its title (which names
 * the switch), its state as a pill beside it, the line of what that state means, and the switch at
 * its end. `membersConnect` says whether members connect accounts of their own, else they use the
 * connections an admin shares.
 */
export const OfferSetting = ({
  app,
  offered,
  membersConnect,
  onChange,
  words,
}: {
  app: string;
  offered: boolean;
  membersConnect: boolean;
  onChange: (offered: boolean) => void;
  words: AppIntegrationWords;
}) => {
  const id = useId();
  return (
    <div {...stylex.props(styles.offer)}>
      <div {...stylex.props(styles.offerWords)}>
        <p {...stylex.props(styles.offerTitle)}>
          <span id={`${id}-title`}>
            {words.offerTitle(app, membersConnect)}
          </span>
          <span {...stylex.props(styles.pill, offered && styles.pillOn)}>
            {offered ? words.offeredState : words.hiddenState}
          </span>
        </p>
        <p id={`${id}-line`} {...stylex.props(styles.offerLine)}>
          {offered
            ? words.offeredOn(app, membersConnect)
            : words.offeredOff(app)}
        </p>
      </div>
      <Switch
        aria-describedby={`${id}-line`}
        aria-labelledby={`${id}-title`}
        checked={offered}
        onCheckedChange={onChange}
      />
    </div>
  );
};

/**
 * The presets over every tool Grasp may use, at the top of "What Grasp may do": Turn all off
 * (where a connection may allow none), Read only and Read + Ask to change, each setting every tool
 * that can be chosen in one change, the one the tools stand at now pressed; then what they add up
 * to in a chat, in one sentence, with how many read, ask and are off; then the same as a thin bar.
 */
export const ToolPresets = ({
  app,
  tools,
  allowsNone,
  words,
  onChange,
}: {
  app: string;
  tools: readonly AppTool[];
  /** A connection may allow no tool at all: Turn all off is offered. */
  allowsNone: boolean;
  words: AppIntegrationWords;
  onChange: (changes: readonly { id: string; choice: AppToolChoice }[]) => void;
}) => {
  const tally = toolTally(tools);
  const open = tools.filter((tool) => tool.unavailable === undefined);
  const changesTo = (preset: ToolPreset) =>
    open.flatMap((tool) => {
      const choice = choiceUnder(preset, tool);
      return choice === tool.choice ? [] : [{ id: tool.id, choice }];
    });
  const presets: { preset: ToolPreset; label: string }[] = [
    ...(allowsNone ? [{ preset: "off" as const, label: words.allOff }] : []),
    ...(tally.openReads > 0
      ? [{ preset: "read" as const, label: words.readOnly(tally.openReads) }]
      : []),
    ...(tally.openWrites > 0
      ? [
          {
            preset: "all" as const,
            label:
              tally.openReads > 0
                ? words.readAndAsk(open.length)
                : words.askOnly(tally.openWrites),
          },
        ]
      : []),
  ];
  let sentence = words.readsAndAsks;
  if (tally.reads === 0 && tally.asks === 0) {
    sentence = words.nothingAllowed(app);
  } else if (tally.asks === 0) {
    sentence = words.readsOnly;
  }
  return (
    <div data-slot="app-presets" {...stylex.props(styles.presets)}>
      <fieldset
        aria-label={words.presets}
        {...stylex.props(styles.presetPills)}
      >
        {presets.map(({ preset, label }) => {
          const changes = changesTo(preset);
          const on = changes.length === 0;
          return (
            <button
              aria-pressed={on}
              key={preset}
              onClick={() => {
                if (!on) {
                  onChange(changes);
                }
              }}
              type="button"
              {...stylex.props(styles.preset, on && styles.presetOn, focusRing)}
            >
              {label}
            </button>
          );
        })}
      </fieldset>
      <p {...stylex.props(styles.presetLine)}>
        <span>{sentence}</span>
        <span {...stylex.props(styles.presetTally)}>
          {words.tally(tally.reads, tally.asks, tally.off)}
        </span>
      </p>
      {/* The line above says the counts; the bar shows their share. */}
      <div aria-hidden="true" {...stylex.props(styles.slimBar)}>
        {tally.reads > 0 ? (
          <span {...stylex.props(styles.slimRead, styles.grow(tally.reads))} />
        ) : null}
        {tally.asks > 0 ? (
          <span {...stylex.props(styles.slimAsk, styles.grow(tally.asks))} />
        ) : null}
        {tally.off > 0 ? (
          <span {...stylex.props(styles.grow(tally.off))} />
        ) : null}
      </div>
    </div>
  );
};

/** What the host does for the app's actions; each left out is not offered. */
export interface AppActions {
  /**
   * A Connect of the host's own that opens its connect dialog:
   * in place of a plain Connect button, for an app not connected or to connect again, so the dialog
   * grows from it.
   */
  connect?: ReactNode;
  /** Connect it, or connect it again, where no `connect` is given. */
  onConnect?: (app: App) => void;
  /** Sign in again: to `connection` where the page's row of that account asks. */
  onSignIn?: (app: App, connection?: AppConnection) => void;
  /** Connect a second account. */
  onConnectAnother?: (app: App) => void;
  /** Enter again the client the company registered at the app's vendor, in place of the one kept. */
  onNewClient?: (app: App) => void;
  /** Disconnect it (the host asks first): `connection` where the page's row of that account asks. */
  onDisconnect?: (app: App, connection?: AppConnection) => void;
  /**
   * The person is a member, who cannot connect apps: where the app waits to be connected, the page
   * and the panel say "An admin connects this" in place of Connect. Left out, a missing Connect shows
   * nothing (the host still loading what it needs), never that line.
   * @default false
   */
  member?: boolean;
}

/** Manage: a menu of what can be done to the connection, Disconnect last. */
export const ManageMenu = ({
  app,
  actions,
  words,
  size,
  asState = false,
  icon = false,
}: {
  app: App;
  actions: AppActions;
  words: AppIntegrationWords;
  size: "xs" | "sm";
  asState?: boolean;
  /** The trigger is a quiet ⋯ named Manage, where the line beside it already says the state (the page's head). */
  icon?: boolean;
}) => {
  // With `asState` the trigger is the connection's state ("Connected"), so no Status line repeats it.
  const state = <StateWord state={app.connection?.state} words={words} />;
  const items: { label: string; run: (app: App) => void; danger?: boolean }[] =
    [];
  if (actions.onSignIn !== undefined) {
    items.push({ label: words.signInAgain, run: actions.onSignIn });
  }
  if (actions.onConnectAnother !== undefined) {
    items.push({ label: words.connectAnother, run: actions.onConnectAnother });
  }
  if (actions.onNewClient !== undefined) {
    items.push({ label: words.newClient, run: actions.onNewClient });
  }
  if (actions.onDisconnect !== undefined) {
    items.push({
      label: words.disconnect,
      run: actions.onDisconnect,
      danger: true,
    });
  }
  if (items.length === 0) {
    return asState ? state : null;
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        asChild
        {...(asState ? { "aria-label": words.manage } : {})}
      >
        {icon ? (
          <Button
            aria-label={words.manage}
            size={size === "xs" ? "icon-xs" : "icon-sm"}
            variant="ghost"
          >
            <Icon icon={EllipsisIcon} />
          </Button>
        ) : (
          <Button size={size} variant="outline">
            {asState ? state : words.manage}
            <Icon icon={ChevronDownIcon} />
          </Button>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {items.map((item) => (
          <DropdownMenuItem
            key={item.label}
            variant={item.danger === true ? "destructive" : undefined}
            onSelect={() => {
              item.run(app);
            }}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/** Connect, or Connect again: the host's dialog trigger where given, else a plain button. */
export const ConnectAction = ({
  app,
  actions,
  words,
  size,
}: {
  app: App;
  actions: AppActions;
  words: AppIntegrationWords;
  size: "xs" | "sm";
}) => {
  if (actions.connect !== undefined) {
    return <span {...stylex.props(styles.slot)}>{actions.connect}</span>;
  }
  return actions.onConnect === undefined ? null : (
    <Button
      onClick={() => {
        actions.onConnect?.(app);
      }}
      size={size}
    >
      {app.connection === undefined ? words.connect : words.connectAgain}
    </Button>
  );
};

/** Whether the person may connect it: the host gave a Connect (an admin), else it is said why not. */
export const canConnect = (actions: AppActions) =>
  actions.connect !== undefined || actions.onConnect !== undefined;

/**
 * Whether the app asks to be connected (again) before anything else: none
 * yet; or it stopped, and Connect is offered here, or it is the company's
 * and waits for an admin (`member`). One that stopped which is connected
 * again some other way (disconnected first, from Manage), and a member's
 * own, which never waits for an admin, keep their Manage menu.
 */
export const asksConnect = (app: App, actions: AppActions) =>
  app.connection === undefined ||
  (app.connection.state === "reconnect" &&
    (canConnect(actions) ||
      (actions.member === true && app.connection.forWhom === "everyone")));
