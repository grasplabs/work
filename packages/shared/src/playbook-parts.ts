// The parts of a Soul's playbook: the rules that always count, the notes of
// what it knows, and skills of its own, each of which says when it is for.
// The playbook stays one text, which its owner reads, changes and goes back
// in as a whole. Two headings in it make the parts, and nothing else keeps
// them. All else is rules, also under a heading of its own, and every line
// somebody wrote belongs to some part.

const headingLine = /^\s{0,3}(?<marks>#{1,6})(?<says>.*)$/u;
/** `## Good to know`: its notes stand under it, a line each, as `- Who buys from us: shops`; with nothing behind the colon it is a blank to fill in. */
const knows = /^[\s*_]*good\s+to\s+know[\s:#*_]*$/iu;
/** `## Use when …`: a skill of its own, for that request. */
const useWhen = /^[\s*_]*use\s+when[\s:*_]+[^\s:*_]/iu;

interface Part {
  kind: "rules" | "notes" | "skill";
  /** Its heading, as it stands; none for the rules it starts with. */
  heading: string[];
  /** Its lines, without its heading. */
  lines: string[];
}
const partsIn = (playbook: string): Part[] => {
  let part: Part = { kind: "rules", heading: [], lines: [] };
  // How deep the heading of the notes or the skill is; 0 within the rules.
  let depth = 0;
  const parts = [part];
  for (const line of playbook.split("\n")) {
    const { marks = "", says = "" } = headingLine.exec(line)?.groups ?? {};
    const named = knows.test(says) ? "notes" : "skill";
    // What stands below the notes is theirs, so that none of it is shared.
    const own =
      (named === "notes" || useWhen.test(says)) &&
      !(part.kind === "notes" && marks.length > depth);
    // Another heading ends the notes or the skill, unless it stands below it.
    // `#1 customer` is no heading.
    const ends =
      marks !== "" && marks.length <= depth && /^(?:\s|$)/u.test(says);
    if (own || ends) {
      part = { kind: own ? named : "rules", heading: [line], lines: [] };
      depth = own ? marks.length : 0;
      parts.push(part);
    } else {
      part.lines.push(line);
    }
  }
  return parts;
};
/** Something it always knows. */
interface PlaybookNote {
  /** What it is about; empty for a line that doesn't say. */
  about: string;
  /** Null for a blank. */
  text: string | null;
}
/** The note on `line`; none on an empty one. */
const noteOn = (line: string): PlaybookNote | undefined => {
  const said = line.replace(/^\s*[-*]\s/u, "").trim();
  const { about, text = null } =
    /^(?<about>[^:]+):(?:\s+(?<text>.+))?$/u.exec(said)?.groups ?? {};
  if (about !== undefined) {
    return { about: about.trim(), text };
  }
  return said === "" ? undefined : { about: "", text: said };
};

export const playbookParts = (playbook: string) => {
  const parts = partsIn(playbook);
  return {
    /** How it works, its rules and skills: all but its notes. */
    guides: parts
      .filter(({ kind }) => kind !== "notes")
      .flatMap(({ heading, lines }) => [...heading, ...lines])
      .join("\n"),
    /** Whether it has any. */
    notes: parts.some(
      ({ kind, lines }) => kind === "notes" && lines.some(noteOn)
    ),
    skills: parts.some(({ kind }) => kind === "skill"),
  };
};

/** `playbook` with each line of its notes as `as` has it, or without it; all else as it stands. */
const withNotes = (
  playbook: string,
  as: (line: string, note: PlaybookNote) => string | undefined
): string =>
  partsIn(playbook)
    .flatMap(({ kind, heading, lines }) => [
      ...heading,
      ...(kind === "notes"
        ? lines.flatMap((line) => {
            const note = noteOn(line);
            return note === undefined ? [line] : (as(line, note) ?? []);
          })
        : lines),
    ])
    .join("\n");
/** `playbook` as a reply is written by it: without the blanks. */
export const playbookFilledIn = (playbook: string): string =>
  withNotes(playbook, (line, { text }) => (text === null ? undefined : line));
/**
 * `playbook` as others get their own copy of it: what its owner noted is
 * about them, so each note is a blank again, and one that doesn't say what
 * it is about is left out.
 */
export const playbookToShare = (playbook: string): string =>
  withNotes(playbook, (line, { about }) =>
    about === "" ? undefined : line.slice(0, line.indexOf(":") + 1)
  );
