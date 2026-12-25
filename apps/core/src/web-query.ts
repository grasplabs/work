import { webQueriesMax, webQueryMaxLength } from "@grasp-os/shared/capability";

/** A direct message on a chat platform can be personal too. */
export const offersWebSearch = ({
  personal,
  shared,
  channel,
  setsUp,
  plan,
}: {
  personal: boolean;
  shared: boolean;
  channel: boolean;
  setsUp: boolean;
  plan: boolean;
}) => personal && !shared && !channel && !setsUp && !plan;

const words = (text: string) =>
  text.normalize("NFKC").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

const stopWords = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "in",
  "on",
  "and",
  "to",
  "with",
  "s",
]);

// Each query can reuse the person's words and punctuation, but cannot
// add even filler words or repeat a token more often than they did.
const tokenCounts = (text: string) => {
  const counts = new Map<string, number>();
  for (const [part] of text
    .normalize("NFKC")
    .matchAll(/[\p{L}\p{M}\p{N}]+|\S/gu)) {
    const token = part.toLowerCase();
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
  return counts;
};

export const groundedQueries = (queries: readonly string[], said: string) => {
  const typed = tokenCounts(said);
  return (
    queries.length > 0 &&
    queries.every((query) => {
      const tokens = [...tokenCounts(query)];
      return (
        tokens.some(([token]) => /[\p{L}\p{M}\p{N}]/u.test(token)) &&
        tokens.every(([token, count]) => count <= (typed.get(token) ?? 0))
      );
    })
  );
};

// Credentials and addresses are never public search terms, even on request.
// Bare words such as "password" and "token" and package scopes like "@types/node"
// are ordinary search topics.
const credential =
  /[\p{L}\p{N}._+-]{1,64}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+|[\p{C}\p{Default_Ignorable_Code_Point}]|%[\da-f]{2}|\b(?:sk-(?:proj-|live-|test-|ant-)?|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]{12,}|\bbearer\s+[\w.+/=-]{8,}|\b(?:password|api[_ -]?key|token|secret)\s*[:=]\s*\S|\beyJ[\w-]+\.[\w-]+\.[\w-]+/iu;

const opaque = (value: string) => {
  if (/^\d{9,}$/u.test(value)) {
    return true;
  }
  if (value.length < 20) {
    return false;
  }
  const distinct = new Set(value).size;
  return (
    distinct >= 16 ||
    (distinct >= 6 && /^[\da-f]+$/iu.test(value)) ||
    (/[a-z]/iu.test(value) && /\d/u.test(value)) ||
    /[a-z][A-Z].*[a-z][A-Z]/u.test(value)
  );
};

const uuid = String.raw`\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b`;
const uuids = new RegExp(uuid, "giu");
/** What newsletters, ads and social sites add to a page's address to count who comes: as long as a token, and none. */
const counting =
  /(?<sign>[?&])(?:utm_\w+|\w+clk?id|[gw]braid|mc_\w+|_?hs\w+|guc\w+|rcm|igsh\w*)=[^&#]*/giu;
/** A value that its own name says is a token: "reset_token=", "accessToken=". */
const namedToken =
  /[?&#;](?:[\w.-]*(?:token|secret|signature|password|api[_-]?key)|(?:[\w.-]*[_.-])?(?:sig|pwd|otp))=[^&#]/iu;
const steps =
  "verif(?:y|ication)|confirm(?:ation)?|activat(?:e|ion)|invit(?:e|ation)s?|accept|reset|log-?in|sign-?in|signing|auth|magic|unsubscribe|cancel(?:lations?)?";
const theirThings =
  "e-?mail|password|account|user|address|subscription|newsletter|link|wp";
/** What stands behind a step that acts once it is opened: "/verify/…", "/resetPassword?…", "/wp-login.php?…". */
const afterStep = new RegExp(
  String.raw`/(?:(?:${theirThings})[_-]?)*(?:${steps})(?:[_-]?(?:${theirThings}|${steps}))*(?:\.\w{2,5})?(?=[/?#])(?<behind>.*)`,
  "isu"
);
const partsOf = (address: string) => address.split(/[/?&=;#]/u);
/** How long the words of `part` are in which letters and figures take turns, as in a token: "k9mP2x", never "2026", "gen12" or "14inch". */
const mixedLength = (part: string) =>
  words(part)
    .filter((word) => /\p{L}\d/u.test(word) && /\d\p{L}/u.test(word))
    .join("").length;
/** Whether `part` has two ordinary words, so that what is mixed in it is the ID behind a title, and no "tok_…" or "….pdf". */
const isTitled = (part: string) =>
  words(part).filter((word) => /^\p{L}\p{Ll}{2,}$/u.test(word)).length > 1;
/** An address as it is read once opened: "%3Ftoken%3D" names a token, "%C3%A9" is a letter. */
const decoded = (address: string) =>
  address.replaceAll(/(?:%[\da-f]{2})+/giu, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      return " ";
    }
  });
/**
 * Whether `address` holds a token, as a link that signs in or confirms
 * something does: opening one acts, and may show what is its owner's alone.
 * An article has an ID in its address too: a UUID, or one behind its title.
 * It knows the forms such links mostly have; any other opens, as asked.
 */
export const opaqueAddress = (address: string) => {
  const read = decoded(address).replaceAll(counting, "$<sign>");
  return (
    namedToken.test(read) ||
    partsOf(afterStep.exec(read)?.groups?.behind ?? "").some(
      (part) => mixedLength(part) >= 8
    ) ||
    partsOf(read.replaceAll(uuids, "")).some(
      (part) => mixedLength(part) >= 20 && !isTitled(part)
    )
  );
};

// Match UUIDs and ticket/account IDs, while letting 4-digit years like AI-2027 pass.
const identifier = new RegExp(
  String.raw`${uuid}|\b[A-Z]{2}-(?!(?:19|20)\d{2}\b)\d{4,}\b`,
  "giu"
);

// Public consumer email providers whose domains do not identify a company.
const consumerDomains = new Set([
  "gmail",
  "googlemail",
  "outlook",
  "hotmail",
  "live",
  "icloud",
  "yahoo",
  "proton",
  "protonmail",
  "example",
  "test",
]);

// Match on the source's capitalization, never the model's. Ordinary prose
// and fields like "version" are poor evidence that a query copies a read.
const common = new Set([
  "the",
  "and",
  "for",
  "from",
  "with",
  "this",
  "that",
  "what",
  "how",
  "when",
  "price",
  "prices",
  "pricing",
  "version",
  "versions",
  "office",
  "project",
  "password",
  "token",
  "news",
  "search",
  "current",
  "today",
  "public",
  "cve",
  "gpt",
  "covid",
  "events",
  "latest",
  "release",
  "compare",
  "node",
  "notion",
]);

// Fold accents only for detecting copies, never for granting consent.
const foldAccents = (text: string) =>
  text.normalize("NFKD").replaceAll(/\p{M}/gu, "").normalize("NFC");

const wordMatches = (text: string) =>
  text.normalize("NFKC").matchAll(/[\p{L}\p{M}\p{N}]+/gu);

/** True when `at` sits at the start of a text, line, or sentence. */
const startsSentence = (text: string, at: number) => {
  const before = text.slice(0, at);
  return (
    /^\s*$/u.test(before) || /(?:[.!?:\n]|^\s*[-*•])\s*["'([“‘]*$/u.test(before)
  );
};

/** Words of the checked text by how a read is compared with them (folded, in
 * lower case), each as the checked text itself has it. */
type OwnWords = ReadonlyMap<string, string>;

const copiedFromAddress = (text: string, unseen: OwnWords): string[] =>
  // Both mailbox names and private company email domains can identify someone.
  [
    ...text.matchAll(
      /(?<local>[\p{L}\p{N}._+-]{1,64})@(?<domain>[\p{L}\p{N}-]+)(?:\.[\p{L}\p{N}-]+)+/gu
    ),
  ].flatMap((match) => {
    const domain = (match.groups?.domain ?? "").toLowerCase();
    return [
      ...words(match.groups?.local ?? "").map((word) => word.toLowerCase()),
      ...(consumerDomains.has(domain) ? [] : [domain]),
    ].flatMap((word) => (word.length < 4 ? [] : (unseen.get(word) ?? [])));
  });

const isDistinctiveWord = (
  word: string,
  text: string,
  at: number,
  singleWord: boolean,
  wholeFieldIsName: boolean
) => {
  if (opaque(word)) {
    return true;
  }
  const lower = word.toLowerCase();
  if (
    word.length < 3 ||
    common.has(lower) ||
    /^iso\d+$/u.test(lower) ||
    !/\p{Lu}/u.test(word)
  ) {
    return false;
  }
  const midWordCaps = /\p{Ll}\p{Lu}/u.test(word);
  // A bare capital letter at the start of a multi-word sentence or line
  // ("Compare options…", "Latest numbers") is ordinary prose, not a name.
  return (
    wholeFieldIsName || singleWord || midWordCaps || !startsSentence(text, at)
  );
};

// Even lowercase words can identify a project when copied together.
// Match adjacent content words in the same order within a single field.
const phraseWord = (word: string) =>
  word.length >= 3 &&
  !common.has(word) &&
  !stopWords.has(word) &&
  /\p{L}/u.test(word);
const copiedFromValue = (
  value: string,
  unseen: OwnWords,
  pairs: OwnWords,
  wholeFieldIsName = false
): string[] => {
  const text = foldAccents(value);
  const allWords = [...wordMatches(text)];
  const singleWord = allWords.length === 1;
  const copied = copiedFromAddress(text, unseen);
  for (const [index, match] of allWords.entries()) {
    const pair =
      pairs.size > 0 && index > 0
        ? pairs.get(`${allWords[index - 1]?.[0]} ${match[0]}`.toLowerCase())
        : undefined;
    if (pair !== undefined) {
      copied.push(pair);
    }
    const word = unseen.get(match[0].toLowerCase());
    if (
      word !== undefined &&
      isDistinctiveWord(
        match[0],
        text,
        match.index,
        singleWord,
        wholeFieldIsName
      )
    ) {
      copied.push(word);
    }
  }
  return copied;
};

/** Extract only the connection labels from a `<connected>` note, skipping
 * its time zone (`tz="Europe/Amsterdam"`) and fixed host boilerplate. */
export const connectedLabelsOf = (note: string): string => {
  const labels: string[] = [];
  for (const line of note.split("\n")) {
    const match =
      /^\s*-\s*"(?<label>(?:[^"\\]|\\.)*)"(?:\s*\((?<host>[^)]+)\))?:/u.exec(
        line
      );
    const label = match?.groups?.label;
    const host = match?.groups?.host;
    if (label !== undefined) {
      try {
        const parsed: unknown = JSON.parse(`"${label}"`);
        if (typeof parsed === "string") {
          labels.push(parsed);
        }
      } catch {
        labels.push(label);
      }
      if (host !== undefined) {
        labels.push(host);
      }
    }
  }
  return labels.join("\n");
};

// Brain cards carry names and IDs separately from the evidence. A
// passage names its source as producer:id. Only the ID is private.
const copiedFromIdentity = (
  parent: object,
  key: string,
  value: unknown,
  unseen: OwnWords
): string[] => {
  if (typeof value !== "string") {
    return [];
  }
  const source = key === "source" && value.includes(":");
  const reference =
    key === "value" && "type" in parent && parent.type === "ref";
  if (
    !source &&
    !reference &&
    key !== "name" &&
    key !== "id" &&
    key !== "identifier"
  ) {
    return [];
  }
  const identity = source ? value.slice(value.indexOf(":") + 1) : value;
  return words(foldAccents(identity)).flatMap((word) => {
    const lower = word.toLowerCase();
    return key === "name" && (stopWords.has(lower) || common.has(lower))
      ? []
      : (unseen.get(lower) ?? []);
  });
};

// describeRun writes one JSON object per line, including inside the host's
// recall and decided tags. Examine values only, even in nested results.
const copiedFromLine = (
  raw: string,
  unseen: OwnWords,
  pairs: OwnWords,
  wholeFieldIsName = false
): string[] => {
  const line = raw.trimStart();
  if (!line.startsWith("{") && !line.startsWith("[")) {
    return copiedFromValue(line, unseen, pairs, wholeFieldIsName);
  }
  const pending: unknown[] = [];
  try {
    pending.push(JSON.parse(line));
  } catch {
    return copiedFromValue(line, unseen, pairs, wholeFieldIsName);
  }
  const copied: string[][] = [];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") {
      copied.push(copiedFromValue(value, unseen, pairs, wholeFieldIsName));
    }
    if (typeof value === "object" && value !== null) {
      for (const [key, child] of Object.entries(value)) {
        copied.push(copiedFromIdentity(value, key, child, unseen));
        pending.push(child);
      }
    }
  }
  return copied.flat();
};

/** What tells whether `text` copies what was read, beyond the words `said`:
 * its names and, with `phrases`, two ordinary words together. `typed` holds
 * what the person actually typed (never a model-written routine brief):
 * opaque tokens and identifiers need `typed`. Asked of a read, it gives the
 * words of `text` that stand there too, as `text` has them: none of the
 * read's own. */
export const copyGuard = (
  text: string,
  said: string,
  { typed = said, phrases }: { typed?: string; phrases: boolean }
) => {
  const normalized = text.normalize("NFKC");
  const terms = words(normalized);
  if (!terms.length || credential.test(normalized)) {
    return "refuse";
  }
  const allowed = new Set(words(said).map((word) => word.toLowerCase()));
  const typedWords = new Set(words(typed).map((word) => word.toLowerCase()));
  const unseen = new Map<string, string>();
  const untyped = new Set<string>();
  for (const term of terms) {
    const lower = term.toLowerCase();
    if (!typedWords.has(lower)) {
      if (opaque(term)) {
        return "refuse";
      }
      untyped.add(foldAccents(lower));
    }
    if (!allowed.has(lower)) {
      unseen.set(foldAccents(lower), term);
    }
  }
  for (const [id] of normalized.matchAll(identifier)) {
    if (
      words(id).some((term) => untyped.has(foldAccents(term.toLowerCase())))
    ) {
      return "refuse";
    }
  }
  if (unseen.size === 0) {
    return "allow";
  }
  const pairs = new Map<string, string>();
  const lower = terms.map((term) => foldAccents(term.toLowerCase()));
  for (const [index, term] of lower.entries()) {
    const next = lower[index + 1];
    if (
      phrases &&
      next !== undefined &&
      phraseWord(term) &&
      phraseWord(next) &&
      (unseen.has(term) || unseen.has(next))
    ) {
      pairs.set(`${term} ${next}`, `${terms[index]} ${terms[index + 1]}`);
    }
  }
  return (read: string, options?: { wholeFieldIsName?: boolean }) =>
    read
      .split("\n")
      .flatMap((line) =>
        copiedFromLine(line, unseen, pairs, options?.wholeFieldIsName)
      );
};

/** Best-effort defense against copying private reads, not a proof of
 * information flow. Every successful search still permanently marks the
 * chat with web provenance. Only new terms require a read scan. */
export const queryGuard = (query: string, said: string, typed = said) =>
  query.length > webQueryMaxLength
    ? "refuse"
    : copyGuard(query, said, { typed, phrases: true });

/** Looks at one text the chat read. True ends the reading. */
export type ReadLook = (
  text: string,
  options?: {
    wholeFieldIsName?: boolean;
    /** The model may be shown this text no more. */
    gone?: boolean;
  }
) => boolean;

/**
 * Guards each query of a parallel batch by itself, in one pass over what the
 * chat read (`look`, needed only when `reads`). `passed` then has those that
 * may go out, trimmed and each once whatever its case; `refused` has, for
 * each other one, its own words that the model can still see in what it
 * read. None for one with an address, a key, an identifier or a copied word
 * with a digit in it, nor for words that stand only in what the model is
 * shown no more.
 */
export const batchQueryGuard = (
  queries: readonly string[],
  said: string,
  typed = said
) => {
  const guarded = queries.map((query) => {
    const copies =
      queries.length > webQueriesMax
        ? "refuse"
        : queryGuard(query, said, typed);
    return {
      query: query.trim(),
      copies,
      refused: copies === "refuse",
      words: new Set<string>(),
    };
  });
  const look: ReadLook = (text, options) => {
    for (const each of guarded) {
      const copied =
        typeof each.copies === "function" ? each.copies(text, options) : [];
      each.refused ||= copied.length > 0;
      for (const word of options?.gone === true ? [] : copied) {
        each.words.add(word);
      }
    }
    return false;
  };
  return {
    reads: guarded.some(({ copies }) => typeof copies === "function"),
    look,
    passed: () => {
      // One that was refused goes out in no other case either.
      const seen = new Set(
        guarded.flatMap(({ query, refused }) =>
          refused ? [query.toLowerCase()] : []
        )
      );
      return guarded.flatMap(({ query }) => {
        const key = query.toLowerCase();
        if (seen.has(key)) {
          return [];
        }
        seen.add(key);
        return [query];
      });
    },
    refused: () =>
      guarded.flatMap(({ refused, words: own }) => {
        if (!refused) {
          return [];
        }
        const named = [...own];
        return [named.some((word) => /\p{N}/u.test(word)) ? [] : named];
      }),
  };
};

const publicOnly =
  "Search only the public part. Leave out personal details, identifiers and anything read from tools or the Brain.";

/**
 * What the model hears of the queries that were refused, by the words each
 * gave (`batchQueryGuard`): its own, never that or where they were read. It
 * is told to go around no refusal, so it has to hear that this is allowed.
 */
export const queryRefusal = (
  refused: readonly (readonly string[])[]
): string => {
  const named = [...new Set(refused.flat())].map((word) =>
    JSON.stringify(word)
  );
  return [
    ...(named.length === 0
      ? []
      : [
          `Refused for words the person didn't type in their latest message: ${named.join(", ")}. Searching again in general words, without them or another spelling of them, is allowed. If you can't do without them, tell the person, who can type them.`,
        ]),
    ...(named.length === 0 || refused.some((own) => own.length === 0)
      ? [publicOnly]
      : []),
  ].join(" ");
};

const webSourceIdPattern = /^w(?<index>[1-9]\d*)$/u;

/** Highest assigned short citation index (`wN`) and total source count in one tool result's details. */
export const webSourcesProgress = (
  details: unknown
): { maxId: number; count: number } => {
  if (
    typeof details !== "object" ||
    details === null ||
    !("webSources" in details) ||
    !Array.isArray(details.webSources)
  ) {
    return { maxId: 0, count: 0 };
  }
  const items: readonly unknown[] = details.webSources;
  let maxId = 0;
  for (const item of items) {
    if (
      typeof item === "object" &&
      item !== null &&
      "id" in item &&
      typeof item.id === "string"
    ) {
      const index = webSourceIdPattern.exec(item.id)?.groups?.index;
      if (index !== undefined) {
        maxId = Math.max(maxId, Number(index));
      }
    }
  }
  return { maxId, count: items.length };
};
