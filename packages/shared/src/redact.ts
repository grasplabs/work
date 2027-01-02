import { decodeHTMLAttribute } from "entities/decode";

declare global {
  // JSON.parse source text access (TC39, shipped in V8 and so in workerd):
  // not in TypeScript's lib yet, nor the reviver's third argument.
  interface JSON {
    rawJSON: (text: string) => unknown;
  }
}

// Credentials in text an outside system or code wrote, redacted before it
// reaches a chat, a model or a log.

/**
 * An assignment's value as {@link credentials} redacts it: the name and
 * separator kept, the value replaced, and its quotes kept where it had
 * them.
 */
const redactedAssignment = (...args: unknown[]): string => {
  const groups: unknown = args.at(-1);
  const part = (name: string): string => {
    const value: unknown =
      typeof groups === "object" && groups !== null
        ? Reflect.get(groups, name)
        : undefined;
    return typeof value === "string" ? value : "";
  };
  const quote = part("quote") || part("escapedQuote");
  const close = part("close") || part("escapedClose");
  return `${part("name")}${part("between")}${quote}[redacted]${close}`;
};

/**
 * Known credential formats, each recognisable by its shape alone: the
 * entries of {@link credentials} that don't depend on a name before them.
 */
const credentialFormats: readonly RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gu,
  /\b(?:bearer|basic)\s+[\w\-.~+/]{16,}=*/giu,
  /\b(?:sk|pk|rk)_(?:live|test)_[0-9A-Za-z]{10,}/gu,
  /\b(?:sk|pk|rk)-[\w-]{16,}/gu,
  /\b(?:ghp|gho|ghs|ghu|ghr)_[0-9A-Za-z]{20,}/gu,
  /\bgithub_pat_[0-9A-Za-z_]{20,}/gu,
  /\bxox[abpr]-[0-9A-Za-z-]{10,}/gu,
  /\bAIza[0-9A-Za-z_-]{35}/gu,
  // Not a word boundary: between "-" and "e" one holds at every step of a
  // flood like "eyJ-eyJ-…", which made the match quadratic.
  /(?<![\w-])eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}/gu,
  /\bAKIA[0-9A-Z]{16}\b/gu,
];

/**
 * The names whose value {@link credentials} redacts whole, alone or ending
 * a longer name (`access_token`, `set-cookie`): one source for the
 * named-value rule over text and for a JSON member's name
 * ({@link credentialName}).
 */
const credentialNames = String.raw`api[_-]?key|apikey|token|secret|passwd|password|authorization|session(?:[_-]?id)?|sessid|cookie`;

/**
 * A JSON member's name that names a credential: one the named-value rule
 * would take, ending at the name's end, as it would before the `:`.
 */
const credentialName = new RegExp(
  String.raw`\b\w*?(?:${credentialNames})$`,
  "iu"
);

/**
 * Credentials as text that could only leak through output, each with what
 * it becomes. Covered: bearer and basic authorization values; Stripe keys
 * (`sk_`, `pk_`, `rk_` live and test); `sk-`, `pk-` and `rk-` style
 * provider keys; GitHub tokens (`ghp_`, `gho_`, `ghs_`, `ghu_`, `ghr_`,
 * `github_pat_`); Slack tokens (`xoxa-`, `xoxb-`, `xoxp-`, `xoxr-`);
 * Google API keys (`AIza`); JSON Web Tokens; PEM private keys, an
 * unfinished block to the end of the text; AWS access key IDs; and the
 * whole value of an `api_key`, `apikey`, `token`, `secret`, `password`,
 * `passwd`, `authorization`, `session` (`sessionId`, `JSESSIONID`) or
 * `cookie`, or of a name ending in one (`access_token`, `client_secret`), written as `name=value` or
 * `name: value`: quoted, to its closing quote (or the end of the line),
 * spaces included; unquoted, to the next whitespace or quote (a `&`, `,`
 * or `;` taken with it: what follows in a query string, a cookie or a list
 * is lost, the value never kept in part), with a
 * `Bearer` or `Basic` scheme of any length taken with it. JSON quoted
 * once more, as a string inside JSON (`{\"password\":\"…\"}`), is
 * caught the same way, to the escaped closing quote (a text that is JSON
 * is read by its values instead, below). And in every link,
 * its parameters that sign or grant it (`redactLinks`, below). Anything else
 * shaped like a secret is not caught: this is a net for what an outside
 * system's data may carry, not a guarantee (a run holds no secret of its
 * own). Applied to what streams to the chat, to what the model reads, to
 * what the Brain keeps of a connection's reads and to a tool's error
 * connect logs, over the whole text, so a credential
 * split across lines is caught.
 */
const credentials: readonly (readonly [
  RegExp,
  string | ((...args: unknown[]) => string),
])[] = [
  ...credentialFormats.map((pattern) => [pattern, "[redacted]"] as const),
  // Each character of a quoted value is taken by one alternative only
  // (an escape, or anything but the quote, a backslash or a newline), and
  // an escaped quote's value ends at the next escaped quote: it stays
  // linear. A name's prefix (`access_`) is word characters only, so a
  // match starts once per word, not at every "-" of a flood.
  [
    new RegExp(
      String.raw`\b(?<name>\w*?(?:${credentialNames}))(?<between>\\?["']?\s*[:=]\s*)(?:(?<escapedQuote>\\["'])(?:(?!\k<escapedQuote>)[^\n])*(?<escapedClose>\k<escapedQuote>)?|(?<quote>["'])(?:\\.|(?!\k<quote>)[^\\\n])*(?<close>\k<quote>)?|(?:(?:bearer|basic)\s+)?[^\s"']+)`,
      "giu"
    ),
    redactedAssignment,
  ],
];

// Signed and granting links. A link's query parameter that signs or grants
// it is redacted by its name: any name ending in `signature` (S3's
// `X-Amz-Signature`, Google Cloud Storage's `X-Goog-Signature` and V2
// `Signature`, CloudFront's), an Azure SAS's `sig`, SharePoint's
// `tempauth`, a meeting link's `pwd`, and an OAuth redirect's `code`. Each
// link is parsed, never matched by pattern: its HTML character references
// are decoded as a browser reads an `href` (`entities`, so `&amp;`,
// `&#38;`, `&#x26;`, `&#038;` and `&AMP;` all separate parameters), it is
// parsed by `URL`, and its query read by `URL`'s own `searchParams`; a
// parameter whose value is itself a URL (a redirect's target) is read the
// same way, once. Where a link ends is GitHub Flavored Markdown's rule as
// written (`linkEndOf`). Only the values of those parameters change: a
// link with none comes back byte for byte as it was, one with some comes
// back as the URL standard serializes it (percent-encoded, so no character
// a reference stood for breaks out of what held the link), and a word
// outside a link (`R&D`, `code=42`) is never one. JSON escapes are not
// decoded: what is redacted (a tool's output as JSON text, a chat's text)
// holds `&` as itself.
// Its user name and password (`https://u:p@h`) are redacted too.
// Not caught: a credential in a URL's path; an opaque download URL that
// grants by its whole self; a grant in a fragment other than what the
// named-value rule above catches (`#access_token=…` is; `#sig=…` and
// `#code=…` are not); a link `URL` can't parse; a link with no scheme
// (`www.…`, `//host/…`); and an AWS secret key written as
// `aws_secret_access_key = …` or bare (only its key ID, `AKIA…`, has a
// shape of its own). What is left is bounded: such text
// reaches only the person who read it (the Brain keeps a connection's
// reads for their reader alone), and connectors select the fields they
// return.

/**
 * A link: a scheme, `://`, and what may follow in a URL, up to a space or
 * a character no URL holds. `[` and `]` hold only an IP-literal host
 * (RFC 3986 §3.2.2: `https://[2001:db8::1]:8443/`, after any user name and
 * password), and end a link anywhere else: a Markdown link's text,
 * `[https://…](target)`, ends at its `]`. Neither `URL` nor GFM decides
 * this end: `URL` parses a path holding `](target)`, and GFM's autolink
 * ends only at a space or `<`, leaving `]` to the link text around it. A
 * scheme is short (`https`, `ms-excel`): held to 32 characters, so a flood
 * of word characters and dashes (`sk-sk-…`), tried from every word in it,
 * never scans to its end each time, which would be quadratic; a user name
 * and password stop at the first `/`, `?` or `#`, as an authority does.
 */
const linkPattern =
  /\b[a-z][a-z\d+.-]{0,31}:\/\/(?:[^\s"'<>\\^`{|}[\]/?#]*@)?(?:\[[\da-z.:%~-]{2,64}\])?[^\s"'<>\\^`{|}[\]]*/giu;

/** The query parameters that sign or grant a link, by name. */
const grantingName = /^(?:[\w-]*signature|sig|code|tempauth|pwd)$/iu;
type Grants = (name: string, value: string) => boolean;
const byName: Grants = (name) => grantingName.test(name);

/** Characters that end no link when they end what was found (GFM §6.9). */
const trailingPunctuation = new Set(["?", "!", ".", ",", ":", "*", "_", "~"]);

/** A letter or a digit: an entity reference's name (GFM §6.9). */
const entityNameChar = /^[a-z\d]$/iu;

/**
 * Where `found` (a link as `linkPattern` found it) ends, by GitHub
 * Flavored Markdown's extended autolink path validation (GFM spec §6.9),
 * from its end, until none applies: a trailing `?`, `!`, `.`, `,`, `:`,
 * `*`, `_` or `~` is not part of the link; a trailing `)` is not when the
 * link holds more `)` than `(`; and a trailing `;` is not, nor, when it
 * ends an entity reference (`&amp;`), is that whole reference. So the `)`
 * of `[t](https://…)` and the `.` ending a sentence stay outside the
 * link, while an `&amp;` inside its query is part of it. Quotes and `<`
 * `>` already end a link (`linkPattern`). Linear: the parentheses are
 * counted once, and each step moves the end back.
 */
const linkEndOf = (found: string): number => {
  let open = 0;
  let close = 0;
  for (const char of found) {
    if (char === "(") {
      open += 1;
    } else if (char === ")") {
      close += 1;
    }
  }
  let end = found.length;
  while (end > 0) {
    const last = found[end - 1] ?? "";
    if (trailingPunctuation.has(last)) {
      end -= 1;
    } else if (last === ")" && close > open) {
      end -= 1;
      close -= 1;
    } else if (last === ";") {
      let name = end - 1;
      while (name > 0 && entityNameChar.test(found[name - 1] ?? "")) {
        name -= 1;
      }
      end =
        name > 0 && name < end - 1 && found[name - 1] === "&"
          ? name - 1
          : end - 1;
    } else {
      break;
    }
  }
  return end;
};

/** A character no link holds as written: what ends one (`linkPattern`). */
const outsideLink = /[\s"'<>\\^`{|}]/gu;

/**
 * `url` (its granting values replaced) as the URL standard writes it: its
 * query by the `application/x-www-form-urlencoded`
 * serializer (every character but letters, digits and `*-._`
 * percent-encoded, so `[redacted]` reads `%5Bredacted%5D`), the whole by
 * `URL`'s `href` (its host lower-cased, an IDN as punycode, a path
 * normalised: fine for a link whose secret was just removed). What the
 * path's and the fragment's rules leave raw that no link holds (a `\` or
 * a `'`) is percent-encoded too. So a character a reference stood for
 * (`&quot;`, `&lt;`, `&#32;`, `&#92;`) never comes back raw: nothing
 * outside the link (an HTML attribute, a JSON string, a Markdown link) is
 * broken out of.
 */
const serialized = (url: URL): string =>
  // `encodeURIComponent` leaves `'` as it is, one of its unreserved marks.
  url.href.replaceAll(outsideLink, (char) =>
    char === "'" ? "%27" : encodeURIComponent(char)
  );

/**
 * Sets `url`'s granting parameters to `[redacted]`, and, with `nested`, a
 * parameter whose value is itself a URL read the same way once: the
 * query as `URL`'s `searchParams` reads it (each name and value decoded,
 * every pair in order, a name given twice twice), written back by its
 * serializer only when something changed. Whether anything did.
 */
const redactParams = (url: URL, nested: boolean, grants: Grants): boolean => {
  let changed = false;
  // A user name and password in the link itself (`https://u:p@h`).
  if (url.username !== "" || url.password !== "") {
    url.username = url.username === "" ? "" : "[redacted]";
    url.password = url.password === "" ? "" : "[redacted]";
    changed = true;
  }
  const pairs = [...url.searchParams].map(([name, value]): [string, string] => {
    if (grants(name, value)) {
      changed = true;
      return [name, "[redacted]"];
    }
    if (nested && URL.canParse(value)) {
      const inner = new URL(value);
      if (redactParams(inner, false, grants)) {
        changed = true;
        return [name, inner.href];
      }
    }
    return [name, value];
  });
  if (changed) {
    url.search = new URLSearchParams(pairs).toString();
  }
  return changed;
};

/**
 * `text` with the granting parameters of every link in it redacted: each
 * link's character references decoded as a browser reads an `href`, the
 * result parsed and only those values replaced, and written back as the
 * URL standard serializes it (`serialized`). A link with nothing to redact
 * is left exactly as it was written.
 */
const redactLinks = (text: string, grants = byName): string =>
  text.replaceAll(linkPattern, (found) => {
    // What ends no link stays outside it, byte for byte (`linkEndOf`).
    const end = linkEndOf(found);
    const link = decodeHTMLAttribute(found.slice(0, end));
    if (!URL.canParse(link)) {
      return found;
    }
    const url = new URL(link);
    return redactParams(url, true, grants)
      ? serialized(url) + found.slice(end)
      : found;
  });

/** `text` with every credential in it redacted by the rules above. */
const redactText = (text: string): string => {
  let redacted = redactLinks(text);
  for (const [pattern, replacement] of credentials) {
    redacted =
      typeof replacement === "string"
        ? redacted.replace(pattern, replacement)
        : redacted.replace(pattern, replacement);
  }
  return redacted;
};

// JSON text (GRA-1880). The rules above read text as written, and in JSON
// a line break is the two characters `\n`: `password: x\nCookie: sid=…`
// took `x\nCookie:` for the password and left the session ID. So a text
// that is JSON is redacted by its values, read by the platform's own
// parser (`JSON.parse`), never by rules of ours:
//
// - every string, a member's name as well as a value, decoded and redacted
//   by `redact` itself, so JSON held in a string as text is read the same
//   way in turn, within the depth it shares with the text that holds it
//   and as many texts in texts as are read (below);
// - a member whose name names a credential (`credentialName`, the
//   named-value rule's own names) has its whole value redacted, whatever
//   it is (a string, a number, a list, an object, `null`);
// - written back by `JSON.stringify`, its numbers as they were written
//   (JSON.parse source text access and `JSON.rawJSON`, so no long ID is
//   rounded), compact; a text with nothing to redact comes back byte for
//   byte.
//
// JSON is the whole text, by JSON's grammar (RFC 8259), after a byte order
// mark and whitespace: text around it, a second document after it, or a
// document cut off, is not, and gets the rules above over the text as
// written. So does JSON that holds a member's name twice: `JSON.parse`
// keeps only the last, so writing it back would drop the others unread.
// And so does JSON in which nothing is redacted by its values, so what is
// redacted is never less than the rules over text remove. A text that
// opens arrays and objects more than `jsonMaxDepth` deep is redacted whole,
// never passed on, counted before anything reads it by its values: past
// the stack the platform has left, reviving or writing it back throws, and
// how deep that is depends on what ran before. JSON held in a string is
// read on top of the text that holds it, so the two share that depth, and
// only `jsonTextsInTexts` texts, one in another, are read below the first:
// one further is redacted whole.
// Counted the same way, a text that only looks like JSON (it opens with
// `[`, `{` or `"`) and opens that deep is redacted whole too, rather than
// by the rules over text.
//
// Not caught: a credential split across values (`["password:",
// "hunter2"]`) or named by a sibling's value (`{"type":"bearer",
// "value":"…"}`, GRA-1881); and the rest of a value after whitespace an
// escape stands for (`password: ab\thunter2` keeps `hunter2`, as the
// same text written with a tab does; GRA-2040).

/** What a redacted JSON value, or a text too deep to read, becomes. */
const redactedValue = "[redacted]";

/**
 * How many arrays and objects deep a JSON text is read by its values: one
 * nested deeper is redacted whole. Fixed, so the outcome never depends on
 * how much stack a caller has left: reviving it, writing it back and the
 * walks readers make after (chat/assistant/run-result.ts `returnedValue`) are
 * recursive, and gave out between 2,000 and 3,000 levels on workerd, sooner or
 * later with what ran before them in the same runtime (December 2026).
 */
export const jsonMaxDepth = 512;

/**
 * How many texts, each held as a string in the one before, are read by
 * their values below the text `redact` is given: a string one further that
 * opens as JSON may (`[`, `{` or `"`) is redacted whole. Each such text is
 * a parse of its own on top of the one holding it, and each text written
 * back writes the one in it again with every `\\` and `"` escaped,
 * doubling them: without a limit, a few kilobytes of texts in texts
 * (`\u005c` grows by five characters a level, and writes back as `\\`)
 * wrote back megabytes, and ran out of memory where no catch reaches.
 * With it, what comes back is at most 2⁴ times what redacting one text can
 * make of it, and the stack holds at most five parses. So no check of
 * how long the text written back is: one at twice what was read would
 * redact honest JSON whole (`{"token":1}` comes back about twice as long),
 * and one past 2⁴ times that could never fire.
 */
export const jsonTextsInTexts = 4;

/**
 * Where a JSON text may hold a string: one opening with `{`, `[` or `"`,
 * after a byte order mark and JSON's whitespace.
 */
const mayHoldJsonString = /^\uFEFF?[\t\n\r ]*[[{"]/u;

/**
 * How many members the objects of `json` (a text `JSON.parse` accepted)
 * hold as written: outside its strings, a `:` only ever separates a
 * member's name from its value (RFC 8259 §4), and inside one a `"` ends it
 * unless a `\\` escapes it (§7). One pass, never a pattern: a pattern over
 * a string of megabytes of escapes overflows the stack.
 */
const membersWritten = (json: string): number => {
  let members = 0;
  let inString = false;
  let escaped = false;
  for (const char of json) {
    if (escaped) {
      escaped = false;
    } else if (inString) {
      escaped = char === "\\";
      inString = char !== '"';
    } else if (char === '"') {
      inString = true;
    } else if (char === ":") {
      members += 1;
    }
  }
  return members;
};

/**
 * How many arrays and objects `json` opens inside one another at most,
 * read as {@link membersWritten} reads it: outside its strings every `[`
 * and `{` opens one and every `]` and `}` closes one (RFC 8259 §2), and
 * inside one a `"` ends it unless a `\\` escapes it (§7). One pass that
 * doesn't recurse, before anything that does: a text that isn't JSON at
 * all is counted the same way.
 */
const depthOf = (json: string): number => {
  let open = 0;
  let deepest = 0;
  let inString = false;
  let escaped = false;
  for (const char of json) {
    if (escaped) {
      escaped = false;
    } else if (inString) {
      escaped = char === "\\";
      inString = char !== '"';
    } else if (char === '"') {
      inString = true;
    } else if (char === "[" || char === "{") {
      open += 1;
      deepest = Math.max(deepest, open);
    } else if (char === "]" || char === "}") {
      open -= 1;
    }
  }
  return deepest;
};

/**
 * `value` (an object JSON.parse revived) with each member's name passed
 * through `redactName`; `value` itself when none changes.
 */
const withNamesRedacted = (
  value: object,
  redactName: (name: string) => string
): object => {
  const members: [string, unknown][] = Object.entries(value);
  const renamed = members.map(([name, member]): [string, unknown] => [
    redactName(name),
    member,
  ]);
  if (renamed.every(([name], index) => name === members[index]?.[0])) {
    return value;
  }
  return Object.fromEntries(renamed);
};

/**
 * `text` redacted by its values when it is JSON (above), or undefined when
 * the rules over text are to redact it. `depth` is how many arrays and
 * objects deep it may open, shared with the texts in its strings; `texts`
 * how many texts, one in another, its strings may still hold.
 */
const redactedJson = (
  text: string,
  depth: number,
  texts: number
): string | undefined => {
  if (!mayHoldJsonString.test(text)) {
    return undefined;
  }
  // One text in a text more than `jsonTextsInTexts` allow: redacted whole,
  // never read.
  if (texts < 0) {
    return redactedValue;
  }
  // `JSON.parse` refuses a byte order mark: read past it, and keep it.
  const mark = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const json = text.slice(mark.length);
  const deepest = depthOf(json);
  // Too deep to read by its values on any stack: redacted whole, never
  // passed on, whatever stack is left.
  if (deepest > depth) {
    return redactedValue;
  }
  // A text in one of its strings is read while this one is, on top of its
  // stack: with the depth this one leaves (its deepest, wherever the
  // string sits), so all of them together never open more than
  // `jsonMaxDepth`. One that would is redacted whole, as above, rather
  // than read by the rules over text: one rule at every level, and
  // nothing of it passed on.
  const left = depth - deepest;
  /** A string in it, JSON held as text in it read the same way in turn. */
  const redactString = (each: string): string =>
    redactedJson(each, left, texts - 1) ?? redactText(each);
  let changed = false;
  // The members revived: fewer than written when a name came twice.
  let membersRead = 0;
  const revived = (
    name: string,
    value: unknown,
    { source }: { source?: string } = {}
  ): unknown => {
    const isObject =
      typeof value === "object" &&
      value !== null &&
      // A list's names are its indexes: nothing to redact, nor to read.
      !Array.isArray(value);
    if (isObject) {
      membersRead += Object.keys(value).length;
    }
    let kept = value;
    if (credentialName.test(name)) {
      kept = redactedValue;
    } else if (typeof value === "string") {
      kept = redactString(value);
    } else if (typeof value === "number" && source !== undefined) {
      // Written back as it came; never a change.
      return JSON.rawJSON(source);
    } else if (isObject) {
      kept = withNamesRedacted(value, redactString);
    }
    changed ||= kept !== value;
    return kept;
  };
  try {
    const value: unknown = JSON.parse(json, revived);
    if (!changed || membersRead !== membersWritten(json)) {
      return undefined;
    }
    return `${mark}${JSON.stringify(value)}`;
  } catch (error) {
    // What JSON's grammar refused: text.
    if (error instanceof SyntaxError) {
      return undefined;
    }
    // Anything else, such as a stack that runs out all the same: redacted
    // whole, never passed on.
    return redactedValue;
  }
};

/**
 * `text` with every credential in it redacted: by its values when it is
 * JSON, else by the rules over text ({@link credentials}, `redactLinks`).
 */
export const redact = (text: string): string =>
  redactedJson(text, jsonMaxDepth, jsonTextsInTexts) ?? redactText(text);

/**
 * Whether `text` holds a credential in one of the known formats
 * ({@link credentialFormats}), whatever names it: a scan for secrets
 * written into source, never a guarantee that there are none.
 */
export const holdsKnownCredential = (text: string): boolean =>
  credentialFormats.some((pattern) => text.search(pattern) !== -1);

/** The names of nothing but a credential, in the languages Grasp speaks. */
const secretNames = String.raw`password|passwd|passphrase|passwort|kennwort|wachtwoord|contrase[nñ]a|mot de passe|api[ _-]?key|(?:access|auth)[ _-]?token|client[ _-]?secret`;
/** What makes one their own, as somebody says it: "my Outlook password for the portal is". */
const ownNames = String.raw`(?<!\p{L})(?:my|our|mijn|onze|meine?|unsere?|mi|nuestra|mon|notre)\s(?:[^\s.,;:!?]+\s){0,2}?`;
const forWhat = String.raw`\s(?:for|voor|für|para|pour)(?:\s[^\s.,;:!?]+){1,2}?`;
/** A name of a credential, what ties a value to it, and what follows that on its line. */
const namedByHand = new RegExp(
  String.raw`(?<own>${ownNames})?(?:(?<secret>${secretNames})|${credentialNames}|(?<!\p{L})clave)\\?["']?(?:${forWhat})?(?<tie>\s*[:=]|\s(?:is|ist|lautet|es|est)(?:\s*[:=]|(?=\s)))\s*(?=(?<given>\S[^\n]{0,200}))`,
  "giu"
);
/** A value between quotes: one word, or for a name of nothing else any. */
const quotedWord = /^\\?["'“„«‘][^\s"'”“»’]+["'”“»’]/u;
const quotedWords = /^\\?["'“„«‘].+["'”“»’]/u;

/** Whether `word` reads as a code or a password rather than as a word of a sentence. */
const looksSecret = (word: string): boolean =>
  /\d{6}/u.test(word) ||
  (word.length >= 6 && /\d/u.test(word) && /\p{L}/u.test(word)) ||
  /(?:\p{Ll}\p{Lu}.*){2}/u.test(word);

/** The most words a password is given in, with what it is for: "sunflower for guests". */
const givenWordsMax = 3;

/** Whether a name tied to what it says by `tie`, in what somebody wrote, gives a credential. */
const givesCredential = ({
  own,
  secret,
  tie = "",
  given = "",
}: Partial<Record<string, string>>): boolean => {
  const [value = ""] = given.split(/\s/u, 1);
  if (tie.endsWith("=") || looksSecret(value) || quotedWord.test(given)) {
    return true;
  }
  if (secret === undefined) {
    return tie.endsWith(":") && /^(?:bearer|basic)\s/iu.test(given);
  }
  const [clause = ""] = given.split(/[.,;!?](?:\s|$)/u, 1);
  const words = clause.trim().split(/\s+/u).length;
  return (
    quotedWords.test(given) ||
    (tie.endsWith(":")
      ? words <= givenWordsMax
      : words === 1 &&
        !/["'”“»’]$/u.test(clause) &&
        (own !== undefined || /lautet$/iu.test(tie)))
  );
};

/**
 * Whether `text`, which a person wrote themselves, holds a credential. Where
 * `redact` takes whatever follows "token:", as an outside system's data may
 * hold anything there, a person goes on in plain words: "Session: daily",
 * "Forgot password: send them the link". So a value counts that stands
 * between quotes, after an equals sign or reads as one. Of a name of nothing
 * but a credential, in each language, a few words after a colon do as well,
 * and the one word their own "is": "my password is sunflower", not "where a
 * password is lost". What is given in more words than that, or as "the
 * password is sunflower", reads as any other sentence and isn't found.
 */
export const holdsOwnCredential = (text: string): boolean => {
  const said = text.normalize("NFC");
  return (
    holdsKnownCredential(said) ||
    redactLinks(
      said,
      (name, value) =>
        byName(name, value) && (!/^code$/iu.test(name) || looksSecret(value))
    ) !== said ||
    [...said.matchAll(namedByHand)].some(({ groups = {} }) =>
      givesCredential(groups)
    )
  );
};
