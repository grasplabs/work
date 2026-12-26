import { domainToASCII, domainToUnicode } from "node:url";

// What the receiving server found of a message's SPF, DKIM and DMARC: what
// a reply to a run's mail carries for the workflow to check who sent it
// (`emailReplyData`, builtins/release-contracts.ts). Core refuses no mail on
// it; it only reports what Email Routing found, and never guesses a verdict.
//
// Trust rule. Anyone can write results headers into a message they send,
// so only Email Routing's own are read: the ARC-Authentication-Results
// header (RFC 8617 4.1.1) of the ARC set it seals every message with,
// prepended above every header the message came with and numbered past
// every set the message carries. So the topmost such header counts, and
// only when it is under Email Routing's authserv-id (`trustedAuthservId`)
// and its set is the message's one complete set at the highest instance.
// A sealer adds no set to a chain whose last seal says `cv=fail` or that
// is full at instance 50 (RFC 8617 5.1, 4.2.1), so those are what a sender
// would forge to keep Email Routing's set off the top, and they report
// nothing; so does any seal not saying exactly what a chain that holds
// has (`cv=none` at 1, `cv=pass` above), and any ARC header whose instance
// doesn't read or whose name is written with a space before its colon.
// A plain Authentication-Results header is never read: Email Routing records its
// results only in its ARC set, so one under its authserv-id is a sender's.
// This holds only for mail Email Routing received: an ingress without it in
// front (mail-ingress.ts) must seal mail with an ARC set of its own, or
// remove every ARC set under Email Routing's authserv-id.
//
// The results follow RFC 8601 2.2's grammar, with RFC 5322 3.2's CFWS and
// quoted strings and RFC 6532's UTF-8: a header that doesn't parse reports
// nothing. One deliberate widening: a property's value is any run of text
// up to CFWS or `;`, since receiving servers write values the grammar
// doesn't allow unquoted (`header.b=/Gj4+R==`, `smtp.remote-ip=2a00::1`,
// `smtp.mailfrom=<>`); a value is only reported as a domain once it is one
// (`domainOf`, below), as its A-labels. And one deliberate narrowing: no
// `;` inside a comment or quoted string (`delimited`).

/** The authserv-id Email Routing writes its results under. */
export const trustedAuthservId = "mx.cloudflare.net";

const verdicts = [
  "pass",
  "fail",
  "softfail",
  "neutral",
  "none",
  "temperror",
  "permerror",
  "policy",
] as const;

/** A result RFC 8601 2.7 names for SPF, DKIM or DMARC. */
export type MethodVerdict = (typeof verdicts)[number];

const isVerdict = (result: string): result is MethodVerdict =>
  verdicts.some((verdict) => verdict === result);

/** What one method said, and of which domain; null when nothing was said. */
export type MethodResult = {
  readonly result: MethodVerdict;
  readonly domain: string | null;
} | null;

/** What SPF, DKIM and DMARC said of a message. */
export interface Authentication {
  readonly spf: MethodResult;
  readonly dkim: MethodResult;
  readonly dmarc: MethodResult;
}

/** The grammar's punctuation, each a token of its own. */
const punctuation = [";", "=", ".", "/"] as const;

type Punctuation = (typeof punctuation)[number];

/** One token of a header: a run of text, a quoted string or punctuation. */
interface Token {
  readonly kind: "word" | "quoted" | Punctuation;
  /** Its text as written: a quoted string's with its quotes and escapes. */
  readonly text: string;
  /** Whether CFWS comes before it. */
  readonly spaced: boolean;
}

/** The cause of an error thrown where a header isn't the grammar's. */
const notTheGrammar = Symbol("not the grammar");

const unparsable = (why: string): Error =>
  new Error(why, { cause: notTheGrammar });

const isPunctuation = (char: string): char is Punctuation =>
  punctuation.some((each) => each === char);

const isWhitespace = (char: string): boolean =>
  char === " " || char === "\t" || char === "\r" || char === "\n";

/** A character of a word: visible or UTF-8, not CFWS, a quote or punctuation. */
const isWordChar = (char: string): boolean =>
  char > " " &&
  char !== "\u007F" &&
  !'"()\\'.includes(char) &&
  !isPunctuation(char);

/**
 * Where the RFC 5322 comment or quoted string opening at `start` ends, past
 * its closing character. Comments nest; quoted strings don't.
 */
const delimited = (text: string, start: number): number => {
  const nests = text.charAt(start) === "(";
  const close = nests ? ")" : '"';
  let depth = 1;
  for (let at = start + 1; at < text.length; at += 1) {
    const quotedPair = text.charAt(at) === "\\";
    if (quotedPair) {
      at += 1;
    }
    const char = text.charAt(at);
    // Refused, though the grammar allows it: a quote or parenthesis a
    // sender gets into a value Email Routing writes unescaped could
    // otherwise hide its real results behind the sender's, up to a quote or
    // parenthesis the sender gets into a later value. Values written before
    // DMARC's result (DKIM's) can't hold a `;`, so its first result holds.
    if (char === ";") {
      throw unparsable("A ; inside a comment or quoted string");
    }
    if (!quotedPair && char === close) {
      depth -= 1;
      if (depth === 0) {
        return at + 1;
      }
    } else if (!quotedPair && nests && char === "(") {
      depth += 1;
    }
  }
  throw unparsable("A comment or quoted string never ends");
};

/** `text` as tokens, CFWS dropped (RFC 8601 2.2's lexical level). */
const tokensOf = (text: string): Token[] => {
  const tokens: Token[] = [];
  let spaced = false;
  let at = 0;
  while (at < text.length) {
    const char = text.charAt(at);
    if (isWhitespace(char) || char === "(") {
      at = char === "(" ? delimited(text, at) : at + 1;
      spaced = true;
      continue;
    }
    if (char === '"') {
      const end = delimited(text, at);
      tokens.push({ kind: "quoted", text: text.slice(at, end), spaced });
      at = end;
    } else if (isPunctuation(char)) {
      tokens.push({ kind: char, text: char, spaced });
      at += 1;
    } else {
      const start = at;
      while (at < text.length && isWordChar(text.charAt(at))) {
        at += 1;
      }
      if (at === start) {
        throw unparsable(`Unexpected ${char}`);
      }
      tokens.push({ kind: "word", text: text.slice(start, at), spaced });
    }
    spaced = false;
  }
  return tokens;
};

/** RFC 5321 `Keyword`: a letter or digit, then letters, digits and inner hyphens. */
const keywordPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/u;

const digitsPattern = /^\d+$/u;

/** A reader over a header's tokens, with the grammar's productions. */
class Reader {
  #at = 0;
  readonly #tokens: readonly Token[];

  constructor(text: string) {
    this.#tokens = tokensOf(text);
  }

  get done(): boolean {
    return this.#at === this.#tokens.length;
  }

  peek(ahead = 0): Token | undefined {
    return this.#tokens[this.#at + ahead];
  }

  take(kind: Token["kind"]): boolean {
    if (this.peek()?.kind !== kind) {
      return false;
    }
    this.#at += 1;
    return true;
  }

  expect(kind: Token["kind"]): void {
    if (!this.take(kind)) {
      throw unparsable(`Expected ${kind}`);
    }
  }

  /** A word matching `pattern`. */
  word(pattern: RegExp): string {
    const token = this.peek();
    if (token?.kind !== "word" || !pattern.test(token.text)) {
      throw unparsable(`Expected ${String(pattern)}`);
    }
    this.#at += 1;
    return token.text;
  }

  /** A Keyword, lower case: a method, result, ptype or property. */
  keyword(): string {
    return this.word(keywordPattern).toLowerCase();
  }

  /**
   * A value: its first token, then every token up to CFWS or `;` (RFC
   * 2045's value, widened for property values: see above).
   */
  value(): string {
    const start = this.#at;
    let text = "";
    for (let token = this.peek(); token !== undefined; token = this.peek()) {
      if (token.kind === ";" || (this.#at > start && token.spaced)) {
        break;
      }
      text += token.text;
      this.#at += 1;
    }
    if (this.#at === start) {
      throw unparsable("Expected a value");
    }
    return text;
  }
}

/** Whether `token` is the word `word`, in any case. */
const isWord = (token: Token | undefined, word: string): boolean =>
  token?.kind === "word" && token.text.toLowerCase() === word;

/** One result (RFC 8601 `resinfo`), its names lower case. */
interface ResultInfo {
  /** Its method, with its version when that isn't 1 (`dkim/2`). */
  readonly method: string;
  readonly result: string;
  /** Each property by `ptype.property` (`smtp.mailfrom`). */
  readonly properties: ReadonlyMap<string, string>;
}

/**
 * One `resinfo`, its `;` taken: `method[/version] = result [reason = value]
 * *(ptype.property = value)`. A method version other than 1 makes it
 * another method, so it is never read as SPF, DKIM or DMARC (RFC 8601 2.6).
 */
const resultInfo = (reader: Reader): ResultInfo => {
  const name = reader.keyword();
  const version = reader.take("/") ? reader.word(digitsPattern) : "1";
  reader.expect("=");
  const result = reader.keyword();
  if (isWord(reader.peek(), "reason") && reader.peek(1)?.kind === "=") {
    reader.keyword();
    reader.expect("=");
    reader.value();
  }
  const properties = new Map<string, string>();
  while (!reader.done && reader.peek()?.kind !== ";") {
    const ptype = reader.keyword();
    reader.expect(".");
    const property = `${ptype}.${reader.keyword()}`;
    reader.expect("=");
    // Refused, though the grammar allows it: a sender's envelope address
    // that closes and reopens Email Routing's comment could put a property
    // of its choice ahead of the real one.
    if (properties.has(property)) {
      throw unparsable(`${property} twice`);
    }
    properties.set(property, reader.value());
  }
  const method = version === "1" ? name : `${name}/${version}`;
  return { method, result, properties };
};

/** The instance an ARC header gives: 1 to 50 (RFC 8617 4.2.1). */
const instanceOf = (digits: string | undefined): number => {
  const instance = Number(digits);
  if (!/^\d{1,2}$/u.test(digits ?? "") || instance < 1 || instance > 50) {
    throw unparsable("Expected an instance from 1 to 50");
  }
  return instance;
};

/**
 * An ARC-Authentication-Results header's instance (RFC 8617 4.1.1), read
 * as Email Routing writes it, `i=N;` with no comments: a sealer reading a
 * commented one otherwise could number its set differently from us.
 */
const resultsInstanceOf = (value: string): number =>
  instanceOf(
    /^[ \t]*i[ \t]*=[ \t]*(?<instance>\d{1,2})[ \t]*;/u.exec(value)?.groups
      ?.instance
  );

/**
 * An ARC-Authentication-Results header's authserv-id, lower case, and
 * results (RFC 8601 2.2's `authres-payload`, past its instance's `;`):
 * none for `; none`. The authserv-id is compared as written: Email
 * Routing writes it unquoted.
 */
const arcResults = (
  value: string
): { authservId: string; results: ResultInfo[] } => {
  const reader = new Reader(value.slice(value.indexOf(";") + 1));
  const authservId = reader.value().toLowerCase();
  // A version not known stops the parse (RFC 8601 2.6): only 1 exists.
  if (reader.peek()?.kind === "word") {
    reader.word(/^1$/u);
  }
  const results: ResultInfo[] = [];
  const noResult =
    reader.peek()?.kind === ";" &&
    isWord(reader.peek(1), "none") &&
    reader.peek(2) === undefined;
  if (noResult) {
    return { authservId, results };
  }
  while (reader.take(";")) {
    results.push(resultInfo(reader));
  }
  if (!reader.done || results.length === 0) {
    throw unparsable("Expected results");
  }
  return { authservId, results };
};

/** `text` without the FWS around it (RFC 6376 3.2), and nothing else. */
const trimmed = (text: string): string => {
  let start = 0;
  let end = text.length;
  while (start < end && isWhitespace(text.charAt(start))) {
    start += 1;
  }
  while (end > start && isWhitespace(text.charAt(end - 1))) {
    end -= 1;
  }
  return text.slice(start, end);
};

/**
 * An ARC-Seal's or ARC-Message-Signature's instance and `cv` tag (RFC 6376
 * 3.2's tag-list: `name=value` by `;`, each name once in any case).
 */
const arcTagsOf = (
  value: string
): { instance: number; cv: string | undefined } => {
  const specs = value.split(";");
  if (trimmed(specs.at(-1) ?? "") === "") {
    specs.pop();
  }
  const tags = new Map<string, string>();
  // Names are case-sensitive, but one twice in another case is refused: a
  // sealer reading them otherwise could see another `cv` or `i` than ours.
  const names = new Set<string>();
  for (const spec of specs) {
    const [name = "", ...rest] = spec.split("=").map(trimmed);
    const folded = name.toLowerCase();
    if (
      rest.length === 0 ||
      !/^[A-Za-z]\w*$/u.test(name) ||
      names.has(folded)
    ) {
      throw unparsable("Expected a tag-list");
    }
    names.add(folded);
    tags.set(name, rest.join("="));
  }
  return { instance: instanceOf(tags.get("i")), cv: tags.get("cv") };
};

/** A message's header, as postal-mime gives it: its name lower case. */
interface Header {
  readonly key: string;
  readonly value: string;
}

/**
 * The results Email Routing recorded of a message with `headers` (see
 * above); none when it recorded none core trusts. Throws `unparsable`
 * when an ARC header doesn't read.
 */
const trustedResults = (headers: readonly Header[]): ResultInfo[] => {
  const values = (name: string) =>
    headers
      .filter(({ key }) => {
        // postal-mime keeps the space of RFC 5322 4.5's obsolete
        // `ARC-Seal :`, which a sealer may or may not read as an ARC-Seal:
        // either reading could hide a set from one of us, so nothing counts.
        if (key !== name && key.trim() === name) {
          throw unparsable(`A spaced ${name}`);
        }
        return key === name;
      })
      .map(({ value }) => value);
  const resultsHeaders = values("arc-authentication-results");
  // Of the others' results only their instance is read: they needn't be
  // the grammar's past it (Microsoft 365 writes `action=none`).
  const resultsInstances = resultsHeaders.map(resultsInstanceOf);
  const seals = values("arc-seal").map(arcTagsOf);
  const sealInstances = seals.map(({ instance }) => instance);
  const signatureInstances = values("arc-message-signature").map(
    (value) => arcTagsOf(value).instance
  );
  const highest = Math.max(
    ...resultsInstances,
    ...sealInstances,
    ...signatureInstances
  );
  const onceAtHighest = (instances: readonly number[]) =>
    instances.filter((instance) => instance === highest).length === 1;
  const [top] = resultsHeaders;
  const topSetTrusted =
    top !== undefined &&
    resultsInstances[0] === highest &&
    highest < 50 &&
    onceAtHighest(resultsInstances) &&
    onceAtHighest(sealInstances) &&
    onceAtHighest(signatureInstances) &&
    // Each seal as a chain that holds has it (RFC 8617 5.2): one that
    // doesn't makes Email Routing's own say `cv=fail`, or stops it sealing.
    seals.every(
      ({ instance, cv }) => cv === (instance === 1 ? "none" : "pass")
    );
  if (!topSetTrusted) {
    return [];
  }
  const { authservId, results } = arcResults(top);
  return authservId === trustedAuthservId ? results : [];
};

// Mail domains. Every domain a sender's authentication compares (the
// From's with the one DMARC judged, the envelope sender's with the one
// SPF checked, a DKIM signature's with the From's) is read by one rule,
// `domainOf`, and compared as the string it gives. Whom mail is for, and
// whether it comes from the inbox itself, is not this rule's: that is
// @grasp-os/shared/inbound-mail's.
//
// Who controls which string: the sender writes the From header and the
// envelope sender; Email Routing copies them into its results
// (`header.from`, `smtp.mailfrom`), as U-labels or A-labels, which we
// can't know, and adds only its verdict, which it reached for a name in
// DNS. DNS holds names in ASCII alone, so a mail domain is its A-labels
// (RFC 8616): `bücher.test` is `xn--bcher-kva.test`. The one failure
// that matters: two different names in DNS read as the same string, so a
// verdict for one is reported of a From that names the other.
//
// IDNA's mapping (UTS 46, as WHATWG's domain to ASCII runs it) makes
// exactly that of lookalike forms: full-width letters, a Kelvin sign, a
// long s, a soft hyphen or a percent-encoding all become a plain ASCII
// domain. So nothing on the way rewrites a domain: the string the rule
// gives is one name in DNS, in lower-case A-labels, and two names never
// give the same string. It is no check that a domain is valid IDNA2008:
// WHATWG's processing takes some labels IDNA2008 refuses (`aü-.test`,
// `ab--ü.test`, an emoji), each still a name of its own in DNS.
//
// - In ASCII: read as written, in any case, by the host name grammar
//   alone, never mapped or decoded, its `xn--` labels included. Two are
//   then equal only where DNS, which folds ASCII case alone (RFC 4343),
//   holds one name, whatever a runtime's parser makes of an `xn--` label.
// - In U-labels: the Unicode its own A-labels decode to, mapped by the
//   platform (`node:url`, WHATWG's domain to ASCII), with no label written
//   as `xn--` beside them. A lookalike in another script keeps A-labels of
//   its own (`аcme.test`, its `а` Cyrillic, is `xn--cme-5cd.test`), so it
//   stays another domain. A domain written with a deviation character
//   (UTS 46 6: ß, ς, ZWJ, ZWNJ) is none: IDNA2008 keeps it (`straße.test`
//   is `xn--strae-oqa.test`), the older transitional processing maps it
//   away (`strasse.test`), so it names two domains, and a verdict written
//   of it may be of either.
//
// What it can't do: tell a reader that `xn--cme-5cd.test` isn't
// `acme.test`. A domain verified is the one in A-labels, which those who
// check a sender compare (builtins/release-contracts.ts, `methodResult`).

/** UTS 46's deviation characters: ß, final sigma, ZWNJ and ZWJ. */
const deviationPattern = /[\u00DF\u03C2\u200C\u200D]/u;

const asciiPattern = /^\p{ASCII}*$/u;

/**
 * At most 253 code points: a U-label never has more than its A-label has
 * octets, so a longer domain is none, and is never mapped (encoding a
 * label takes time that grows with the square of its length).
 */
const mappablePattern = /^.{0,253}$/su;

/**
 * A last label WHATWG's host parser reads as a number, making the host an
 * IPv4 address: digits, or `0x` and hexadecimal digits. No top-level
 * domain is either (RFC 3696 2).
 */
const numberLabelPattern = /^(?:\d+|0x[\da-f]*)$/u;

/** `text` with its ASCII letters lower case, and only those. */
const asciiLowerCase = (text: string): string =>
  text.replaceAll(/[A-Z]+/gu, (letters) => letters.toLowerCase());

/**
 * Whether `name`, lower case, is RFC 6376 3.5's `domain-name` and fits
 * DNS: two or more Keywords by dots (letters, digits and inner hyphens),
 * each of 1 to 63 octets and 253 in all (RFC 1035 2.3.4), the last no
 * number (`numberLabelPattern`), so never an IP address.
 */
const isDomainName = (name: string): boolean => {
  const labels = name.split(".");
  return (
    name.length <= 253 &&
    labels.length > 1 &&
    labels.every((label) => label.length <= 63 && keywordPattern.test(label)) &&
    !numberLabelPattern.test(labels.at(-1) ?? "")
  );
};

/**
 * The domain of `address` (a domain, or `local@domain`) as its A-labels,
 * lower case, when it is written in ASCII or in U-labels (see above) and
 * is a domain name (`isDomainName`). Null otherwise.
 */
export const domainOf = (address: string | undefined): string | null => {
  if (address === undefined) {
    return null;
  }
  const written = asciiLowerCase(address.slice(address.lastIndexOf("@") + 1));
  if (asciiPattern.test(written)) {
    return isDomainName(written) ? written : null;
  }
  if (
    !mappablePattern.test(written) ||
    deviationPattern.test(written) ||
    written.split(".").some((label) => label.startsWith("xn--"))
  ) {
    return null;
  }
  // WHATWG's domain to ASCII, empty for what isn't a domain; kept only
  // when its A-labels decode to exactly what was written.
  const aLabels = domainToASCII(written);
  return domainToUnicode(aLabels) === written && isDomainName(aLabels)
    ? aLabels
    : null;
};

/**
 * Whether `domain` and `from` are aligned, as DMARC's relaxed mode would
 * take them without the public suffix list: the same, or one under the
 * other. It only picks which DKIM result is reported; the domain reported
 * is the signature's own.
 */
const aligned = (domain: string | null, from: string | null): boolean =>
  domain !== null &&
  from !== null &&
  (domain === from ||
    from.endsWith(`.${domain}`) ||
    domain.endsWith(`.${from}`));

/** `info` as a method's result, of `domain`; null for a result not RFC 8601's. */
const methodResultOf = (
  info: ResultInfo | undefined,
  domain: string | null
): MethodResult =>
  info === undefined || !isVerdict(info.result)
    ? null
    : { result: info.result, domain };

/** The domain a DKIM result vouches for: its `header.d`, else its `header.i`'s. */
const dkimDomain = (info: ResultInfo): string | null =>
  domainOf(info.properties.get("header.d") ?? info.properties.get("header.i"));

/**
 * The results of `method` Email Routing recorded of a message with
 * `headers` (`trustedResults`); none when its ARC headers don't read.
 */
const trustedResultsOf = (
  headers: readonly Header[]
): ((method: string) => ResultInfo[]) => {
  let results: ResultInfo[] = [];
  try {
    results = trustedResults(headers);
  } catch (error) {
    if (!(error instanceof Error && error.cause === notTheGrammar)) {
      throw error;
    }
  }
  return (method) => results.filter((info) => info.method === method);
};

/**
 * The one SPF result of `spfs` that counts: its check of the envelope
 * sender (`smtp.mailfrom`) when there is one, else its first (of the HELO
 * name, which Email Routing writes ahead of it). What `authenticationOf`
 * reports and `envelopeVouched` reads, so the two never disagree.
 */
const spfResultOf = (spfs: readonly ResultInfo[]): ResultInfo | undefined =>
  spfs.find((info) => info.properties.has("smtp.mailfrom")) ?? spfs[0];

/**
 * Whether `checked`, the `smtp.mailfrom` of an SPF result, is the
 * envelope sender `envelopeFrom`: the same address, in any case. SPF
 * vouches for the domain alone, so the local part's case says nothing,
 * and a sender's capitals (`Ops@corp.test`) mustn't cost honest mail its
 * sender or its run's lineage. A bare domain never is: Email Routing writes the whole address,
 * and a result whose property is only a domain may be one a sender wrote
 * into Email Routing's comment by its envelope sender's quoted local part
 * (`"x) ; spf=pass … (y"@bank.test`), closing the comment and taking the
 * property Email Routing wrote after it.
 */
const isEnvelopeSender = (
  checked: string | undefined,
  envelopeFrom: string
): boolean => {
  const at = checked?.lastIndexOf("@") ?? -1;
  const domain = domainOf(envelopeFrom);
  return (
    checked !== undefined &&
    at > 0 &&
    domain !== null &&
    domainOf(checked) === domain &&
    checked.slice(0, at).toLowerCase() ===
      envelopeFrom.slice(0, envelopeFrom.lastIndexOf("@")).toLowerCase()
  );
};

/**
 * Whether Email Routing's own SPF check (see above) passed the envelope
 * sender `envelopeFrom` of a message with `headers`: the SPF result it
 * reports (`spfResultOf`) a `pass` of exactly that address. Only then
 * does the envelope sender say which domain sent the mail: Email Routing
 * takes mail that passes SPF or DKIM, so mail signed by its sender's own
 * domain arrives whatever envelope sender it names. Never its HELO's
 * check, which vouches for a host, not the envelope sender.
 */
export const envelopeVouched = (
  headers: readonly Header[],
  envelopeFrom: string
): boolean => {
  const spf = spfResultOf(trustedResultsOf(headers)("spf"));
  return (
    spf?.result === "pass" &&
    isEnvelopeSender(spf.properties.get("smtp.mailfrom"), envelopeFrom)
  );
};

/**
 * What SPF, DKIM and DMARC said of a message with `headers`, from
 * `fromAddress` (its From header's), as Email Routing recorded it (see
 * above); each `null` when nothing core reads says. SPF's is its check of
 * the envelope sender (`smtp.mailfrom`) when there is one, else its
 * first; DKIM's, of several signatures, the one aligned with the From
 * domain (a pass first), else its first; DMARC's, its first.
 */
export const authenticationOf = (
  headers: readonly Header[],
  fromAddress: string | undefined
): Authentication => {
  const of = trustedResultsOf(headers);
  const spf = spfResultOf(of("spf"));
  const from = domainOf(fromAddress);
  const dkims = of("dkim");
  const alignedDkims = dkims.filter((info) => aligned(dkimDomain(info), from));
  const dkim =
    alignedDkims.find((info) => info.result === "pass") ??
    alignedDkims[0] ??
    dkims[0];
  const [dmarc] = of("dmarc");
  return {
    spf: methodResultOf(
      spf,
      domainOf(
        spf?.properties.get("smtp.mailfrom") ?? spf?.properties.get("smtp.helo")
      )
    ),
    dkim: methodResultOf(dkim, dkim === undefined ? null : dkimDomain(dkim)),
    dmarc: methodResultOf(
      dmarc,
      domainOf(dmarc?.properties.get("header.from"))
    ),
  };
};
