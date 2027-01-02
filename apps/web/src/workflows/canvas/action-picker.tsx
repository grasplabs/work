import type {
  WorkflowAction,
  WorkflowAppFunction,
} from "@grasp-os/shared/workflow-actions";
import { Button } from "@grasp-os/ui/components/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandList,
} from "@grasp-os/ui/components/command";
import type {
  CommandGroupData,
  CommandItemData,
} from "@grasp-os/ui/components/command";
import { Dialog, DialogContent } from "@grasp-os/ui/components/dialog";
import {
  InPopoverContext,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import { popoverMarker } from "@grasp-os/ui/components/popover.stylex";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ArrowUpRightIcon,
  CableIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Icon,
  LoaderIcon,
  MessageCircleIcon,
  PencilIcon,
  SearchIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { scrollbarHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReactElement } from "react";
import { flushSync } from "react-dom";

import { connectorKey } from "../../connections/connectors.ts";
import { ErrorText } from "../../errors/error-text.tsx";
import { failureText } from "../../errors/error-words.ts";
import { belowPhone } from "../../hooks/use-narrow.ts";
import { humanized } from "../../humanized.ts";
import { useRoleWords } from "../../teammates/jobs.ts";
import type { CallableMember } from "../insert-action.ts";
import type { Soul } from "../souls.ts";
import type { ActionChoice, FileAction } from "../step-bindings.ts";
import {
  actionName,
  fileActions,
  firstSentence,
  found,
  settled,
  useActions,
} from "../workflow-actions.ts";
import type { ActionList, CallableApp, Searched } from "../workflow-actions.ts";
import { stepAppOf } from "./step-app.tsx";
import type { StepApp, StepCatalog } from "./step-app.tsx";
import { groupOf, kindIconOf, Mark, toneOf } from "./step-mark.tsx";
import type { StepGroup, StepTone } from "./step-mark.tsx";

// What a builder adds where a `+` was pressed: a searchable list, its
// field focused as it opens, the arrows, Enter and Escape as a command
// list takes them. As it opens it names the steps of every day, then the
// apps the workflow may work in, each opening its own actions, then what
// chooses the way, with one group of them a press away; a search goes
// through every one of them at once. What a step may call is core's
// one catalog (workflows/actions.ts), the same Grasp's chat reads. An app
// that isn't connected says so and where to connect it, and what Grasp
// can't check says that: neither adds a step that could never run. Each row
// has the mark its step has on the canvas (step-mark.tsx), and one that
// opens more says so at its end, and what it opened has the way back above
// its list. A choice makes the step; its panel then fills it in. On a phone
// it is a sheet along the bottom, as a test and Publish are: beside its `+`
// there is no room for it.

// Read as the list opens rather than followed: a workflow has several of
// these for each step.

// Tall enough to choose from at a glance, and never past the room there is.
// Short enough to fit below the `+` under a canvas's steps on a laptop's
// window, 800 pixels high and up, so it seldom turns above one and covers
// them; turned above one, it stops short of the page's top bar, as the
// window's edge stops it, so it stays over the canvas. It is this tall
// whatever it lists, so opening an app or typing never moves it from beside
// its `+`. At its most, the steps of every day show whole, with the fade at
// its foot saying the list goes on.
const MOST = "clamp(20rem, 100dvh - 32rem, 24rem)";
const TALL = `min(${MOST}, var(--available-height, ${MOST}))`;
const ABOVE = `min(${MOST}, calc(var(--available-height, ${MOST}) - ${size.appShellBar}))`;
const turnedUp = ":is([data-side=top])";
// More Apps than this are one row that opens them, so the steps of every day
// stay in sight as the list opens.
const APPS_SHOWN = 3;
// The sheet's search row, as tall as puts its middle level with Damsko's close
// button, and what that button takes of its end.
const HEAD = `calc(2 * ${space["6"]} + ${font.textBaseLine})`;
const CLOSE = `calc(${space["6"]} + ${size.controlSm})`;

const styles = stylex.create({
  picker: {
    width: "min(360px, calc(100vw - 2rem))",
    maxHeight: { default: TALL, [turnedUp]: ABOVE },
  },
  chooser: {
    height: {
      default: TALL,
      [stylex.when.ancestor(turnedUp, popoverMarker)]: ABOVE,
    },
  },
  // As tall as what it lists, up to most of a phone, and never so short that
  // a search's every keystroke moves its top. Damsko's own most keeps it
  // within the window, and over a keyboard.
  sheet: { minHeight: "16rem" },
  sheetBody: { flexGrow: 1, minHeight: 0, maxHeight: "40rem" },
  // Its line goes on under the close button; `overflow: hidden` clips the
  // search row's own bottom hairline so the two borders never double-stack.
  sheetHead: {
    flexShrink: 0,
    overflow: "hidden",
    paddingInlineEnd: CLOSE,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
  },
  sheetSearch: {
    minHeight: HEAD,
    marginBlockEnd: `calc(-1 * ${size.hairline})`,
  },
  // All the search and what is above the list leave. It scrolls here, not in
  // the list, to keep what the keys are on clear of the foot.
  scroller: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    scrollPaddingBlockEnd: space["6"],
  },
  // Its last row clear of a phone's home bar.
  scrollerSheet: { paddingBlockEnd: "env(safe-area-inset-bottom)" },
  // The way back to where it was opened from, on the list's own inset.
  back: {
    flexShrink: 0,
    alignSelf: "flex-start",
    marginInline: space["2"],
    marginBlockStart: space["2"],
  },
  groups: {
    flexShrink: 0,
    width: "auto",
    marginInline: space["2"],
    marginBlockStart: space["2"],
  },
  list: { maxHeight: "none" },
  // Fades what goes on below, whatever the motion asked for. It has room of
  // its own after the last row, so nothing is under it at the end.
  foot: {
    display: "block",
    position: "sticky",
    insetBlockEnd: 0,
    height: space["6"],
    marginBlockStart: `calc(-1 * ${space.popupPadding})`,
    backgroundImage: {
      default: `linear-gradient(to bottom, transparent, ${colors.popover} 80%)`,
      [media.forcedColors]: "none",
    },
    pointerEvents: "none",
  },
  footSheet: {
    backgroundImage: {
      default: `linear-gradient(to bottom, transparent, ${colors.card} 80%)`,
      [media.forcedColors]: "none",
    },
  },
  onward: { display: "inline-flex", color: colors.mutedForeground },
  failure: {
    flexShrink: 0,
    paddingInline: space["3"],
    paddingBlock: space["2"],
  },
});

/** The built-in kinds, by the value the list gives them. */
type Kind = Exclude<
  ActionChoice,
  {
    kind: "connection" | "app" | "files" | "action" | "function" | "teammate";
  }
>["kind"];

/** What the workflow lacks for a step of a kind to pass, if anything (`lackFor`). */
export type LackOf = (
  choice: ActionChoice
) => "model" | "decisions" | "events" | null;

/** An app the list is opened to, and what a row of it leads to. */
type Shown =
  | { kind: "connector"; key: string; name: string }
  | { kind: "files" }
  | { kind: "souls" }
  /** The apps that aren't connected yet. */
  | { kind: "connect" }
  /** Every Grasp App, where there are more than the list shows as it opens. */
  | { kind: "apps" }
  /** A Grasp App's functions, opened from the list of every App or not. */
  | { kind: "app"; app: CallableApp; inApps?: true };

/** A row of the list: what it says, what finds it, and what choosing it does. */
interface Row
  extends Omit<CommandItemData, "icon" | "media" | "end">, Searched {
  label: string;
  /** Its mark, on a tile as the canvas's: an app's own, or an icon of a tone. */
  icon: IconData;
  tone?: StepTone;
  app?: StepApp | undefined;
  /** It opens more: here, or in another tab. */
  opens?: "here" | "away";
  /** Adds its step. The list closes once it is done, and says why where it can't. */
  add?: () => void | Promise<void>;
  /** Goes on in the list, or elsewhere. */
  go?: () => void;
  /** The group it stands in while nothing is searched. */
  group: string;
}

/** An app of the catalog: its actions, or only its name while it isn't connected. */
interface ListedApp {
  key: string;
  name: string;
  source: WorkflowAction["source"];
  id: string;
  actions: WorkflowAction[];
  /** Someone's account of it is there to act with. */
  connected: boolean;
}

/** The apps `actions` belong to, those with an account first, then the catalog's others, by their names. */
const appsOf = (
  actions: readonly WorkflowAction[],
  catalog: StepCatalog
): ListedApp[] => {
  const apps = new Map<string, ListedApp>();
  for (const action of actions) {
    const key = connectorKey(action.source, action.connector);
    const app = apps.get(key) ?? {
      key,
      name: action.app,
      source: action.source,
      id: action.connector,
      actions: [],
      connected: false,
    };
    app.actions.push(action);
    // Not by its status: one no workflow can use says only that.
    app.connected ||= action.connections.length > 0;
    apps.set(key, app);
  }
  for (const entry of catalog.values()) {
    const key = connectorKey(entry.source, entry.id);
    if (!apps.has(key) && entry.supersededBy === undefined) {
      apps.set(key, {
        key,
        name: entry.name,
        source: entry.source,
        id: entry.id,
        actions: [],
        connected: false,
      });
    }
  }
  const all = [...apps.values()];
  return [
    ...all.filter(({ connected }) => connected),
    ...all.filter(({ connected }) => !connected),
  ];
};

/** What an action does, in words people search by, beside its app's own English: by the words its name or description has. */
const useIntentWords = (): ((text: string) => string[]) => {
  const { t } = useLingui();
  const intents: [RegExp, string][] = [
    [
      /\b(?:sends?|posts?|repl(?:y|ies))/iu,
      t({
        message: "send reply notify",
        context: "words an action is searched by, apart by spaces",
      }),
    ],
    [
      /\b(?:creates?|adds?|puts?|writes?)\b/iu,
      t({
        message: "create add new",
        context: "words an action is searched by, apart by spaces",
      }),
    ],
    [
      /\b(?:updates?|changes?|modif(?:y|ies)|moves?)\b/iu,
      t({
        message: "update change edit",
        context: "words an action is searched by, apart by spaces",
      }),
    ],
    [
      /\b(?:lists?|gets?|reads?|search(?:es)?|finds?)\b/iu,
      t({
        message: "find search read get",
        context: "words an action is searched by, apart by spaces",
      }),
    ],
    [
      /mail/iu,
      t({
        message: "email mail message",
        context: "words an action is searched by, apart by spaces",
      }),
    ],
    [
      /calendar|\bevents?\b/iu,
      t({
        message: "calendar event meeting appointment",
        context: "words an action is searched by, apart by spaces",
      }),
    ],
    [
      /\bfiles?\b|attachment|document/iu,
      t({
        message: "file attachment document",
        context: "words an action is searched by, apart by spaces",
      }),
    ],
  ];
  return (text) =>
    intents.flatMap(([asked, words]) => (asked.test(text) ? [words] : []));
};

/** What the list calls each group of steps: a step's mark has its group's colour (step-mark.tsx). */
const useGroupNames = (): Record<StepGroup, string> => {
  const { t } = useLingui();
  return {
    apps: t({
      message: "In your apps",
      context: "what a workflow step does in an app",
    }),
    work: t({
      message: "Get work done",
      context: "steps of a workflow that do something",
    }),
    next: t({
      message: "Decide what happens next",
      context: "steps of a workflow that choose its way",
    }),
  };
};

/** The groups the list can be narrowed to, in the order they stand. */
const GROUPS = ["apps", "work", "next"] as const satisfies StepGroup[];

/** Narrows the list to one group of steps, or none: one choice always stands. */
const GroupFilter = ({
  only,
  onOnly,
}: {
  only: StepGroup | undefined;
  onOnly: (group: StepGroup | undefined) => void;
}) => {
  const { t } = useLingui();
  const names: Record<StepGroup, string> = {
    apps: t({ message: "Apps", context: "a filter of workflow steps" }),
    work: t({ message: "Work", context: "a filter of workflow steps" }),
    next: t({ message: "Logic", context: "a filter of workflow steps" }),
  };
  return (
    <ToggleGroup
      aria-label={t`Kind of step`}
      deselectable={false}
      fullWidth
      // A press takes the keys: a mouse's gives them back to the search field,
      // to type or go on by arrows. A finger's doesn't, which keeps a phone's
      // keyboard down, nor does one by the keys, which are at work here.
      onClick={({ currentTarget, nativeEvent }) => {
        if (
          nativeEvent instanceof PointerEvent &&
          nativeEvent.pointerType === "mouse"
        ) {
          currentTarget.parentElement?.querySelector("input")?.focus();
        }
      }}
      onValueChange={([picked]) => {
        onOnly(GROUPS.find((group) => group === picked));
      }}
      size="sm"
      style={styles.groups}
      value={[only ?? "all"]}
    >
      <ToggleGroupItem value="all">
        {t({ message: "All", context: "a filter of workflow steps" })}
      </ToggleGroupItem>
      {GROUPS.map((group) => (
        <ToggleGroupItem key={group} value={group}>
          {names[group]}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
};

/** The workflow's own kinds of step. */
const useKindRows = (lackOf: LackOf, onPick: OnPick): Row[] => {
  const { t } = useLingui();
  const needsReply = lackOf({ kind: "waitForEvent" }) === "events";
  const groups = useGroupNames();
  const row = (
    kind: Kind,
    shown: Pick<Row, "label" | "description"> & { words?: string[] }
  ): Row => ({
    words: [],
    icon: kindIconOf(kind),
    tone: toneOf(kind),
    ...shown,
    value: kind,
    group: groups[groupOf(kind)],
    add: () => {
      onPick({ kind });
    },
  });
  return [
    row("generate", {
      label: t({ message: "Ask AI", context: "a workflow step" }),
      description: t`Reads, writes or decides for you.`,
      words: [
        t({
          message: "extract summarize classify",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
    }),
    row("decide", {
      label: t({ message: "Ask a person", context: "a workflow step" }),
      words: [
        t({
          message: "approve approval decide",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
      description: t`Someone approves or answers first.`,
    }),
    row("recall", {
      label: t`Search the Brain`,
      description: t`Finds what your company already knows.`,
    }),
    row("value", {
      label: t({ message: "Prepare data", context: "a workflow step" }),
      words: [
        t({
          message: "calculate add total combine text value formula variable",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
      description: t`Calculates or combines text for later steps.`,
    }),
    row("if", {
      label: t({
        message: "Branch",
        context: "a workflow step that goes one way or another",
      }),
      words: [
        t({
          message: "if else condition rule path",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
      description: t`Takes one path or another, by a rule.`,
    }),
    row("forEach", {
      label: t({ message: "Loop", context: "a workflow step that repeats" }),
      words: [
        t({
          message: "for each repeat list every",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
      description: t`Repeats its steps for every item.`,
    }),
    row("repeat", {
      label: t`Repeat until done`,
      words: [
        t({
          message: "repeat while until paginate cursor poll loop",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
      description: t`Repeats its steps until a rule is met.`,
    }),
    row("try", {
      label: t`Handle a failure`,
      words: [
        t({
          message: "try catch fail error retry",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
      description: t`Decides what happens if steps fail.`,
    }),
    row("wait", {
      label: t({ message: "Wait", context: "a workflow step" }),
      words: [
        t({
          message: "delay pause",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
      description: t`Waits for a set time.`,
    }),
    row("waitForEvent", {
      label: needsReply ? t`Wait for an email reply` : t`Wait for an event`,
      words: [
        t({
          message: "webhook event",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
      description: t`Goes on as soon as it arrives.`,
    }),
    row("end", {
      label: t`Finish successfully`,
      words: [
        t({
          message: "end finish return done complete",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
      description: t`Ends the run here as completed.`,
    }),
    row("raise", {
      label: t`Stop with an error`,
      words: [
        t({
          message: "raise error fail end",
          context: "words a workflow step is searched by, apart by spaces",
        }),
      ],
      description: t`Ends the run as failed and says why.`,
    }),
  ];
};

type OnPick = (choice: ActionChoice) => void;

/** What a step does with the run's own files. */
const useFileRows = (onPick: OnPick): Row[] => {
  const { t } = useLingui();
  const group = t({
    message: "Files",
    context: "the files a workflow run has",
  });
  const shown: Record<FileAction, { label: string; description: string }> = {
    read: {
      label: t`Read a file`,
      description: t`Gets the text of a PDF or text file.`,
    },
    write: {
      label: t`Save text as a file`,
      description: t`Makes a file later steps can send.`,
    },
    list: {
      label: t`List the run's files`,
      description: t`Every file this run has so far.`,
    },
    delete: {
      label: t`Delete a file`,
      description: t`Takes a file out of this run.`,
    },
  };
  return fileActions.map((action): Row => ({
    value: `files:${action}`,
    ...shown[action],
    icon: kindIconOf("files"),
    tone: toneOf("files"),
    words: [
      t({
        message: "attachment document pdf csv",
        context: "words a workflow step is searched by, apart by spaces",
      }),
      group,
    ],
    group,
    add: () => {
      onPick({ kind: "files", action, called: shown[action].label });
    },
  }));
};

/** The Souls a step may ask for a draft, or why there are none to show. */
const useSoulRows = (
  { souls }: Reading,
  onPick: OnPick,
  onRead: () => void
): { rows: Row[]; states: Row[] } => {
  const { t } = useLingui();
  const roleWords = useRoleWords();
  const group = t({ message: "Ask a Soul", context: "a workflow step" });
  const say = (label: string, more: Partial<Row> = {}): Row => ({
    value: "state:souls",
    label,
    icon: kindIconOf("teammate"),
    tone: toneOf("teammate"),
    disabled: true,
    words: [],
    group,
    ...more,
  });
  if (souls === undefined) {
    return {
      rows: [],
      states: [say(t`Loading your Souls…`, { icon: LoaderIcon })],
    };
  }
  if (souls === "failed") {
    return {
      rows: [],
      states: [
        say(t`Try again`, {
          description: t`Your Souls couldn't be loaded.`,
          disabled: false,
          go: onRead,
        }),
      ],
    };
  }
  return {
    rows: souls.map((soul): Row => {
      const app = stepAppOf({ kind: "teammate", ...soul }, new Map());
      return {
        value: `soul:${soul.teammateId}`,
        label: soul.name,
        description: roleWords(soul.role),
        icon: kindIconOf("teammate"),
        app,
        tone: toneOf("teammate", app),
        words: [
          soul.role,
          group,
          t({
            message: "soul teammate",
            context: "words a workflow step is searched by, apart by spaces",
          }),
        ],
        group,
        add: () => {
          onPick({ kind: "teammate", teammate: soul, called: group });
        },
      };
    }),
    states: souls.length === 0 ? [say(t`No Soul takes work now.`)] : [],
  };
};

/** The actions of one app, and the way to connect it while it isn't. */
const useActionRows = (onPick: OnPick): ((app: ListedApp) => Row[]) => {
  const { t } = useLingui();
  const actions = useActions();
  const intentsOf = useIntentWords();
  return (app) => {
    const { name } = app;
    const connect: Row = {
      value: `connect:${app.key}`,
      label: t`Connect ${name}`,
      description: t`Then its actions are ready to add here.`,
      icon: CableIcon,
      opens: "away",
      words: [],
      group: name,
      go: () => {
        window.open(
          `/connectors/${encodeURIComponent(app.key)}`,
          "_blank",
          "noopener"
        );
      },
    };
    return [
      ...(app.connected ? [] : [connect]),
      ...app.actions.map((action): Row => {
        const called = actionName(action);
        const said = firstSentence(action.description);
        // One of Grasp's own is called by it already.
        const about = action.source === "native" ? "" : said;
        return {
          value: `action:${app.key}:${action.action}`,
          label: called,
          description:
            action.status === "unsupported"
              ? t`Workflows can't use this one yet.`
              : about,
          // What it does to the app: only looks, or changes something.
          icon: action.readOnly ? SearchIcon : PencilIcon,
          disabled: action.status !== "available",
          words: [
            action.app,
            action.action,
            said,
            ...intentsOf(`${humanized(action.action)} ${said}`),
          ],
          group: name,
          add: async () => {
            if (actions === undefined) {
              return;
            }
            const made = await actions.prepare(action);
            onPick({
              kind: "action",
              ...made,
              action: action.action,
              called,
              answersFile: action.answersFile === true,
            });
          },
        };
      }),
    ];
  };
};

/** What the draft already calls that the catalog doesn't have: an action an admin described by hand, or an App this person can't open. */
const membersLeft = (
  members: readonly CallableMember[],
  { actions, apps }: ActionList
): CallableMember[] =>
  members.filter(({ choice, contract }) =>
    choice.kind === "connection"
      ? !actions.some(({ action }) => action === choice.action)
      : !apps.some(({ id }) => id === contract)
  );

const nothing: ActionList = { actions: [], apps: [] };

/** An App function's step name and the part of its App it is in: `board.setStage` is "Set stage" in "Board". */
interface CallName {
  called: string;
  area: string;
}

/**
 * What each of an App's `functions` is called, by its ID: by the last part
 * of its path, what it does ("Set stage"), the part before it as its area;
 * by its whole path where another of them ends the same way.
 */
const callNamesOf = (
  functions: readonly WorkflowAppFunction[]
): ReadonlyMap<string, CallName> => {
  const parts = functions.map(({ function: id, path }) => {
    const at = path.lastIndexOf(".");
    return {
      id,
      path,
      area: at === -1 ? "" : humanized(path.slice(0, at)),
      does: humanized(path.slice(at + 1)),
    };
  });
  return new Map(
    parts.map(({ id, path, area, does }) => [
      id,
      {
        called:
          parts.filter((other) => other.does === does).length > 1
            ? humanized(path)
            : does,
        area,
      },
    ])
  );
};

/** What is read of the catalog while the list is open. */
interface Reading {
  list: ActionList | undefined;
  failed: boolean;
  /** The Souls that take work now. */
  souls: readonly Soul[] | "failed" | undefined;
  /** Each App's functions, by its ID, once it was opened or searched. */
  functions: Readonly<
    Record<string, readonly WorkflowAppFunction[] | "failed">
  >;
}

/** The list's rows: `shown`'s own, else every one, with what is read now. */
const useRows = ({
  members,
  lackOf,
  catalog,
  reading,
  onPick,
  onAsk,
  onShow,
  onRead,
  onReadSouls,
  onSearchApps,
}: {
  members: readonly CallableMember[];
  lackOf: LackOf;
  catalog: StepCatalog;
  reading: Reading;
  onPick: OnPick;
  onAsk: (() => void) | undefined;
  onShow: (shown: Shown) => void;
  onRead: () => void;
  onReadSouls: () => void;
  /** Reads what every App not read yet offers. */
  onSearchApps: () => void;
}) => {
  const { t } = useLingui();
  const kinds = useKindRows(lackOf, onPick);
  const files = useFileRows(onPick);
  const rowsOf = useActionRows(onPick);
  const souls = useSoulRows(reading, onPick, onReadSouls);
  const known = useActions() !== undefined;
  const list = reading.list ?? nothing;
  // Until the catalog came, an app it lists can't be told from one with no actions.
  const apps = reading.list === undefined ? [] : appsOf(list.actions, catalog);
  const connected = apps.filter((app) => app.connected);
  const others = apps.filter((app) => !app.connected);
  // The mark its steps have on the canvas: its logo, else a call's.
  const markOf = ({ source, id }: ListedApp) => {
    const app = stepAppOf({ kind: "connection", source, id }, catalog);
    return { app, icon: kindIconOf("call"), tone: toneOf("call", app) };
  };
  const groups = useGroupNames();
  const inApps = groups.apps;
  const unready = t({
    message: "Not connected yet",
    context: "apps a workflow could work in",
  });
  const doorTo = (app: ListedApp, description: string): Row => ({
    value: `open:${app.key}`,
    label: app.name,
    description,
    ...markOf(app),
    opens: "here",
    words: [],
    group: inApps,
    go: () => {
      onShow({ kind: "connector", key: app.key, name: app.name });
    },
  });
  const countOf = ({ actions: { length } }: ListedApp): string =>
    t`${plural(length, { one: "# action", other: "# actions" })}`;
  const yourApps = t`Your Apps`;
  const appDoor = (app: CallableApp, fromAll: boolean): Row => ({
    value: `open:app:${app.id}`,
    label: app.name,
    icon: kindIconOf("app"),
    opens: "here",
    words: [],
    group: fromAll ? yourApps : inApps,
    go: () => {
      onShow(
        fromAll ? { kind: "app", app, inApps: true } : { kind: "app", app }
      );
    },
  });
  const appCount = list.apps.length;
  const ready: Row[] = [
    ...connected.map((app) => doorTo(app, countOf(app))),
    ...(appCount > APPS_SHOWN
      ? [
          {
            value: "open:apps",
            label: yourApps,
            description: t`${plural(appCount, { one: "# App", other: "# Apps" })}`,
            icon: kindIconOf("app"),
            opens: "here",
            words: [],
            group: inApps,
            go: () => {
              onShow({ kind: "apps" });
            },
          } satisfies Row,
        ]
      : list.apps.map((app) => appDoor(app, false))),
  ];
  const connecting: Row[] =
    others.length === 0
      ? []
      : [
          {
            value: "open:connect",
            label: t`Connect an app`,
            description: t`Send email, update records and more.`,
            icon: CableIcon,
            opens: "here",
            words: [],
            group: inApps,
            go: () => {
              onShow({ kind: "connect" });
            },
          },
        ];
  const filesDoor: Row = {
    value: "open:files",
    label: files[0]?.group ?? "",
    icon: kindIconOf("files"),
    tone: toneOf("files"),
    description: t`Reads a PDF or text, or saves text.`,
    opens: "here",
    words: [],
    group: groups[groupOf("files")],
    go: () => {
      onShow({ kind: "files" });
    },
  };
  const soulsDoor: Row = {
    value: "open:souls",
    label: t({ message: "Ask a Soul", context: "a workflow step" }),
    icon: kindIconOf("teammate"),
    tone: toneOf("teammate"),
    description: t`Drafts an email someone checks first.`,
    opens: "here",
    words: [],
    group: groups[groupOf("teammate")],
    go: () => {
      onShow({ kind: "souls" });
    },
  };
  const own = membersLeft(members, list).map(
    ({ holder, member, contract, choice }, index): Row => ({
      value: `member:${String(index)}`,
      label: t({
        message: `${holder}: ${member}`,
        context: "an action a connected app can take, after the app's name",
      }),
      icon: kindIconOf("call"),
      words: [contract, member],
      group: t`Already in this workflow`,
      add: () => {
        onPick(choice);
      },
    })
  );
  const states: Row[] = [];
  if (known && reading.failed) {
    states.push({
      value: "retry",
      label: t`Try again`,
      description: t`Your apps couldn't be loaded.`,
      icon: CableIcon,
      words: [],
      group: inApps,
      go: onRead,
    });
  } else if (known && reading.list === undefined) {
    states.push({
      value: "loading",
      label: t`Loading your apps…`,
      icon: LoaderIcon,
      disabled: true,
      words: [],
      group: inApps,
    });
  }
  const ask: Row[] =
    onAsk === undefined
      ? []
      : [
          {
            value: "ask",
            label: t`Describe a step…`,
            icon: MessageCircleIcon,
            tone: "start",
            words: [
              t({
                message: "chat grasp",
                context:
                  "words a workflow step is searched by, apart by spaces",
              }),
            ],
            description: t`Tell Grasp in chat what it should do.`,
            group: t`With Grasp`,
            add: onAsk,
          },
        ];
  /** What an App's functions are, each as a row that calls it, saying whether it changes anything: on the App's mark, as the step it adds stands on the canvas. */
  const callsOf = (app: CallableApp): Row[] => {
    const read = reading.functions[app.id];
    if (read === undefined || read === "failed") {
      return [];
    }
    const names = callNamesOf(read);
    return read.map(({ function: id, path, readOnly }): Row => {
      const { called, area } = names.get(id) ?? { called: path, area: "" };
      let description = readOnly
        ? t`Looks something up.`
        : t`Changes something.`;
      if (area !== "") {
        description = readOnly
          ? t`Looks something up in ${area}.`
          : t`Changes something in ${area}.`;
      }
      return {
        value: `function:${app.id}:${id}`,
        label: called,
        description,
        icon: kindIconOf("app"),
        words: [app.name, path, area],
        group: app.name,
        add: () => {
          onPick({
            kind: "function",
            app: app.id,
            title: app.name,
            function: id,
            path,
            called,
          });
        },
      };
    });
  };
  /** How far a search of the Souls and of every App is, said under what it found: none once each was read. */
  const searching: Row[] =
    known && !Array.isArray(reading.souls) ? [...souls.states] : [];
  if (list.apps.some(({ id }) => reading.functions[id] === undefined)) {
    searching.push({
      value: "searching",
      label: t`Searching your Apps…`,
      icon: LoaderIcon,
      disabled: true,
      words: [],
      group: inApps,
    });
  } else if (list.apps.some(({ id }) => reading.functions[id] === "failed")) {
    searching.push({
      value: "search-again",
      label: t`Search your Apps again`,
      description: t`Some of them couldn't be searched.`,
      icon: kindIconOf("app"),
      words: [],
      group: inApps,
      go: onSearchApps,
    });
  }
  /** What of an App's functions is read, or why there are none to show. */
  const functionsOf = (shown: Extract<Shown, { kind: "app" }>): Row[] => {
    const { app } = shown;
    const read = reading.functions[app.id];
    const say = (label: string, more: Partial<Row> = {}): Row => ({
      value: `state:${app.id}`,
      label,
      icon: kindIconOf("app"),
      disabled: true,
      words: [],
      group: app.name,
      ...more,
    });
    if (read === undefined) {
      return [say(t`Loading what it can do…`, { icon: LoaderIcon })];
    }
    if (read === "failed") {
      return [
        say(t`Try again`, {
          description: t`What it can do couldn't be loaded.`,
          disabled: false,
          go: () => {
            onShow(shown);
          },
        }),
      ];
    }
    return read.length === 0
      ? [say(t`This App has nothing a workflow can use yet.`)]
      : callsOf(app);
  };
  const inApp = [...states, ...ready, ...connecting];
  const steps = [...kinds, soulsDoor, filesDoor];
  const inGroup = (group: StepGroup) =>
    steps.filter((row) => row.group === groups[group]);
  return {
    /** As the list opens: the steps of every day first, then the apps, then what chooses the way. */
    opening: [...inGroup("work"), ...inApp, ...own, ...inGroup("next"), ...ask],
    /** One group of that; Grasp's chat can make a step of any. */
    only: (group: StepGroup): Row[] => [
      ...(group === "apps" ? [...inApp, ...own] : inGroup(group)),
      ...ask,
    ],
    /** Everything a search goes through: each app's actions rather than the app. */
    searched: (): Row[] => [
      ...own,
      ...connected.flatMap((app) =>
        rowsOf(app).map((row): Row => ({
          ...row,
          ...markOf(app),
          // Out of its app's own list, its app says more than its words.
          description: row.disabled === true ? row.description : app.name,
        }))
      ),
      ...souls.rows,
      ...files,
      ...kinds,
      ...list.apps.map((app) => appDoor(app, false)),
      // Out of its App, with its name, as an app's actions are.
      ...list.apps.flatMap((app) =>
        callsOf(app).map((row) => ({ ...row, description: app.name }))
      ),
      ...others.map((app): Row => ({
        ...doorTo(app, t`Connect it to use it here.`),
        // Found by what it could do, too, where that is known.
        words: rowsOf(app).flatMap(({ label, words }) => [label, ...words]),
      })),
      ...ask,
    ],
    searching,
    of: (shown: Shown): Row[] => {
      if (shown.kind === "files") {
        return files;
      }
      if (shown.kind === "souls") {
        return [...souls.states, ...souls.rows];
      }
      if (shown.kind === "app") {
        return functionsOf(shown);
      }
      if (shown.kind === "apps") {
        return list.apps.map((app) => appDoor(app, true));
      }
      if (shown.kind === "connect") {
        // Those Grasp knows the actions of; a search finds every other.
        return [
          ...others
            .filter(({ actions }) => actions.length > 0)
            .map((app) => ({ ...doorTo(app, countOf(app)), group: unready })),
          {
            value: "all-apps",
            label: t`See all apps`,
            description: t`Find and connect any other app.`,
            icon: CableIcon,
            opens: "away",
            words: [],
            group: unready,
            go: () => {
              window.open("/connectors", "_blank", "noopener");
            },
          },
        ];
      }
      const app = apps.find(({ key }) => key === shown.key);
      return app === undefined ? [] : rowsOf(app);
    },
  };
};

/** `row` as the list draws it: its mark on its tile, in the apps' colour unless it says another, and where it leads at its end. */
const itemOf = ({
  words: _words,
  add: _add,
  go: _go,
  group: _group,
  icon,
  tone = "apps",
  app,
  opens,
  ...item
}: Row): CommandItemData => ({
  ...item,
  media: <Mark app={app} icon={icon} tone={tone} />,
  end:
    opens === undefined ? undefined : (
      <span {...stylex.props(styles.onward)}>
        <Icon icon={opens === "here" ? ChevronRightIcon : ArrowUpRightIcon} />
      </span>
    ),
});

/** `rows` in the groups they name, in the order those first stand. */
const grouped = (rows: readonly Row[]): CommandGroupData[] => {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const held = groups.get(row.group) ?? [];
    held.push(row);
    groups.set(row.group, held);
  }
  return [...groups].map(([label, items]) => ({
    type: "group",
    label,
    items: items.map(itemOf),
  }));
};

/** What the search field asks for: steps, or what of the app it was opened to. */
const usePlaceholder = (): ((shown: Shown | undefined) => string) => {
  const { t } = useLingui();
  return (shown) => {
    if (shown === undefined) {
      return t`Search steps…`;
    }
    const asked: Record<Exclude<Shown["kind"], "app" | "connector">, string> = {
      souls: t`Search Souls…`,
      files: t`Search file steps…`,
      connect: t`Search apps…`,
      apps: t`Search your Apps…`,
    };
    if (shown.kind !== "app" && shown.kind !== "connector") {
      return asked[shown.kind];
    }
    const name = shown.kind === "app" ? shown.app.name : shown.name;
    return t`Search ${name}…`;
  };
};

/** The list's search field: heading the sheet, its close button at the end. */
const StepSearch = ({
  sheet,
  placeholder,
}: {
  sheet: boolean;
  placeholder: string;
}) => {
  const { t } = useLingui();
  const field = (
    <CommandInput
      aria-label={t`Search steps`}
      placeholder={placeholder}
      style={sheet && styles.sheetSearch}
    />
  );
  return sheet ? <div {...stylex.props(styles.sheetHead)}>{field}</div> : field;
};

type Side = "bottom" | "right" | "top" | "left";

/**
 * What the list stands in: beside `trigger`, or a sheet along the bottom of
 * a phone. The trigger is the popover's either way, so it stays one element
 * and focus has it to go back to.
 */
const Surface = ({
  sheet,
  open,
  onOpenChange,
  side,
  trigger,
  children,
}: {
  sheet: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  side: Side;
  trigger: ReactElement;
  children: ReactElement;
}) => {
  const { t } = useLingui();
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Popover onOpenChange={onOpenChange} open={open && !sheet}>
        {/* Marked, so what floats over the canvas's top steps aside while it is open (canvas.styles.ts's `PICKING`). */}
        <PopoverTrigger asChild data-step-picker="" ref={opener}>
          {trigger}
        </PopoverTrigger>
        <PopoverContent align="start" side={side} style={styles.picker}>
          {children}
        </PopoverContent>
      </Popover>
      {sheet ? (
        <Dialog onOpenChange={onOpenChange} open={open}>
          {/* Focus starts on the sheet: in its search, it would bring up a
              phone's keyboard over the list. */}
          <DialogContent
            aria-label={t`Add step`}
            finalFocus={() => opener.current}
            initialFocus="content"
            style={styles.sheet}
          >
            {/* The sheet is a surface already: the Command draws none in it. */}
            <InPopoverContext value>{children}</InPopoverContext>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
};

/** What the list shows of the catalog, and what reads it: kept while the list is closed, for the next time it opens. */
const useReading = () => {
  const actions = useActions();
  const [reading, setReading] = useState<Reading>({
    list: undefined,
    failed: false,
    souls: undefined,
    functions: {},
  });
  /** Reads the catalog again: an app connected since is there. */
  const read = async (): Promise<void> => {
    if (actions === undefined) {
      return;
    }
    setReading((now) => ({
      ...now,
      list: now.list ?? actions.seen() ?? undefined,
      failed: false,
    }));
    const answer = await settled(actions.list);
    setReading((now) =>
      "error" in answer
        ? { ...now, failed: now.list === undefined }
        : { ...now, list: answer.value }
    );
  };
  const readSouls = async (): Promise<void> => {
    if (actions === undefined) {
      return;
    }
    const seen = actions.soulsSeen() ?? undefined;
    setReading((now) => ({ ...now, souls: seen }));
    const answer = await settled(actions.souls);
    setReading((now) => ({
      ...now,
      souls: "error" in answer ? (seen ?? "failed") : answer.value,
    }));
  };
  const readFunctions = async (app: CallableApp): Promise<void> => {
    if (actions === undefined) {
      return;
    }
    const answer = await settled(async () => await actions.functions(app.id));
    const given = "error" in answer ? "failed" : answer.value;
    setReading((now) => ({
      ...now,
      functions: { ...now.functions, [app.id]: given },
    }));
  };
  /** Reads every App's functions not read yet, which a search goes through too. */
  const searchApps = (): void => {
    for (const app of reading.list?.apps ?? []) {
      const known = reading.functions[app.id];
      if (known === undefined || known === "failed") {
        void readFunctions(app);
      }
    }
  };
  return { reading, read, readSouls, readFunctions, searchApps };
};

/** The list itself, there only while it is open: its rows are worked out for nobody else. */
const Chooser = ({
  members,
  lackOf,
  catalog,
  sheet,
  reads: { reading, read, readSouls, readFunctions, searchApps },
  onPick,
  onAsk,
  onDone,
}: {
  members: readonly CallableMember[];
  lackOf: LackOf;
  catalog: StepCatalog;
  sheet: boolean;
  reads: ReturnType<typeof useReading>;
  onPick: OnPick;
  onAsk: (() => void) | undefined;
  /** Its choice is made: it closes. */
  onDone: () => void;
}) => {
  const { t } = useLingui();
  const [query, setQuery] = useState("");
  const [shown, setShown] = useState<Shown>();
  // The one group the list shows while nothing is searched or opened.
  const [only, setOnly] = useState<StepGroup>();
  const scroller = useRef<HTMLDivElement>(null);
  // Why the last choice added nothing.
  const [failure, setFailure] = useState<string>();
  const searching = query.trim() !== "";
  const { list } = reading;
  const onSearching = useEffectEvent(searchApps);
  useEffect(() => {
    let left = false;
    const look = async (): Promise<void> => {
      await Promise.resolve();
      // Once the apps are known too, where someone types before they are.
      if (!left && searching && list !== undefined) {
        onSearching();
      }
    };
    void look();
    return () => {
      left = true;
    };
  }, [searching, list]);
  const show = (next?: Shown) => {
    setShown(next);
    setQuery("");
    setFailure(undefined);
    if (next?.kind === "app") {
      void readFunctions(next.app);
    } else if (next?.kind === "souls") {
      void readSouls();
    }
  };
  const all = useRows({
    members,
    lackOf,
    catalog,
    reading,
    onPick,
    onAsk,
    onShow: show,
    onRead: () => {
      void read();
    },
    onReadSouls: () => {
      void readSouls();
    },
    onSearchApps: searchApps,
  });
  const groups = useGroupNames();
  const placeholderOf = usePlaceholder();
  // Back to the list of every App an App was opened from, else to the group
  // it was opened from, where one was chosen.
  const backTo: Shown | undefined =
    shown?.kind === "app" && shown.inApps === true
      ? { kind: "apps" }
      : undefined;
  let backLabel =
    only === undefined
      ? t({ message: "All steps", context: "back to the whole list" })
      : groups[only];
  if (backTo !== undefined) {
    backLabel = t`Your Apps`;
  }
  const browsing = shown === undefined && !searching;
  let rows = only === undefined ? all.opening : all.only(only);
  if (shown !== undefined) {
    // Within an app, a search is of that app.
    rows = searching ? found(all.of(shown), query) : all.of(shown);
  } else if (searching) {
    rows = [...found(all.searched(), query), ...all.searching];
  }
  const pick = async (value: string): Promise<void> => {
    const row = rows.find((each) => each.value === value);
    if (row?.go !== undefined) {
      row.go();
      return;
    }
    const added = await settled(async () => await row?.add?.());
    if ("error" in added) {
      setFailure(failureText(added.error));
      return;
    }
    onDone();
  };
  // Found, the best stands first, whatever group it is in.
  const items = searching ? rows.map(itemOf) : grouped(rows);
  return (
    <Command
      // Ranked here (`found`): by whole words, an app's description too.
      filter={false}
      inputValue={query}
      items={items}
      onAction={pick}
      onInputValueChange={(text) => {
        // A search of everything begins: within an app, it is of that app.
        if (browsing && text.trim() !== "") {
          void readSouls();
        }
        setQuery(text);
        setFailure(undefined);
      }}
      style={sheet ? styles.sheetBody : styles.chooser}
    >
      <StepSearch placeholder={placeholderOf(shown)} sheet={sheet} />
      {shown === undefined ? null : (
        <Button
          onClick={(event) => {
            // It may go with what it went back from: the search keeps the keys.
            event.currentTarget
              .closest("[data-slot='command']")
              ?.querySelector("input")
              ?.focus();
            show(backTo);
          }}
          size="xs"
          style={styles.back}
          variant="ghost"
        >
          <Icon icon={ChevronLeftIcon} />
          {backLabel}
        </Button>
      )}
      {browsing ? (
        <GroupFilter
          only={only}
          onOnly={(group) => {
            setOnly(group);
            setFailure(undefined);
            scroller.current?.scrollTo({ top: 0 });
          }}
        />
      ) : null}
      <CommandEmpty>{t`No step matches.`}</CommandEmpty>
      <div
        ref={scroller}
        {...stylex.props(
          styles.scroller,
          sheet && styles.scrollerSheet,
          scrollbarHidden
        )}
      >
        <CommandList style={styles.list} />
        <span
          aria-hidden="true"
          {...stylex.props(styles.foot, sheet && styles.footSheet)}
        />
      </div>
      {failure === undefined ? null : (
        <div {...stylex.props(styles.failure)}>
          <ErrorText>{failure}</ErrorText>
        </div>
      )}
    </Command>
  );
};

/**
 * A picker of what to add, opened by `children` (given whether it is
 * open, so a `+` that shows on hover stays while it is): `onPick` makes
 * the chosen step.
 */
export const ActionPicker = ({
  members,
  lackOf,
  catalog,
  onPick,
  onAsk,
  children,
  side = "bottom",
  locked = false,
}: {
  members: readonly CallableMember[];
  lackOf: LackOf;
  /** The apps' names and logos, as the canvas shows them. */
  catalog: StepCatalog;
  /** The draft is being changed elsewhere: it closes, and stays closed. */
  locked?: boolean;
  onPick: (choice: ActionChoice) => void;
  /** Starts a question to Grasp for a step here, in its chat; none where its chat isn't there. */
  onAsk?: (() => void) | undefined;
  children: (open: boolean) => ReactElement;
  side?: Side;
}) => {
  const reads = useReading();
  const [wanted, setWanted] = useState(false);
  // Whether it opened as a sheet: it stays one until it is closed.
  const [sheet, setSheet] = useState(false);
  // How often it was opened: each time, the list starts afresh.
  const [turn, setTurn] = useState(0);
  const open = wanted && !locked;
  /**
   * Closes the sheet before what was chosen is done: the page under it takes
   * no focus while it is open, and closing gives focus back to the `+`, which
   * would take it from the new step's panel, or the chat.
   */
  const leaveSheet = () => {
    if (sheet) {
      flushSync(() => {
        setWanted(false);
      });
    }
  };
  const change = (next: boolean) => {
    setWanted(next);
    if (next) {
      setSheet(matchMedia(belowPhone).matches);
      setTurn(turn + 1);
      void reads.read();
    }
  };
  return (
    <Surface
      onOpenChange={change}
      open={open}
      sheet={sheet}
      side={side}
      trigger={children(open)}
    >
      <Chooser
        catalog={catalog}
        key={turn}
        lackOf={lackOf}
        members={members}
        onAsk={
          onAsk === undefined
            ? undefined
            : () => {
                leaveSheet();
                onAsk();
              }
        }
        onDone={() => {
          setWanted(false);
        }}
        onPick={(choice) => {
          leaveSheet();
          onPick(choice);
        }}
        reads={reads}
        sheet={sheet}
      />
    </Surface>
  );
};
