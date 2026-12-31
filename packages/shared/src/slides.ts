// Slides as an agent writes them (chat-task.ts): Markdown, a line of `---`
// between two slides, each with its title as a heading and, at its end,
// what its speaker says from a line that starts with `Notes:`. One text, so
// a slide is changed, moved or taken out as any words of a document are.

/** One slide: its title and notes empty where it has none. */
export interface Slide {
  title: string;
  /** What it shows under its title, in Markdown. */
  body: string;
  notes: string;
}

const fence = /^ {0,3}(?<mark>`{3,}|~{3,})(?<rest>.*)$/u;
const between = /^ {0,3}-{3,}[\t ]*$/u;
const heading = /^ {0,3}#{1,6}[\t ]+(?<words>.*?)(?:[\t ]+#+)?[\t ]*$/u;
const notesLine = /^notes:[\t ]*(?<words>.*)$/iu;

/** `lines` with whether each stands outside a block of code, where alone it means something. */
const linesOf = (markdown: string): { line: string; plain: boolean }[] => {
  let open: string | undefined;
  return markdown.split(/\r\n|\n|\r/u).map((line) => {
    const { mark, rest = "" } = fence.exec(line)?.groups ?? {};
    if (open === undefined) {
      if (mark !== undefined && !(mark.startsWith("`") && rest.includes("`"))) {
        open = mark;
        return { line, plain: false };
      }
      return { line, plain: true };
    }
    if (mark?.startsWith(open) === true && rest.trim() === "") {
      open = undefined;
    }
    return { line, plain: false };
  });
};

/** The slides `markdown` holds, those with nothing on them left out. */
export const slidesOf = (markdown: string): Slide[] => {
  const slides: { title?: string; body: string[]; notes?: string[] }[] = [
    { body: [] },
  ];
  for (const { line, plain } of linesOf(markdown)) {
    const slide = slides.at(-1);
    if (plain && between.test(line)) {
      slides.push({ body: [] });
    } else if (slide !== undefined) {
      const title = plain ? heading.exec(line)?.groups?.words : undefined;
      const said = plain ? notesLine.exec(line)?.groups?.words : undefined;
      if (slide.notes !== undefined) {
        slide.notes.push(line);
      } else if (said !== undefined) {
        slide.notes = [said];
      } else if (
        title !== undefined &&
        slide.title === undefined &&
        slide.body.every((each) => each.trim() === "")
      ) {
        slide.title = title;
      } else {
        slide.body.push(line);
      }
    }
  }
  return slides
    .map(({ title = "", body, notes = [] }) => ({
      title,
      // Its first line may be indented, as code is: only blank lines go.
      body: body
        .join("\n")
        .replace(/^(?:[\t ]*\n)+/u, "")
        .trimEnd(),
      notes: notes.join("\n").trim(),
    }))
    .filter(({ title, body, notes }) => title + body + notes !== "");
};

/**
 * A slide that says a title and at most a line or two: the `at`th of all,
 * where the first may say them as a list too.
 */
export const isTitleSlide = (
  { title, body }: Pick<Slide, "title" | "body">,
  at: number
): boolean =>
  title !== "" &&
  body.length <= 160 &&
  !/^\s*\|/mu.test(body) &&
  (at === 0 || !/^\s*(?:[-*+]|\d+[.)])/mu.test(body));
