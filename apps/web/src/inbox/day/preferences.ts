import type { I18n, MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { sessionStore } from "./session.ts";

// How the person tunes Home: what Grasp looks for first (Show me), what it
// leaves out (Don't show me), and which apps it reads. Kept for the session
// as the rest of the sample is (session.ts), and read by the day
// (day-view.tsx), its popup (preferences-panel.tsx) and the sidebar's count
// (day-lives.ts), so all three agree at once.
//
// A topic is the person's own words. One Grasp starts with (a preset) or
// one made from a card's "Not useful" (a source and a kind) matches by what
// it stands for; words the person typed match by the apps and the kinds of
// thing they name.

/** Where a card on the day comes from: the sample's apps and the other tools, by their card's id. */
export type SourceKey =
  | "gmail"
  | "calendar"
  | "slack"
  | "attio"
  | "sharepoint"
  | "notion"
  | "linear"
  | "docs"
  | "hubspot"
  | "asana"
  | "zoom"
  | "figma"
  | "teams"
  | "other";

/** Every source, in the order the popup lists them: the day's own apps first. */
export const sourceKeys: readonly SourceKey[] = [
  "gmail",
  "calendar",
  "slack",
  "attio",
  "sharepoint",
  "notion",
  "linear",
  "docs",
  "hubspot",
  "asana",
  "zoom",
  "figma",
  "teams",
  "other",
];

/** What a card is about, as a topic names it. */
export type Mark =
  | "reply"
  | "meeting"
  | "approval"
  | "update"
  | "deal"
  | "mention"
  | "issue"
  | "task"
  | "client"
  | "vip"
  | "alert"
  | "fyi"
  | "resolved";

/** What a card on the day is, for the person's preferences. */
export interface Facet {
  source: SourceKey;
  /** What it is about; its first is its kind, which "Leave out similar" names. */
  marks: readonly Mark[];
}

/** The day's cards (day-lives.ts's `dayIds`), each by what it is. */
export const dayFacets: Readonly<Record<string, Facet>> = {
  drafts: { source: "gmail", marks: ["reply", "client"] },
  meeting: { source: "calendar", marks: ["meeting", "client", "vip"] },
  sharepoint: { source: "sharepoint", marks: ["approval", "client"] },
  message: { source: "slack", marks: ["update"] },
  deal: { source: "attio", marks: ["deal", "client"] },
  notion: { source: "notion", marks: ["mention"] },
  linear: { source: "linear", marks: ["issue", "alert"] },
  zoom: { source: "zoom", marks: ["meeting"] },
  asana: { source: "asana", marks: ["task"] },
};

/** Which list a topic is in: what Grasp looks for first, or what it leaves out. */
export type RuleList = "show" | "hide";

/** A topic Grasp starts with, by what it stands for. */
export type PresetId = "replies" | "client-meetings" | "fyi";

/** One of the person's topics, in their words. */
export interface Rule {
  id: string;
  text: string;
  /** The preset it was. */
  presetId?: PresetId;
  /** Made from a card's "Not useful": that card's app… */
  sourceKey?: SourceKey;
  /** …and its kind. */
  kind?: Mark;
}

/** What the popup changes, and Save applies at once. */
export interface Tuned {
  show: Rule[];
  hide: Rule[];
  /** The sources the person turned off; every other one is read. */
  off: SourceKey[];
}

/** The person's preferences for Home. */
export interface HomePreferences extends Tuned {
  /** What the preferences leave out shows for now too ("Show hidden"). */
  revealed: boolean;
}

interface Preset {
  id: PresetId;
  list: RuleList;
  words: MessageDescriptor;
  matches: (facet: Facet) => boolean;
}

/** The topics Home starts with, and Reset brings back. */
const presets: readonly Preset[] = [
  {
    id: "replies",
    list: "show",
    words: msg`Unanswered DMs and threads that need my reply`,
    matches: (facet) => facet.marks.includes("reply"),
  },
  {
    id: "client-meetings",
    list: "show",
    words: msg`Prep for upcoming client meetings`,
    matches: (facet) =>
      facet.marks.includes("meeting") && facet.marks.includes("client"),
  },
  {
    id: "fyi",
    list: "hide",
    words: msg`FYIs, newsletters, and threads I already answered`,
    matches: (facet) =>
      facet.marks.includes("fyi") || facet.marks.includes("resolved"),
  },
];

/** Home's preferences as they start, and as Reset leaves them. */
export const startingPreferences = (i18n: I18n): HomePreferences => {
  const on = (list: RuleList): Rule[] =>
    presets
      .filter((preset) => preset.list === list)
      .map((preset) => ({
        id: `preset-${preset.id}`,
        text: i18n._(preset.words),
        presetId: preset.id,
      }));
  return { show: on("show"), hide: on("hide"), off: [], revealed: false };
};

/** How a person may call each source in a topic's words: the start of one of its words. */
const sourceNames: Readonly<Record<SourceKey, readonly string[]>> = {
  gmail: ["gmail", "email", "mail"],
  calendar: ["calendar", "agenda", "kalender", "calendario", "calendrier"],
  slack: ["slack"],
  attio: ["attio", "crm"],
  sharepoint: ["sharepoint"],
  notion: ["notion"],
  linear: ["linear"],
  docs: ["docs"],
  hubspot: ["hubspot"],
  asana: ["asana"],
  zoom: ["zoom"],
  figma: ["figma"],
  teams: ["teams"],
  other: ["personio"],
};

/** How a topic the person wrote names each kind of thing: the start of one of its words. */
const markWords: Readonly<Record<Mark, readonly string[]>> = {
  reply: ["repl", "dm", "antwoord", "respuest", "répon", "antworten"],
  meeting: ["meeting", "call", "vergader", "besprech", "reuni", "réunion"],
  approval: ["approv", "goedkeur", "genehm", "aprob", "approb"],
  update: ["update", "status"],
  deal: ["deal", "onboarding"],
  mention: ["mention", "vermeld", "erwähn", "menci"],
  issue: ["issue", "bug", "ticket"],
  task: ["task", "taak", "aufgabe", "tarea", "tâche"],
  client: ["client", "klant", "kunde", "cliente"],
  vip: ["vip", "escalat"],
  alert: ["alert", "automat", "melding", "warnung", "alerta"],
  fyi: ["fyi", "newsletter", "nieuwsbrief"],
  resolved: ["resolved", "opgelost", "gelöst", "resuelt", "résolu"],
};

/** Every mark, in the order topics name them. */
const allMarks: readonly Mark[] = [
  "reply",
  "meeting",
  "approval",
  "update",
  "deal",
  "mention",
  "issue",
  "task",
  "client",
  "vip",
  "alert",
  "fyi",
  "resolved",
];

/** Marks that narrow a kind ("client meetings"), rather than name one. */
const qualifiers: ReadonlySet<Mark> = new Set(["client", "vip"]);

/**
 * Whether words the person wrote name `facet`: any app they name, any
 * kind of thing they name, and every qualifier ("client", "VIP"), each
 * part only when the words name one. Words that name none match nothing.
 */
const wordsMatch = (text: string, facet: Facet): boolean => {
  const words = text.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u);
  const named = (list: readonly string[]) =>
    list.some((start) => words.some((word) => word.startsWith(start)));
  const sources = sourceKeys.filter((key) => named(sourceNames[key]));
  const marks = allMarks.filter((mark) => named(markWords[mark]));
  if (sources.length === 0 && marks.length === 0) {
    return false;
  }
  const kinds = marks.filter((mark) => !qualifiers.has(mark));
  const narrowing = marks.filter((mark) => qualifiers.has(mark));
  const bySource = sources.length === 0 || sources.includes(facet.source);
  const byKind =
    kinds.length === 0 || kinds.some((mark) => facet.marks.includes(mark));
  const narrowed = narrowing.every((mark) => facet.marks.includes(mark));
  return bySource && byKind && narrowed;
};

/** Whether `rule` names `facet`. */
export const ruleMatches = (rule: Rule, facet: Facet): boolean => {
  if (rule.presetId !== undefined) {
    const preset = presets.find(({ id }) => id === rule.presetId);
    return preset?.matches(facet) ?? false;
  }
  if (rule.sourceKey !== undefined) {
    return (
      rule.sourceKey === facet.source &&
      (rule.kind === undefined || facet.marks.includes(rule.kind))
    );
  }
  return wordsMatch(rule.text, facet);
};

/** Whether the preferences leave out a card, before "Show hidden". */
const leftOut = (
  preferences: HomePreferences,
  facet: Facet | undefined
): boolean =>
  facet !== undefined &&
  (preferences.off.includes(facet.source) ||
    preferences.hide.some((rule) => ruleMatches(rule, facet)));

/**
 * The day's things as the preferences have them: what Home shows, in its
 * order (what Show me names first, each part in the day's order), and what
 * they leave out. With "Show hidden" Home shows all, and `hidden` still
 * says what they would leave out.
 */
export const arrange = <T extends { id: string }>(
  things: readonly T[],
  preferences: HomePreferences
): { shown: T[]; hidden: T[] } => {
  const hidden = things.filter(({ id }) => leftOut(preferences, dayFacets[id]));
  const kept = preferences.revealed
    ? [...things]
    : things.filter((thing) => !hidden.includes(thing));
  const first = kept.filter(({ id }) => {
    const facet = dayFacets[id];
    return (
      facet !== undefined &&
      preferences.show.some((rule) => ruleMatches(rule, facet))
    );
  });
  const rest = kept.filter((thing) => !first.includes(thing));
  return { shown: [...first, ...rest], hidden };
};

/** The person's preferences for Home, for the session. */
export const preferencesStore = sessionStore<HomePreferences>();

/**
 * The popup: whether it is open, and its draft, which Save applies and
 * anything else drops (it stays as it was while the popup leaves); and the
 * topic just made from a card, which Home can undo.
 */
export interface Tuning {
  open: boolean;
  draft?: Tuned | undefined;
  added?: string | undefined;
}

/** The popup's state, for the session: Home's button and a card's "Open preferences" share it. */
export const tuningStore = sessionStore<Tuning>();

let made = 0;

/** A new topic's id, for the session. */
const nextId = (): string => {
  made += 1;
  return `rule-${String(made)}`;
};

/** A topic in the person's words, or nothing for blank words. */
export const topic = (text: string): Rule | undefined => {
  const words = text.trim();
  return words === "" ? undefined : { id: nextId(), text: words };
};

/** The person's preferences for Home, and every way to change them. */
export const usePreferences = () => {
  const { i18n } = useLingui();
  const [preferences, change] = preferencesStore.useValue(
    "home",
    startingPreferences(i18n)
  );
  const [tuning, tune] = tuningStore.useValue("home", { open: false });
  const { draft } = tuning;
  return {
    preferences,
    tuning,
    /** Opens the popup on a draft of what Home follows now, or closes it, dropping the draft. */
    setOpen: (open: boolean) => {
      tune((was) =>
        open
          ? {
              ...was,
              open,
              draft: {
                show: preferences.show,
                hide: preferences.hide,
                off: preferences.off,
              },
            }
          : { ...was, open }
      );
    },
    /** Changes the open popup's draft. */
    redraft: (update: (was: Tuned) => Tuned) => {
      tune((was) =>
        was.draft === undefined ? was : { ...was, draft: update(was.draft) }
      );
    },
    /** Home follows the draft at once, and the popup closes. */
    save: () => {
      if (draft !== undefined) {
        change((was) => ({ ...was, ...draft }));
      }
      tune((was) => ({ ...was, open: false, added: undefined }));
    },
    reveal: (revealed: boolean) => {
      change((was) => ({ ...was, revealed }));
    },
    /** Back to how Home started. */
    reset: () => {
      change(() => startingPreferences(i18n));
      tune((was) => ({ ...was, added: undefined }));
    },
    /** Takes back the topic just made from a card. */
    undo: () => {
      const { added } = tuning;
      change((was) => ({
        ...was,
        hide: was.hide.filter(({ id }) => id !== added),
      }));
      tune((was) => ({ ...was, added: undefined }));
    },
    /** "Leave out similar" from a card: a topic for its app and kind, in the person's words, at once. */
    leaveOutLike: (thingId: string, title: string, app: string) => {
      const facet = dayFacets[thingId];
      if (facet === undefined) {
        return;
      }
      const id = nextId();
      const [kind] = facet.marks;
      const rule: Rule = {
        id,
        text: i18n._(msg`Cards like “${title}” from ${app}`),
        sourceKey: facet.source,
        ...(kind === undefined ? {} : { kind }),
      };
      change((was) => ({ ...was, hide: [...was.hide, rule] }));
      tune((was) => ({ ...was, added: id }));
    },
  };
};
