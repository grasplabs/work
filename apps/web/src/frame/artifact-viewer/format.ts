// What the Artifact workspace reads from a file's text, whatever opened
// it (a source, a skill, a memory): its headings for the outline, its
// slides, and the file it downloads as.

/** A heading of the file, for the outline: its place among the headings drawn, its level and words. */
export interface ArtifactHeading {
  /** Its place among the canvas's headings, from 0: the outline jumps to the heading drawn there. */
  index: number;
  level: number;
  text: string;
}

/** A fence's opening or closing line: three backticks or tildes or more. */
const fence = /^\s{0,3}(?<mark>`{3,}|~{3,})/u;

/** An ATX heading as CommonMark writes it: one to six `#`, a space, its words. */
const atx = /^\s{0,3}(?<marks>#{1,6})\s+(?<words>.*?)(?:\s+#+)?\s*$/u;

/** The Markdown headings of `text`, in order, those inside fenced code left out. */
export const headingsOf = (text: string): ArtifactHeading[] => {
  const headings: ArtifactHeading[] = [];
  let open: string | undefined;
  for (const line of text.split(/\r?\n/u)) {
    const mark = fence.exec(line)?.groups?.mark;
    if (mark !== undefined) {
      if (open === undefined) {
        open = mark;
      } else if (
        mark.startsWith(open.charAt(0)) &&
        mark.length >= open.length
      ) {
        open = undefined;
      }
      continue;
    }
    const found = open === undefined ? atx.exec(line)?.groups : undefined;
    const words = found?.words?.trim();
    if (found?.marks !== undefined && words !== undefined && words !== "") {
      headings.push({
        index: headings.length,
        level: found.marks.length,
        text: words,
      });
    }
  }
  return headings;
};

/** A deck's slides: split at its rules (`---`), else at its top headings; one slide when neither. */
export const slidesOf = (text: string): string[] => {
  const byRule = text
    .split(/^\s*-{3,}\s*$/mu)
    .map((slide) => slide.trim())
    .filter((slide) => slide !== "");
  if (byRule.length > 1) {
    return byRule;
  }
  const byHeading = text
    .split(/^(?=#{1,2}\s)/mu)
    .map((slide) => slide.trim())
    .filter((slide) => slide !== "");
  return byHeading.length > 0 ? byHeading : [text];
};
