import { isAddress } from "../home/home-recipients.ts";

// What a pasted message says of itself: who wrote it, where exactly one
// address stands in it, and what it is about, from its subject line or its
// first words. A start the person sees and can change. Pure.

const subjectMax = 80;

/** A mail program's own line for the subject, in the languages Grasp speaks. */
const subjectLine =
  /^\s*(?:subject|betreff|onderwerp|asunto|objet)\s*:\s*(?<about>\S.*)$/imu;

/** The one address in `text`; none where there are several, as then nobody can tell whose it is. */
export const addressIn = (text: string): string | undefined => {
  const found = new Set(
    text
      .split(/[\s<>()[\]",;:]+/u)
      .filter((word) => word.includes("@"))
      .map((word) => word.replace(/[.!?]+$/u, "").toLowerCase())
      .filter(isAddress)
  );
  return found.size === 1 ? [...found][0] : undefined;
};

/** What `text` is about, in one short line. */
export const subjectFrom = (text: string): string => {
  const named = subjectLine.exec(text)?.groups?.about;
  const first = (
    named ??
    text.split("\n").find((line) => line.trim() !== "") ??
    ""
  )
    .replaceAll(/\s+/gu, " ")
    .trim();
  if (first.length <= subjectMax) {
    return first;
  }
  const cut = first.slice(0, subjectMax);
  const end = cut.lastIndexOf(" ");
  return `${(end > 20 ? cut.slice(0, end) : cut).trimEnd()}…`;
};
