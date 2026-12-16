// An app's tools made legible: grouped by what they act on (Contacts, Deals, Pipelines…), read from
// their names where the host gives no group; counted, read against change.
import type { AppTool, AppToolChoice } from "./model";

/** The verbs a tool's name may start with, before what it acts on ("Batch read", "List", "Append"). */
const VERBS = new Set([
  "add",
  "append",
  "apply",
  "approve",
  "archive",
  "assign",
  "associate",
  "attach",
  "batch",
  "cancel",
  "check",
  "clone",
  "close",
  "complete",
  "convert",
  "copy",
  "count",
  "create",
  "delete",
  "describe",
  "detach",
  "disable",
  "download",
  "duplicate",
  "edit",
  "enable",
  "enroll",
  "execute",
  "export",
  "fetch",
  "find",
  "follow",
  "generate",
  "get",
  "import",
  "insert",
  "invite",
  "join",
  "kick",
  "leave",
  "link",
  "list",
  "lookup",
  "mark",
  "merge",
  "modify",
  "move",
  "open",
  "patch",
  "pause",
  "pin",
  "post",
  "prepend",
  "publish",
  "put",
  "query",
  "react",
  "read",
  "reject",
  "remove",
  "rename",
  "reply",
  "reopen",
  "resolve",
  "restore",
  "resume",
  "retrieve",
  "revoke",
  "run",
  "save",
  "schedule",
  "search",
  "send",
  "sends",
  "set",
  "share",
  "star",
  "start",
  "stop",
  "submit",
  "subscribe",
  "sync",
  "transfer",
  "trigger",
  "unarchive",
  "unassign",
  "unenroll",
  "unfollow",
  "unlink",
  "unpin",
  "unstar",
  "unsubscribe",
  "update",
  "upload",
  "upsert",
  "validate",
  "verify",
  "view",
  "watch",
]);

/**
 * Verbs that are nouns as well: a verb as a name's first word ("Post message", "Reply to thread"),
 * the thing acted on after another verb ("Create link", "Get post comments").
 */
const NOUNS_TOO = new Set([
  "link",
  "reply",
  "post",
  "share",
  "view",
  "query",
  "export",
  "import",
  "run",
  "check",
  "copy",
]);

/** Words in -ing that name a thing that can be counted ("Meetings"); others are mass nouns ("Billing"). */
const COUNTED_ING = new Set([
  "meeting",
  "recording",
  "booking",
  "listing",
  "setting",
  "posting",
  "warning",
  "mapping",
  "rating",
  "heading",
  "finding",
  "building",
  "drawing",
  "opening",
]);

/** Words that are not what a tool acts on: articles, prepositions, qualifiers. They are skipped. */
const SKIPPED = new Set([
  "a",
  "an",
  "the",
  "all",
  "any",
  "each",
  "every",
  "new",
  "many",
  "multiple",
  "one",
  "single",
  "and",
  "or",
  "of",
  "for",
  "to",
  "from",
  "in",
  "into",
  "on",
  "onto",
  "by",
  "with",
  "without",
  "at",
  "as",
  "via",
  "per",
  "about",
  "my",
  "your",
  "its",
  "their",
  "own",
  "current",
  "default",
  "custom",
  "legacy",
  "bulk",
  "recent",
  "latest",
  "specific",
  "given",
  "existing",
  "authenticated",
  "user's",
  "details",
  "info",
  "using",
  "v1",
  "v2",
  "v3",
  "free",
  "quick",
  "open",
  "active",
  "available",
  "various",
  "other",
  "pending",
  "upcoming",
  "incoming",
  "outgoing",
  "missing",
  "remaining",
  "trending",
  "related",
  "me",
  "you",
  "us",
  "them",
  "it",
  "him",
  "her",
  "myself",
]);

/** Two words that name one thing, kept together: "Pull requests", not "Pulls". */
const COMPOUNDS = new Map([
  ["pull request", "Pull requests"],
  ["merge request", "Merge requests"],
  ["direct message", "Direct messages"],
  ["access token", "Access tokens"],
]);

/** Short words written as letters (CRM, API): kept as they are, never made plural. */
const ACRONYMS = new Set([
  "ai",
  "api",
  "crm",
  "csv",
  "dm",
  "dns",
  "faq",
  "id",
  "ip",
  "kb",
  "pdf",
  "seo",
  "sms",
  "soql",
  "sql",
  "ssl",
  "url",
  "utm",
]);

/** Nouns whose plural is not made with an s. */
const IRREGULAR = new Map([
  ["child", "children"],
  ["person", "people"],
]);

/** Words with no plural of their own, or whose singular already reads as a group ("Data", "Media"). */
const UNCOUNTED = new Set([
  "children",
  "people",
  "data",
  "metadata",
  "media",
  "analytics",
  "information",
  "content",
  "mail",
  "feedback",
  "inventory",
  "software",
]);

/**
 * A word as a group's name: an acronym as it is, a name of its own (OneNote, or Excel written with a
 * capital inside a sentence) as it is, else capitalised and, where it is a noun's singular, made plural.
 */
const groupName = (word: string, cased: boolean, first: boolean) => {
  const lower = word.toLowerCase();
  if (
    ACRONYMS.has(lower) ||
    (cased &&
      word.length > 1 &&
      word === word.toUpperCase() &&
      /\p{Lu}/u.test(word))
  ) {
    return word.toUpperCase();
  }
  if (
    cased &&
    (/\p{Ll}\p{Lu}/u.test(word) || (!first && /^\p{Lu}/u.test(word)))
  ) {
    return word;
  }
  let many = IRREGULAR.get(lower) ?? `${lower}s`;
  // Already plural, or ending in s (Settings, Access), or with no plural: as it is.
  if (
    (lower.endsWith("s") && !IRREGULAR.has(lower)) ||
    UNCOUNTED.has(lower) ||
    (lower.endsWith("ing") && !COUNTED_ING.has(lower))
  ) {
    many = lower;
  } else if (/[^aeiou]y$/u.test(lower)) {
    many = `${lower.slice(0, -1)}ies`;
  } else if (/(?:x|ch|sh)$/u.test(lower)) {
    many = `${lower}es`;
  }
  return many.charAt(0).toUpperCase() + many.slice(1);
};

/** A known verb in -ed or -ing ("scheduled", "archived", "pinned", "running"): it only qualifies. */
const verbForm = (lower: string) => {
  const stem = /^(?<stem>.+?)(?:ed|ing)$/u.exec(lower)?.groups?.stem;
  if (stem === undefined) {
    return false;
  }
  const undoubled = /(?<last>[^aeiou])\k<last>$/u.test(stem)
    ? stem.slice(0, -1)
    : stem;
  return [stem, `${stem}e`, undoubled, lower.replace(/d$/u, "")].some((form) =>
    VERBS.has(form)
  );
};

/** Whether a word can name what a tool acts on: letters, not a verb or a verb's form (scheduled), not a skipped word. */
const nounLike = (word: string) => {
  const lower = word.toLowerCase();
  return (
    /^\p{L}[\p{L}']*$/u.test(word) &&
    lower.length > 1 &&
    (!VERBS.has(lower) || NOUNS_TOO.has(lower)) &&
    !SKIPPED.has(lower) &&
    !verbForm(lower)
  );
};

/** A verb, or as a name's first word in the third person ("Schedules", "Fetches", "Replies"). */
const verbAt = (word: string, at: number) => {
  const lower = word.toLowerCase();
  return (
    VERBS.has(lower) ||
    (at === 0 &&
      [
        lower.replace(/s$/u, ""),
        lower.replace(/es$/u, ""),
        lower.replace(/ies$/u, "y"),
      ].some((stem) => stem !== lower && VERBS.has(stem)))
  );
};

/** The app's own name in a tool's id ("HUBSPOT_LIST_CONTACTS" → "hubspot"), skipped where its name repeats it. */
const appOf = (tool: AppTool) => {
  const [prefix] = tool.id.split("_");
  return prefix === undefined || prefix === tool.id ? "" : prefix.toLowerCase();
};

/**
 * The product of Microsoft 365 or Google Workspace a suite tool's id belongs to, by the API path
 * it mirrors, never the path's top ("users", "me", "drives", "sites"), which names no product a
 * person knows: each its key and its English name, the same in every language but Calendar,
 * People and Sheets (words.ts `toolGroups`). The first rule that matches wins.
 */
const SUITE_SERVICES: readonly (readonly [RegExp, string, string])[] = [
  // Microsoft 365, through Graph: Excel's workbooks sit in OneDrive's and SharePoint's files.
  [/\.workbook\./u, "excel", "Excel"],
  [
    /^(?:me|users)\.(?:messages|mailfolders|sendmail|inferenceclassification)\b/u,
    "outlook mail",
    "Outlook Mail",
  ],
  [
    /^(?:me|users)\.(?:events|calendars?|calendarview|calendargroups|findmeetingtimes)\b/u,
    "calendar",
    "Calendar",
  ],
  [/^(?:(?:me|users)\.)?todo\./u, "todo", "To Do"],
  [/^(?:(?:me|users)\.)?onenote\./u, "onenote", "OneNote"],
  [/^(?:(?:me|users)\.)?planner\./u, "planner", "Planner"],
  [
    /^(?:(?:me|users)\.(?:chats|onlinemeetings|joinedteams)|teams|chats|channels)\b/u,
    "teams",
    "Teams",
  ],
  [/^(?:sites|lists)\./u, "sharepoint", "SharePoint"],
  [/^(?:(?:me|users)\.drive|drives)\b/u, "onedrive", "OneDrive"],
  // Contacts, people and the directory's profiles: whatever else of a person.
  [/^(?:me|users|people|contacts)\./u, "people", "People"],
  // Google Workspace.
  [/^gmail\./u, "gmail", "Gmail"],
  [/^calendar\./u, "calendar", "Calendar"],
  [/^(?:upload\.)?drive\./u, "drive", "Drive"],
  [/^(?:spreadsheets|sheets)\./u, "sheets", "Sheets"],
];

/** The suite product a tool's id names, its key and English name; none for any other tool. */
const suiteServiceOf = (tool: AppTool) => {
  const id = tool.id.toLowerCase();
  const found = SUITE_SERVICES.find(([pattern]) => pattern.test(id));
  return found === undefined ? undefined : { key: found[1], name: found[2] };
};

/**
 * The part of an app a tool's id names before its first dot, the top of the API path it mirrors
 * ("issues.list" → "issues"), so its name is never made plural. It reads as the tool's name writes
 * it, where the name starts with it, else as the id writes it, capitalised.
 */
const partOf = (tool: AppTool) =>
  /^(?<area>[^.\s]+)\./u.exec(tool.id)?.groups?.area;

const areaOf = (tool: AppTool) => {
  const suite = suiteServiceOf(tool);
  if (suite !== undefined) {
    return suite.name;
  }
  const area = partOf(tool);
  if (area === undefined) {
    return null;
  }
  const words = tool.name.split(/\s+/u);
  let joined = "";
  for (const [index, word] of words.entries()) {
    joined += word.toLowerCase();
    if (joined === area.toLowerCase()) {
      return words.slice(0, index + 1).join(" ");
    }
    if (!area.toLowerCase().startsWith(joined)) {
      break;
    }
  }
  return area.charAt(0).toUpperCase() + area.slice(1);
};

/**
 * What a tool acts on, from its name: after its verbs, the app's own name and the words that only
 * qualify, the first noun ("Batch read companies" → "Companies", "HubSpot create CRM object" → "CRM").
 * Where no word can name it, null: the tool goes to Other, rather than to an invented word.
 */
const readGroup = (tool: AppTool) => {
  const area = areaOf(tool);
  if (area !== null) {
    return area;
  }
  const app = appOf(tool);
  const words = tool.name
    .split(/[\s_/-]+/u)
    .filter((word) => word !== "" && word.toLowerCase() !== app);
  // Past the verbs and the words that only qualify at its start: then the first word that can name it.
  // A verb that is a noun as well names the thing once a verb has come before it ("Create link").
  const start = words.findIndex(
    (word, index) =>
      (!verbAt(word, index) ||
        (index > 0 && NOUNS_TOO.has(word.toLowerCase()))) &&
      !SKIPPED.has(word.toLowerCase())
  );
  const rest = start === -1 ? [] : words.slice(start);
  const at = rest.findIndex(
    (word) => nounLike(word) || ACRONYMS.has(word.toLowerCase())
  );
  const object = rest[at];
  if (object === undefined) {
    return null;
  }
  // A name written all in capitals (a raw slug) says nothing by its case.
  const cased = /\p{Ll}/u.test(tool.name);
  const next = rest[at + 1];
  const pair =
    next === undefined
      ? ""
      : `${object} ${next.replace(/s$/u, "")}`.toLowerCase();
  if (COMPOUNDS.has(pair)) {
    return COMPOUNDS.get(pair) ?? null;
  }
  // A singular noun before a plural one only says which kind ("team channels"): the plural names it.
  if (
    next !== undefined &&
    nounLike(next) &&
    next.toLowerCase().endsWith("s") &&
    !object.toLowerCase().endsWith("s") &&
    !ACRONYMS.has(object.toLowerCase())
  ) {
    return groupName(next, cased, false);
  }
  return groupName(object, cased, words.indexOf(object) === 0);
};

/**
 * A group's key, the same in every language, for the host to name the group by: a suite tool's
 * product ("outlook mail", "onedrive", "todo"), else the part before the id's dot, else what the
 * tool's name says it acts on, in lower case ("contacts", "pull requests"); null where nothing
 * names it (Other).
 */
export const groupKeyOf = (tool: AppTool) =>
  suiteServiceOf(tool)?.key ??
  partOf(tool)?.toLowerCase() ??
  readGroup(tool)?.toLowerCase() ??
  null;

/** The host's name for a group, in the page's language, by its key; undefined where it has none. */
export type ToolGroupNamer = (key: string) => string | undefined;

/**
 * A tool's group, as the page shows it: the tool's own `group`, else the host's name for its key,
 * else the name read from its id or name. Words read from an English name are only the fallback.
 */
export const groupOf = (tool: AppTool, named?: ToolGroupNamer) => {
  if (tool.group !== undefined && tool.group !== "") {
    return tool.group;
  }
  const key = groupKeyOf(tool);
  const hosted = key === null ? undefined : named?.(key);
  return hosted !== undefined && hosted !== "" ? hosted : readGroup(tool);
};

/** One group of tools, with its counts. */
export interface ToolGroup {
  /** What they act on ("Contacts"), or null for the rest. */
  name: string | null;
  tools: AppTool[];
  reads: number;
  writes: number;
  /** How many Grasp may use. */
  allowed: number;
  /** Those that can be chosen: all but the unavailable (`AppTool.unavailable`). */
  open: AppTool[];
}

/** A group's tools counted. */
const counted = (name: string | null, tools: AppTool[]): ToolGroup => ({
  name,
  tools,
  reads: tools.filter((tool) => tool.kind === "read").length,
  writes: tools.filter((tool) => tool.kind === "write").length,
  allowed: tools.filter((tool) => tool.choice !== "never").length,
  open: tools.filter((tool) => tool.unavailable === undefined),
});

/**
 * The tools by what they act on, in the order the host gives them (what people use first), those Grasp
 * may use ahead of the rest; groups of one tool go together at the end
 * (null), so a long list does not end in a run of one-tool groups.
 */
export const groupTools = (
  tools: readonly AppTool[],
  named?: ToolGroupNamer
): ToolGroup[] => {
  const byName = new Map<string, AppTool[]>();
  const loose: AppTool[] = [];
  for (const tool of tools) {
    const name = groupOf(tool, named);
    if (name === null) {
      loose.push(tool);
    } else {
      byName.set(name, [...(byName.get(name) ?? []), tool]);
    }
  }
  const groups: ToolGroup[] = [];
  // A Map keeps the order each group was first met in: the host's.
  for (const [name, members] of byName) {
    if (members.length > 1) {
      groups.push(counted(name, members));
    } else {
      loose.push(...members);
    }
  }
  // The host's order (what people use first), those Grasp may use ahead of it.
  const ordered = groups.toSorted(
    (a, b) => Number(b.allowed > 0) - Number(a.allowed > 0)
  );
  return loose.length > 0 ? [...ordered, counted(null, loose)] : ordered;
};

/** Whether a tool asks in chat before each use where it may be used: one that changes something, or costs money. */
export const asksFirst = (tool: AppTool): boolean =>
  tool.kind !== "read" || tool.paid === true;

/**
 * The choices a tool may take: the host's, else any for a tool that runs on its own; one that asks
 * first (`asksFirst`) may never run without asking.
 */
export const choicesFor = (tool: AppTool): readonly AppToolChoice[] =>
  tool.choices ??
  (asksFirst(tool) ? ["never", "write"] : ["never", "read", "write"]);

/** What a group's tools may do, as one of its presets: off, reads only, or reads and what asks first. */
export type ToolPreset = "off" | "read" | "all";

/**
 * What a tool may do under a preset: off, reads only (those that run on their own), or reads and
 * what asks first; Never where the preset's choice isn't one the tool may take (`choicesFor`).
 */
export const choiceUnder = (
  preset: ToolPreset,
  tool: AppTool
): AppToolChoice => {
  if (preset === "off") {
    return "never";
  }
  let wanted: AppToolChoice = "never";
  if (!asksFirst(tool)) {
    wanted = "read";
  } else if (preset === "all") {
    wanted = "write";
  }
  return choicesFor(tool).includes(wanted) ? wanted : "never";
};

/**
 * Whether a tool's choice is one it can't take now (`choicesFor`): kept from before it changed, such
 * as a Read of a tool that costs money now. It is off until someone chooses again.
 */
export const isStale = (tool: AppTool) =>
  tool.unavailable === undefined && !choicesFor(tool).includes(tool.choice);

/** Whether a tool may be used in chats as it stands: allowed, by a choice it can take now. */
export const isAllowed = (tool: AppTool) =>
  tool.unavailable === undefined && tool.choice !== "never" && !isStale(tool);

/** Whether any tool that runs on its own may be used as it stands. */
export const allowsReads = (tools: readonly AppTool[]) =>
  tools.some((tool) => !asksFirst(tool) && isAllowed(tool));

/** A description's verbs in the third person ("Lists"), as a name says them ("List"). */
const IMPERATIVE = new Map([
  ["lists", "List"],
  ["reads", "Read"],
  ["searches", "Search"],
  ["adds", "Add"],
  ["changes", "Change"],
  ["creates", "Create"],
  ["updates", "Update"],
  ["deletes", "Delete"],
  ["sends", "Send"],
  ["gets", "Get"],
  ["fetches", "Fetch"],
  ["downloads", "Download"],
  ["uploads", "Upload"],
  ["moves", "Move"],
  ["copies", "Copy"],
  ["removes", "Remove"],
  ["finds", "Find"],
  ["returns", "Return"],
  ["writes", "Write"],
  ["appends", "Append"],
  ["posts", "Post"],
]);

/** Where a description's first clause ends: its first stop, colon, bracket or comma. */
const CLAUSE_END = /[.:(,]/gu;

/** The fewest words a clause keeps, so "Lists a user's drives, …" never shrinks to "Lists a". */
const CLAUSE_WORDS = 3;

/**
 * A description's first clause as an action, verb first: up to its first stop, colon, bracket or
 * comma that leaves at least three words, the verb as a name says it ("Lists rows." → "List rows").
 */
const actionOf = (description: string) => {
  const text = description.trim();
  let clause = text;
  for (const end of text.matchAll(CLAUSE_END)) {
    const before = text.slice(0, end.index).trim();
    if (before.split(/\s+/u).length >= CLAUSE_WORDS) {
      clause = before;
      break;
    }
  }
  clause = clause.replace(/[\s.:;,!?(–—-]+$/u, "");
  const [verb = "", ...rest] = clause.split(" ");
  const said = IMPERATIVE.get(verb.toLowerCase());
  const phrase = said === undefined ? clause : [said, ...rest].join(" ");
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
};

/** The fewest words of a name read from an API path ("Drives items workbook tables …") to replace. */
const PATH_NAME_WORDS = 4;

/**
 * A tool's name as the page shows it: its own name, or, for one whose name only spells out the API
 * path it mirrors ("drives.items.workbook.tables.rows.itemAt.range.update" named "Drives items
 * workbook tables rows item at range update"), the first clause of its description as an action
 * ("Update the range of a table row").
 */
export const toolLabel = (tool: AppTool) => {
  const area = partOf(tool);
  const description = tool.description?.trim() ?? "";
  if (area === undefined || description === "") {
    return tool.name;
  }
  const words = tool.name.trim().split(/\s+/u);
  const spelled = words.join("").toLowerCase();
  if (
    words.length < PATH_NAME_WORDS ||
    !spelled.startsWith(area.toLowerCase())
  ) {
    return tool.name;
  }
  const action = actionOf(description);
  return action === "" ? tool.name : action;
};

/** Whether a tool's label, name, id or description holds the words searched for. */
export const matches = (tool: AppTool, query: string) => {
  const needle = query.trim().toLocaleLowerCase();
  return (
    needle === "" ||
    [toolLabel(tool), tool.name, tool.id, tool.description ?? ""].some((text) =>
      text.toLocaleLowerCase().includes(needle)
    )
  );
};

/** Words after which a label only says how, when or which: the label ends before them. */
const HOW_WORDS =
  /\s+(?:that|which|where|whose|while|when|since|between|with|such as|as their|newest|oldest|earliest|a page at a time)\b.*$/iu;

/** "in one of the person's own Microsoft To Do lists": which of their lists, said at the end. */
const ONE_OF = /\s+(?:in|of|to|from|on)\s+one of\b.*$/iu;

/** Whose mailbox, calendar or drive, at the end: a connection only ever reaches its own. */
const WHOSE_PLACE =
  /\s+(?:in|of|from|to|on)\s+(?:the|a|an|their)\s+(?:[\p{L}-]+ account's\s+|person's\s+|user's\s+|mailbox's\s+)?(?:own\s+)?(?:primary\s+)?(?:mailbox|calendar|shared drive|drive|my drive|google drive|onedrive)$/iu;

/** Whose, anywhere: "the person's own", "a mailbox's". */
const WHOSE =
  /\b(?:the|a|an|their)\s+(?:[\p{L}-]+ account's|person's|user's|mailbox's)\s+(?:own\s+)?/giu;

/** Words a short label may end before, where it runs long. */
const PREPOSITIONS = new Set([
  "in",
  "of",
  "at",
  "on",
  "from",
  "to",
  "for",
  "into",
  "by",
]);

/** The most words a short label keeps. */
const SHORT_WORDS = 6;

/** A verb as an action says it: "Puts" and "Put" as Add, a third person as its stem ("Marks"). */
const imperative = (word: string) => {
  const lower = word.toLowerCase();
  if (lower === "put" || lower === "puts") {
    return "Add";
  }
  if (VERBS.has(lower)) {
    return word;
  }
  const stem = [
    lower.replace(/ies$/u, "y"),
    lower.replace(/es$/u, ""),
    lower.replace(/s$/u, ""),
  ].find((form) => form !== lower && VERBS.has(form));
  return stem ?? word;
};

/**
 * A tool's label in two to six plain words, to scan a list by: `toolLabel` without what only says
 * how, when, whose or which ("List the events of a calendar that fall between timeMin…" → "List
 * events", "Puts an event in a person's own calendar" → "Add an event"). Its full description and
 * id stay for whoever asks for them. Where nothing of two words is left, `toolLabel` itself.
 */
export const shortToolLabel = (tool: AppTool) => {
  let label = toolLabel(tool);
  // A short name that only spells its id ("Drive files list"): what it does, from its description.
  const spelled = tool.name.replaceAll(/\s+/gu, "").toLowerCase();
  const description = tool.description?.trim() ?? "";
  if (
    label === tool.name &&
    description !== "" &&
    partOf(tool) !== undefined &&
    spelled === tool.id.replaceAll(".", "").toLowerCase()
  ) {
    label = actionOf(description) || tool.name;
  }
  let text = label.replaceAll(/\s*\([^)]*\)/gu, "").trim();
  text = text.replace(HOW_WORDS, "").replace(ONE_OF, "");
  // "… and removes others": a second action, left to the description.
  const split = text.split(/\s+/u);
  const and = split.findIndex(
    (word, index) =>
      index > 0 &&
      word.toLowerCase() === "and" &&
      split[index + 1] !== undefined &&
      imperative(split[index + 1] ?? "") !== split[index + 1]
  );
  if (and > 0) {
    text = split.slice(0, and).join(" ");
  }
  text = text.replace(WHOSE_PLACE, "").replaceAll(WHOSE, "");
  const [verb = "", ...rest] = text.split(/\s+/u);
  // The thing acted on, without "the"; "one" as an article.
  if (rest[0]?.toLowerCase() === "the") {
    rest.shift();
  } else if (rest[0]?.toLowerCase() === "one" && rest[1] !== undefined) {
    rest[0] = /^[aeiou]/iu.test(rest[1]) ? "an" : "a";
  }
  let words = [imperative(verb), ...rest].filter((word) => word !== "");
  if (words.length > SHORT_WORDS) {
    const cut = words.findLastIndex(
      (word, index) =>
        index >= 2 &&
        index <= SHORT_WORDS &&
        PREPOSITIONS.has(word.toLowerCase())
    );
    words = words.slice(0, cut === -1 ? SHORT_WORDS : cut);
  }
  const short = words.join(" ").replace(/[\s.:;,!?–—-]+$/u, "");
  if (short.split(" ").length < 2) {
    return label;
  }
  return short.charAt(0).toUpperCase() + short.slice(1);
};
