import { sha256Hex } from "./encoding.ts";
import { isErased } from "./interview-links.ts";
import type { ApprovedFact, InterviewProgress } from "./interview-links.ts";

// The rules an interview is saved and approved by, for core, which keeps
// everyone's, and for the research lab, which tests it as they get it.

/** The page a save names: its id, and how many saves it sent with this one. */
export interface SavingPage {
  id: string;
  save: number;
}

/**
 * Whether a save over `version` goes on from the version `link` keeps:
 * it is that version, or an earlier save of the same page made it, which
 * this one comes after, and nothing moved it since (a delete, another
 * tab). A page's later save holds all its earlier ones did.
 */
export const goesOnFromKept = (
  link: {
    version: number;
    savedByPage: string | null;
    savedPageSave: number | null;
    savedVersion: number | null;
  },
  version: number,
  page: SavingPage | undefined
): boolean =>
  version === link.version ||
  (page !== undefined &&
    link.savedByPage === page.id &&
    link.savedPageSave !== null &&
    page.save > link.savedPageSave &&
    link.savedVersion === link.version);

/**
 * Whether `progress` brings back what `held` holds erased: a line they
 * removed, or the words of a statement erased (or the statement gone).
 */
export const bringsBack = (
  held: InterviewProgress,
  progress: InterviewProgress
): boolean =>
  held.lines.some(
    (line, at) => line.removed === true && progress.lines[at]?.removed !== true
  ) ||
  held.facts.some(
    (fact) =>
      isErased(fact) &&
      !progress.facts.some((each) => each.id === fact.id && isErased(each))
  );

/** A fact at a revision, as approvals are looked up by. */
export const revisionKey = (fact: string, revision: string): string =>
  `${fact}\u0000${revision}`;

/** What counts of an interview, as it stands for comparing: the same facts at the same revisions. */
export const admissionKey = (keys: readonly string[]): string =>
  keys.toSorted().join("\u0001");

/**
 * The receipt of a read-back: from exactly the revisions approved, so the
 * same approval asked again, a lost answer retried, finds the same one.
 */
export const receiptOf = async (
  facts: readonly ApprovedFact[]
): Promise<string> => {
  const hash = await sha256Hex(
    admissionKey(facts.map(({ id, revision }) => revisionKey(id, revision)))
  );
  return `rb-${hash.slice(0, 32)}`;
};
