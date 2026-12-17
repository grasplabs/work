import { webQueryMaxLength } from "@grasp-os/shared/capability";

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

// Credentials and addresses are never public search terms, even on request.
// Bare words such as "password" and "token" are ordinary search topics.
const credential =
  /[@\p{C}\p{Default_Ignorable_Code_Point}]|%[\da-f]{2}|\b(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-)[\w-]+|\bbearer\s+[\w.+/=-]{8,}|\b(?:password|api[_ -]?key|token|secret)\s*[:=]\s*\S|\beyJ[\w-]+\.[\w-]+\.[\w-]+/iu;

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

const identifier =
  /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b|\b[A-Z]{2}-\d{4,}\b/giu;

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
]);

const matchesValue = (text: string, unseen: ReadonlySet<string>) => {
  // A mailbox name can identify someone even without the domain.
  for (const [local] of text.matchAll(/[\p{L}\p{N}._+-]{1,64}@/gu)) {
    if (
      words(local).some(
        (word) => word.length >= 4 && unseen.has(word.toLowerCase())
      )
    ) {
      return true;
    }
  }
  for (const word of words(text)) {
    const lower = word.toLowerCase();
    if (
      unseen.has(lower) &&
      (opaque(word) ||
        (word.length >= 3 &&
          !common.has(lower) &&
          !/^iso\d+$/u.test(lower) &&
          /\p{Lu}/u.test(word)))
    ) {
      return true;
    }
  }
  return false;
};

// describeRun writes one JSON object per line, including inside the host's
// recall and decided tags. Examine values only, even in nested results.
const matchesLine = (raw: string, unseen: ReadonlySet<string>) => {
  const line = raw.trimStart();
  if (!line.startsWith("{") && !line.startsWith("[")) {
    return matchesValue(line, unseen);
  }
  const pending: unknown[] = [];
  try {
    pending.push(JSON.parse(line));
  } catch {
    return matchesValue(line, unseen);
  }
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string" && matchesValue(value, unseen)) {
      return true;
    }
    if (typeof value === "object" && value !== null) {
      const children: unknown[] = Object.values(value);
      for (const child of children) {
        pending.push(child);
      }
    }
  }
  return false;
};

/** Best-effort defense against copying private reads, not a proof of
 * information flow. Every successful search still permanently marks the
 * chat with web provenance. Only new terms require a read scan. */
export const queryGuard = (query: string, said: string) => {
  if (query.length > webQueryMaxLength) {
    return "refuse";
  }
  const normalized = query.normalize("NFKC");
  const terms = words(normalized);
  if (!terms.length || credential.test(normalized)) {
    return "refuse";
  }
  const typed = new Set(words(said).map((word) => word.toLowerCase()));
  const unseen = new Set<string>();
  for (const term of terms) {
    const lower = term.toLowerCase();
    if (!typed.has(lower)) {
      if (opaque(term)) {
        return "refuse";
      }
      unseen.add(lower);
    }
  }
  if (unseen.size === 0) {
    return "allow";
  }
  for (const [id] of normalized.matchAll(identifier)) {
    if (words(id).some((term) => unseen.has(term.toLowerCase()))) {
      return "refuse";
    }
  }
  return (text: string) =>
    text.split("\n").some((line) => matchesLine(line, unseen));
};
