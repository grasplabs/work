import { isIdLike } from "./channels/stephen-rules.ts";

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
  text
    .normalize("NFKC")
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
// Reject addresses and identifiers even when the person supplied them.
// Compare normalized words so punctuation and case cannot disguise a read.
const sensitive =
  /[@\p{C}\p{Default_Ignorable_Code_Point}]|\p{Nd}(?:[ .()-]*\p{Nd}){6}|\b(?:bearer|password|api[_ -]?key|token|secret)\s*[:= ]|\b(?:sk|ghp|xox[baprs])[-_]|[\w-]{24,}|%[\da-f]{2}/iu;

/** Compile once per search, then check each result page as the transcript
 * reads it. Never authorize a secret just because it came from the user. */
export const queryGuard = (query: string, said: string) => {
  const normalized = query.normalize("NFKC");
  const terms = words(normalized);
  if (
    !terms.length ||
    sensitive.test(normalized) ||
    normalized.split(/\s+/u).some(isIdLike)
  ) {
    return null;
  }
  const typed = new Set(words(said));
  const unseen = new Set(terms.filter((term) => !typed.has(term)));
  return (text: string) => words(text).some((word) => unseen.has(word));
};
