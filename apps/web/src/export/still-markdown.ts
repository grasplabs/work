import { parseMarkdown } from "@grasp-os/ui/components/markdown";

// A Markdown file is opened in another program, which loads the pictures in
// it at once. Something the text's writer read may have had it put what it
// knows in a picture's address: opening the file would tell that address's
// host, without a click. On Grasp's own pages a picture is a link and raw
// HTML is text, so in the file they are too, outside its blocks of code.

/** What starts a tag: not an address, nor a line break, which many a table holds, but where it alone on its line starts a block of HTML. */
const tag =
  /<(?=[a-z/!?])(?!(?:https?:|mailto:)[^\s<>]*>|[\w.+-]+@[\w.-]+>)(?:(?!br\s*\/?>)|(?<=(?:^|\r)[\t >*+\-\d.)]*<)(?=br\s*\/?>[\t ]*(?:\r|$)))/gimu;

const cleaned = (text: string): string =>
  text.replaceAll(/!+(?=\[)/gu, "").replaceAll(tag, "&lt;");

/** Frontmatter forms Markdown programs may strip: YAML (`---` to `---` or `...`) and TOML (`+++` to `+++`). */
const frontmatters = [
  /^---[\t ]*\r?\n(?:[^\n]*\n)*?---[\t ]*(?:\r?\n|$)/u,
  /^---[\t ]*\r?\n(?:[^\n]*\n)*?\.\.\.[\t ]*(?:\r?\n|$)/u,
  /^\+\+\+[\t ]*\r?\n(?:[^\n]*\n)*?\+\+\+[\t ]*(?:\r?\n|$)/u,
];

/** A block of code every program knows for one: fenced to its end with the same mark, with at most its language beside the fence. */
const fenced =
  /^(?<fence>(?<mark>[`~])\k<mark>{2,})[\w+#.-]*\r?\n(?:[^\n]*\n)*?\k<fence>\k<mark>*[\t ]*\r?$/u;

/** Where the blocks of code in `text` start and end, counted from its end. */
const codeIn = (text: string): string[] => {
  const root = parseMarkdown(text);
  // Nested very deep, it is read with less indent: nothing is where it says.
  if (root.position?.end.offset !== text.length) {
    return [];
  }
  // One in a list, a quote or a footnote is none to a program that reads those otherwise.
  return root.children.flatMap(({ type, position }) => {
    const { start, end } = position ?? {};
    return type === "code" &&
      start?.offset !== undefined &&
      end?.offset !== undefined &&
      fenced.test(text.slice(start.offset, end.offset))
      ? [
          `${String(text.length - start.offset)} ${String(text.length - end.offset)}`,
        ]
      : [];
  });
};

/** `markdown` with each picture as a link to it and raw HTML as text: nothing in it loads by itself. */
export const stillMarkdown = (markdown: string): string => {
  if (cleaned(markdown) === markdown) {
    return markdown;
  }
  // Read with its tags as the text they become, a mark for a mark. Programs
  // differ in whether they know frontmatter and maths, and a fence in either
  // starts no code: only what is code to all of them is kept.
  const text = markdown.replaceAll(tag, "%");
  const [code = [], ...others] = [
    ...new Set(
      [text, ...frontmatters.map((matter) => text.replace(matter, ""))].flatMap(
        (each) => [each, each.replaceAll("$", "%")]
      )
    ),
  ].map(codeIn);
  let still = "";
  let from = 0;
  for (const each of code) {
    if (others.every((other) => other.includes(each))) {
      const [start = 0, end = 0] = each
        .split(" ")
        .map((left) => markdown.length - Number(left));
      still += cleaned(markdown.slice(from, start));
      still += markdown.slice(start, end);
      from = end;
    }
  }
  return still + cleaned(markdown.slice(from));
};
