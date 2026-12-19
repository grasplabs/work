import { sampleLabel, sampleOwner } from "./sample-mailbox.ts";
import type { SampleMail, SamplePerson } from "./sample-mailbox.ts";

// A search of the made-up mailbox (sample-mailbox.ts), as Gmail's `q` and
// Microsoft's `search` are written: words, "a phrase", `from:kim`,
// `is:unread`, `-word`, `NOT word`, `a OR b`, `{a b}` for either, and
// parentheses, which an operator takes too: `from:(kim OR noor)`. OR binds
// tighter than the space between words, as Gmail's does. Words match whole,
// in any case. What isn't an operator here is words, as it is to Gmail, so
// a search this doesn't know finds nothing rather than everything.

type Matches = (mail: SampleMail) => boolean;

const wordsOf = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");

/** Whether `text` holds the words of `searched`, one after the other. */
const holds = (text: string, searched: string): boolean => {
  const words = wordsOf(searched);
  return (
    words.length > 0 &&
    ` ${wordsOf(text).join(" ")} `.includes(` ${words.join(" ")} `)
  );
};

const peopleText = (people: readonly SamplePerson[]): string =>
  people.map(({ name, address }) => `${name} ${address}`).join(" , ");

const everywhere = (mail: SampleMail): string =>
  [
    peopleText([mail.from, ...mail.to, ...mail.cc]),
    mail.subject,
    mail.text,
    ...mail.files.map(({ name }) => name),
  ].join(" . ");

const isOwner = (people: readonly SamplePerson[]): boolean =>
  people.includes(sampleOwner);

/** The people `pick` names of a message, searched by name, address or `me`. */
const byPeople =
  (pick: (mail: SampleMail) => readonly SamplePerson[]) =>
  (value: string): Matches =>
  (mail) =>
    value.toLowerCase() === "me"
      ? isOwner(pick(mail))
      : holds(peopleText(pick(mail)), value);

const hourMs = 60 * 60 * 1000;

const unitHours: Readonly<Record<string, number>> = {
  h: 1,
  d: 24,
  m: 30 * 24,
  y: 365 * 24,
};

/** How long `7d`, `2m` or `1y` is; undefined for anything else. */
const spanMs = (value: string): number | undefined => {
  const { count, unit = "" } =
    /^(?<count>\d{1,4})(?<unit>[hdmy])$/u.exec(value)?.groups ?? {};
  return count === undefined
    ? undefined
    : Number(count) * (unitHours[unit] ?? 0) * hourMs;
};

/** The moment `2026/12/19`, `2026-12-19` or `1766102400` (seconds) names. */
const dayMs = (value: string): number | undefined => {
  const at = /^\d{9,}$/u.test(value)
    ? Number(value) * 1000
    : Date.parse(`${value.replaceAll("/", "-")}T00:00:00Z`);
  return Number.isNaN(at) ? undefined : at;
};

/** Messages on one side of a moment; none for one that can't be read. */
const byTime =
  (
    read: (value: string, now: number) => number | undefined,
    side: "from" | "until"
  ) =>
  (value: string, now: number): Matches => {
    const at = read(value, now);
    return (mail) =>
      at !== undefined && (side === "from" ? mail.at >= at : mail.at < at);
  };

const since = (value: string, now: number): number | undefined => {
  const span = spanMs(value);
  return span === undefined ? undefined : now - span;
};

/** A state, a place or a label a message may be found by. */
const states: Readonly<Record<string, Matches>> = {
  unread: (mail) => mail.unread,
  read: (mail) => !mail.unread,
  starred: (mail) => mail.starred,
  important: (mail) => mail.important,
  inbox: (mail) => mail.folder === "inbox",
  sent: (mail) => mail.folder === "sent",
  archive: (mail) => mail.folder === "archive",
  anywhere: () => true,
  all: () => true,
  promotions: (mail) => mail.category === "promotions",
  updates: (mail) => mail.category === "updates",
  primary: (mail) => mail.folder === "inbox" && mail.category === undefined,
  attachment: (mail) => mail.files.length > 0,
  [sampleLabel.name.toLowerCase()]: (mail) => mail.labelled,
  [sampleLabel.id.toLowerCase()]: (mail) => mail.labelled,
};

const byState = (value: string): Matches => {
  const name = value.toLowerCase();
  return Object.hasOwn(states, name)
    ? (states[name] ?? (() => false))
    : () => false;
};

const operators: Readonly<
  Record<string, (value: string, now: number) => Matches>
> = {
  from: byPeople(({ from }) => [from]),
  to: byPeople(({ to, cc }) => [...to, ...cc]),
  cc: byPeople(({ cc }) => cc),
  subject: (value) => (mail) => holds(mail.subject, value),
  body: (value) => (mail) => holds(mail.text, value),
  filename: (value) => (mail) =>
    mail.files.some(({ name }) => holds(name, value)),
  attachment: (value) => (mail) =>
    mail.files.some(({ name }) => holds(name, value)),
  rfc822msgid: (value) => (mail) => holds(`${mail.id} example com`, value),
  is: byState,
  in: byState,
  has: byState,
  label: byState,
  category: byState,
  hasattachments: (value) => (mail) =>
    String(mail.files.length > 0) === value.toLowerCase(),
  after: byTime(dayMs, "from"),
  newer: byTime(dayMs, "from"),
  before: byTime(dayMs, "until"),
  older: byTime(dayMs, "until"),
  newer_than: byTime(since, "from"),
  older_than: byTime(since, "until"),
};

/** A phrase, a bracket, an operator's name with its colon, or a word. */
const tokenPattern =
  /"(?<phrase>[^"]*)"?|(?<bracket>[(){}])|(?<minus>-)(?=\S)|(?<operator>[a-z\d_]+):(?=\S)|(?<word>[^\s(){}"]+)/giu;

interface Token {
  readonly kind: "phrase" | "bracket" | "minus" | "operator" | "word";
  readonly text: string;
}

const tokensOf = (query: string): Token[] =>
  [...query.matchAll(tokenPattern)].flatMap(({ groups = {} }) =>
    (["phrase", "bracket", "minus", "operator", "word"] as const).flatMap(
      (kind) => {
        const text = groups[kind];
        return text === undefined ? [] : [{ kind, text }];
      }
    )
  );

/** Reads the tokens of a search one after the other, into what it matches. */
class Search {
  readonly #tokens: readonly Token[];
  readonly #now: number;
  #at = 0;

  public constructor(query: string, now: number) {
    this.#tokens = tokensOf(query);
    this.#now = now;
  }

  /** Every term up to `end`, `OR` joining its neighbours. */
  public all(end?: string, operator?: string): Matches {
    const each: Matches[] = [];
    const either = end === "}";
    let joins = false;
    for (
      let token = this.#tokens[this.#at];
      token !== undefined && !(token.kind === "bracket" && token.text === end);
      token = this.#tokens[this.#at]
    ) {
      if (token.kind === "word" && token.text === "OR") {
        this.#at += 1;
        joins = each.length > 0;
      } else if (token.kind === "word" && token.text === "AND") {
        this.#at += 1;
      } else {
        const term = this.#term(operator);
        const before = joins ? each.pop() : undefined;
        each.push(
          before === undefined ? term : (mail) => before(mail) || term(mail)
        );
        joins = false;
      }
    }
    this.#at += 1;
    return either
      ? (mail) => each.some((matches) => matches(mail))
      : (mail) => each.every((matches) => matches(mail));
  }

  /** One term, of `operator` when it stands in its parentheses. */
  #term(operator?: string): Matches {
    const token = this.#tokens[this.#at];
    this.#at += 1;
    if (token === undefined) {
      return () => true;
    }
    if (token.kind === "minus" || token.text === "NOT") {
      const not = this.#term(operator);
      return (mail) => !not(mail);
    }
    if (token.kind === "bracket") {
      return token.text === "(" || token.text === "{"
        ? this.all(token.text === "(" ? ")" : "}", operator)
        : () => true;
    }
    if (token.kind === "operator") {
      const name = token.text.toLowerCase();
      if (Object.hasOwn(operators, name)) {
        return this.#term(name);
      }
    }
    const known = operator === undefined ? undefined : operators[operator];
    const value = token.text;
    return known === undefined
      ? (mail) => holds(everywhere(mail), value)
      : known(value, this.#now);
  }
}

/** What `query` finds in the made-up mailbox at `now`. */
export const searchMatches = (query: string, now: number): Matches =>
  new Search(query, now).all();
