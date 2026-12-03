import { decodeWords } from "postal-mime";

// The mailboxes of an address header (`From`, `To`, `Cc`, `Reply-To`),
// read by RFC 5322's grammar (3.4, `address-list`) with its obsolete forms
// (4.4) and UTF-8 text (RFC 6532). They decide whose mail counts as a
// run's own and who a message reaches, so nothing is guessed: a header the
// grammar doesn't read names no mailbox at all. Here, not in a connector,
// so connect's event watch reads the headers of the mail it watches
// without running any connector's code outside its isolate.
//
// A hand-written reader, not a package's: the mail parsers that run on
// workerd mend a header that isn't an address list into one, and misread
// the grammar's own obsolete forms (`jdoe@test . example`). The display
// name's encoded words (RFC 2047) are postal-mime's to decode, as core's
// inbound mail decodes them. Linear in the header's length: a sender
// writes it, so nothing here backtracks or recurses.
//
// `@grasp-os/runtime/connector/mail-addresses`, an entry of its own apart
// from `./connector.ts`: core imports that one as it starts, and a module
// it re-exports goes into core's startup with postal-mime (about 90 KB)
// whether or not startup uses it. Core reads mail with it only once a
// message arrives (core's workflows/mail-reading.ts).

/** A mailbox an address header names. */
export interface Address {
  /** Its display name, encoded words decoded; `null` when it has none. */
  name: string | null;
  /**
   * Its address, comments and folding gone, the route of an obsolete
   * `<@route:a@b>` dropped. A local part that isn't a dot-atom keeps its
   * quotes (`"a b"@example.com`), so an `@` or `,` in it never reads as
   * the address's own.
   */
  address: string;
}

/** A token of an address header: comments and whitespace between them gone. */
interface Token {
  /** An atom, a quoted string, a domain literal or one special character. */
  kind: "atom" | "quoted" | "literal" | "special";
  /** An atom or special as written, a quoted string's content, a literal with its brackets. */
  text: string;
  /** Whether whitespace or a comment comes before it. */
  spaced: boolean;
}

/** The specials (3.2.3) a token of its own is; the others open a quoted string, comment or literal. */
const specials = new Set([".", "<", ">", "@", ",", ";", ":"]);

/** `atext` (3.2.3) but its letters and digits, which `atomEnd` checks by range. */
const atextSymbols = new Set("!#$%&'*+-/=?^_`{|}~");

const isWsp = (code: number): boolean => code === 0x20 || code === 0x09;

/** `obs-NO-WS-CTL` (4.1): the control characters the obsolete forms allow in text. */
const isObsControl = (code: number): boolean =>
  (code >= 1 && code <= 8) ||
  code === 11 ||
  code === 12 ||
  (code >= 14 && code <= 31) ||
  code === 127;

/** RFC 6532's UTF-8 text, allowed wherever printable ASCII is. */
const isNonAscii = (code: number): boolean => code >= 0x80;

/** Where the run of `atext` (3.2.3) from `start` in `value` ends. */
const atomEnd = (value: string, start: number): number => {
  let at = start;
  while (at < value.length) {
    const code = value.codePointAt(at) ?? 0;
    const atext =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      atextSymbols.has(value[at] ?? "") ||
      isNonAscii(code);
    if (!atext) {
      return at;
    }
    at += 1;
  }
  return at;
};

/** What a comment, quoted string or literal may hold besides its own delimiters and `\`. */
const isText = (code: number): boolean =>
  (code >= 33 && code <= 126) ||
  isWsp(code) ||
  isObsControl(code) ||
  isNonAscii(code);

/** Where the comment opening at `start` ends (past its `)`), nested ones in it; `-1` if it never does. */
const commentEnd = (value: string, start: number): number => {
  let depth = 0;
  for (let at = start; at < value.length; at += 1) {
    const character = value[at];
    if (character === "\\") {
      at += 1;
    } else if (character === "(") {
      depth += 1;
    } else if (character === ")") {
      depth -= 1;
      if (depth === 0) {
        return at + 1;
      }
    } else if (!isText(value.codePointAt(at) ?? 0)) {
      return -1;
    }
  }
  return -1;
};

/**
 * The text up to `close` from `start` (past its opening delimiter) and
 * where it ends, past `close`; `null` if it never closes or holds what it
 * may not. A quoted string's escapes (`\"`) are undone, a domain
 * literal's kept as written, and its whitespace dropped.
 */
const delimited = (
  value: string,
  start: number,
  close: '"' | "]"
): { text: string; end: number } | null => {
  let text = "";
  for (let at = start; at < value.length; at += 1) {
    const character = value[at] ?? "";
    const code = value.codePointAt(at) ?? 0;
    if (character === close) {
      return { text, end: at + 1 };
    }
    if (character === "\\") {
      const escaped = value[at + 1];
      if (escaped === undefined) {
        return null;
      }
      text += close === '"' ? escaped : `\\${escaped}`;
      at += 1;
    } else if (!isText(code) || (close === "]" && character === "[")) {
      return null;
    } else if (!(close === "]" && isWsp(code))) {
      text += character;
    }
  }
  return null;
};

/** The tokens of an unfolded header; `null` when it holds what no token may. */
const tokensOf = (value: string): Token[] | null => {
  const tokens: Token[] = [];
  let spaced = false;
  let at = 0;
  const push = (kind: Token["kind"], text: string, end: number) => {
    tokens.push({ kind, text, spaced });
    spaced = false;
    at = end;
  };
  while (at < value.length) {
    const character = value[at] ?? "";
    const end = atomEnd(value, at);
    if (isWsp(value.codePointAt(at) ?? 0)) {
      spaced = true;
      at += 1;
    } else if (character === "(") {
      const commented = commentEnd(value, at);
      if (commented === -1) {
        return null;
      }
      spaced = true;
      at = commented;
    } else if (character === '"' || character === "[") {
      const read = delimited(value, at + 1, character === '"' ? '"' : "]");
      if (read === null) {
        return null;
      }
      if (character === '"') {
        push("quoted", read.text, read.end);
      } else {
        push("literal", `[${read.text}]`, read.end);
      }
    } else if (specials.has(character)) {
      push("special", character, at + 1);
    } else if (end > at) {
      push("atom", value.slice(at, end), end);
    } else {
      return null;
    }
  }
  return tokens;
};

const isSpecial = (token: Token | undefined, text: string): boolean =>
  token?.kind === "special" && token.text === text;

const isWord = (token: Token | undefined): boolean =>
  token?.kind === "atom" || token?.kind === "quoted";

/** Where the run of words and dots from `at` ends: a display name or a local part. */
const runEnd = (tokens: readonly Token[], start: number): number => {
  let at = start;
  while (isWord(tokens[at]) || isSpecial(tokens[at], ".")) {
    at += 1;
  }
  return at;
};

/**
 * A `phrase` (with `obs-phrase`'s dots) as its text, encoded words
 * decoded; `null` if `run` isn't one. Those in a quoted string too, which
 * RFC 2047 (5) forbids a sender but mailers write and mail readers decode:
 * the name is only shown, never matched.
 */
const phraseOf = (run: readonly Token[]): string | null => {
  if (!isWord(run[0])) {
    return null;
  }
  const text = run
    .map((token, index) =>
      index > 0 && token.spaced ? ` ${token.text}` : token.text
    )
    .join("");
  return decodeWords(text).trim();
};

/** A `dot-atom-text` (3.2.3), which a local part is written as without quotes. */
const isDotAtom = (text: string): boolean =>
  text
    .split(".")
    .every((part) => part !== "" && atomEnd(part, 0) === part.length);

/**
 * A `local-part` (with `obs-local-part`'s words between dots) as an
 * address writes it: plain when its text is a dot-atom, quoted otherwise.
 * `null` if `run` isn't one.
 */
const localPartOf = (run: readonly Token[]): string | null => {
  if (
    run.length % 2 === 0 ||
    !run.every((token, index) =>
      index % 2 === 0 ? isWord(token) : isSpecial(token, ".")
    )
  ) {
    return null;
  }
  const text = run.map((token) => token.text).join("");
  return isDotAtom(text) ? text : `"${text.replaceAll(/["\\]/gu, "\\$&")}"`;
};

/** A read of part of the tokens: what it is, and where the rest starts. */
interface Read<T> {
  value: T;
  next: number;
}

/** A `domain` from `at` (a dot-atom, `obs-domain` or a domain literal); `null` if none starts there. */
const domainAt = (
  tokens: readonly Token[],
  at: number
): Read<string> | null => {
  const first = tokens[at];
  if (first?.kind === "literal") {
    return { value: first.text, next: at + 1 };
  }
  if (first?.kind !== "atom") {
    return null;
  }
  let domain = first.text;
  let next = at + 1;
  while (isSpecial(tokens[next], ".")) {
    const part = tokens[next + 1];
    if (part?.kind !== "atom") {
      return null;
    }
    domain += `.${part.text}`;
    next += 2;
  }
  return { value: domain, next };
};

/** An `addr-spec` from `at` to the end of `run` and its domain after it. */
const addrSpecAt = (
  tokens: readonly Token[],
  at: number,
  end: number
): Read<string> | null => {
  const local = localPartOf(tokens.slice(at, end));
  if (local === null || !isSpecial(tokens[end], "@")) {
    return null;
  }
  const domain = domainAt(tokens, end + 1);
  return domain === null
    ? null
    : { value: `${local}@${domain.value}`, next: domain.next };
};

/** The `obs-route` of an angle address from `at` (`@a,@b:`), skipped: where it ends. */
const routeEnd = (tokens: readonly Token[], start: number): number | null => {
  let at = start;
  while (isSpecial(tokens[at], ",")) {
    at += 1;
  }
  if (!isSpecial(tokens[at], "@")) {
    return null;
  }
  const first = domainAt(tokens, at + 1);
  if (first === null) {
    return null;
  }
  at = first.next;
  while (isSpecial(tokens[at], ",")) {
    at += 1;
    if (isSpecial(tokens[at], "@")) {
      const domain = domainAt(tokens, at + 1);
      if (domain === null) {
        return null;
      }
      at = domain.next;
    }
  }
  return isSpecial(tokens[at], ":") ? at + 1 : null;
};

/** An `angle-addr` (or `obs-angle-addr`) whose `<` is at `at`. */
const angleAddrAt = (
  tokens: readonly Token[],
  at: number
): Read<string> | null => {
  const routed =
    isSpecial(tokens[at + 1], "@") || isSpecial(tokens[at + 1], ",");
  const start = routed ? routeEnd(tokens, at + 1) : at + 1;
  if (start === null) {
    return null;
  }
  const spec = addrSpecAt(tokens, start, runEnd(tokens, start));
  return spec === null || !isSpecial(tokens[spec.next], ">")
    ? null
    : { value: spec.value, next: spec.next + 1 };
};

/** A `mailbox` from `at`: a name and angle address, or a bare address. */
const mailboxAt = (
  tokens: readonly Token[],
  at: number
): Read<Address> | null => {
  const end = runEnd(tokens, at);
  if (isSpecial(tokens[end], "@")) {
    const spec = addrSpecAt(tokens, at, end);
    return spec === null
      ? null
      : { value: { name: null, address: spec.value }, next: spec.next };
  }
  if (!isSpecial(tokens[end], "<")) {
    return null;
  }
  const name = end === at ? "" : phraseOf(tokens.slice(at, end));
  const angle = angleAddrAt(tokens, end);
  return name === null || angle === null
    ? null
    : {
        value: { name: name === "" ? null : name, address: angle.value },
        next: angle.next,
      };
};

/**
 * A group's members from `at`, past its `:`, to its `;`: a mailbox list,
 * empty or with the empty entries `obs-group-list` and `obs-mbox-list`
 * allow (`undisclosed-recipients:;`, `a:,b@c,;`).
 */
const groupMembersAt = (
  tokens: readonly Token[],
  start: number
): Read<Address[]> | null => {
  const members: Address[] = [];
  let at = start;
  while (!isSpecial(tokens[at], ";")) {
    if (isSpecial(tokens[at], ",")) {
      at += 1;
    } else {
      const mailbox = mailboxAt(tokens, at);
      if (
        mailbox === null ||
        !(
          isSpecial(tokens[mailbox.next], ",") ||
          isSpecial(tokens[mailbox.next], ";")
        )
      ) {
        return null;
      }
      members.push(mailbox.value);
      at = mailbox.next;
    }
  }
  return { value: members, next: at + 1 };
};

/** The mailboxes of an `address` from `at`: a mailbox, or a group's members. */
const addressAt = (
  tokens: readonly Token[],
  at: number
): Read<Address[]> | null => {
  const mailbox = mailboxAt(tokens, at);
  if (mailbox !== null) {
    return { value: [mailbox.value], next: mailbox.next };
  }
  // A group's name is a phrase: a run of words and dots that starts with
  // a word. Only its members are read.
  const end = runEnd(tokens, at);
  return isWord(tokens[at]) && isSpecial(tokens[end], ":")
    ? groupMembersAt(tokens, end + 1)
    : null;
};

/** The tokens of a header as written, unfolded; `null` as `tokensOf`. */
const headerTokens = (value: string | undefined): Token[] | null =>
  // Unfolding (2.2.3): a line break before whitespace is no part of the
  // header; any other is outside the grammar.
  tokensOf((value ?? "").replaceAll(/\r\n(?=[\t ])/gu, ""));

/**
 * The mailboxes an address header names, in order, a group's members in
 * its place: `[]` when it names none (`undisclosed-recipients:;`), or when
 * it isn't an `address-list` (with `obs-addr-list`'s empty entries) at
 * all. Comments and folding are read past, never into the address.
 */
export const addressesOf = (value: string | undefined): Address[] => {
  const tokens = headerTokens(value);
  if (tokens === null) {
    return [];
  }
  const addresses: Address[] = [];
  let at = 0;
  while (at < tokens.length) {
    if (isSpecial(tokens[at], ",")) {
      at += 1;
    } else {
      const read = addressAt(tokens, at);
      if (
        read === null ||
        !(read.next === tokens.length || isSpecial(tokens[read.next], ","))
      ) {
        return [];
      }
      // One by one: a group's members, spread as arguments, could pass
      // the engine's limit on them.
      for (const address of read.value) {
        addresses.push(address);
      }
      at = read.next;
    }
  }
  return addresses;
};

/**
 * The mailbox a header names when it is exactly one `mailbox` (3.4):
 * `null` when it names none, several, a group (whose members
 * `addressesOf` would hand over as though they were the header's own), or
 * isn't the grammar's. What a From must be for one domain to answer for
 * it, as DMARC judges a message by its From's one domain (RFC 7489 6.6.1).
 */
export const mailboxOf = (value: string | undefined): Address | null => {
  const tokens = headerTokens(value);
  const mailbox = tokens === null ? null : mailboxAt(tokens, 0);
  return mailbox !== null && mailbox.next === tokens?.length
    ? mailbox.value
    : null;
};
