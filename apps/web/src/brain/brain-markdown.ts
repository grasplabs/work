import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";

import { formatDay } from "../format.ts";
import { escapedLabel, escapedLine, escapeMarkdown } from "../markdown-text.ts";
import {
  folderName,
  given,
  isTeamClaim,
  kindLabel,
  statementWords,
  teamClaimBasis,
} from "./brain.ts";
import type { Note, NoteEvent, NoteRef } from "./brain.ts";

interface ExportOptions {
  /** Where Grasp runs, so links in the file open the note or workflow there. */
  baseUrl: string;
  /** ISO date of the export. */
  exportedOn: string;
}

/** Brackets, which `encodeURIComponent` leaves as they are and which would end a link's address. */
const brackets = /[()]/gu;
const encodedBrackets: Record<string, string> = { "(": "%28", ")": "%29" };
/** Line breaks, which would end a heading, a list item or the frontmatter early. */
const lineBreaks = /\s*[\r\n]+\s*/gu;

/** A YAML string on one line, for the frontmatter: quoted, so a `:`, `#` or `,` stays in it. */
const yamlString = (text: string): string =>
  JSON.stringify(text.replaceAll(lineBreaks, " "));

/** An id or other part of a link's address, encoded so it can't end the link. */
const pathPart = (part: string): string =>
  encodeURIComponent(part).replaceAll(
    brackets,
    (bracket) => encodedBrackets[bracket] ?? bracket
  );

/** A point's label with its colon, as the export puts it before the value: "Before:". */
const labelled = (label: string): string =>
  t({
    message: `${label}:`,
    comment:
      'A label before its value, as in "Owner: Finance". Keep the colon where your language puts it.',
  });

/**
 * A note as Markdown with its full history: every point, the article, every timeline event with
 * its quotes, what is still open and everything it links to. Nothing is folded, as it is on screen.
 * Headings and labels are in the reader's language; the frontmatter keys stay English, so other
 * tools can read them.
 */
export const noteMarkdown = (
  note: Note,
  { baseUrl, exportedOn }: ExportOptions
): string => {
  const link = (ref: NoteRef) => {
    const label = escapedLabel(ref.label);
    if (given(ref.workflowId)) {
      return `[${label}](${baseUrl}/workflows/${pathPart(ref.workflowId)})`;
    }
    if (given(ref.to)) {
      const statement = given(ref.statement)
        ? `#${pathPart(ref.statement)}`
        : "";
      return `[${label}](${baseUrl}/brain/${pathPart(ref.to)}${statement})`;
    }
    return escapedLine(ref.label);
  };
  /** A link to where something was said in a source. */
  const quoteLink = (text: string, sourceId: string, statementId: string) =>
    `[${escapedLabel(statementWords(statementId, text))}](${baseUrl}/brain/${pathPart(sourceId)}#${pathPart(statementId)})${isTeamClaim(statementId) ? ` (${escapedLine(teamClaimBasis(statementId))})` : ""}`;
  const eventLine = (entry: NoteEvent) => [
    `- **${formatDay(entry.date)}** · ${link({ label: entry.title, to: entry.to, workflowId: entry.workflowId })}${given(entry.detail) ? ` · ${escapedLine(entry.detail)}` : ""}`,
    ...entry.quotes.map(
      (each) => `  - ${quoteLink(each.text, each.sourceId, each.statementId)}`
    ),
  ];

  const lines = [
    "---",
    `id: ${yamlString(note.id)}`,
    `kind: ${yamlString(i18n._(kindLabel[note.kind]))}`,
    `folder: ${yamlString(note.path.length > 0 ? note.path.map(folderName).join(" / ") : t`Vault root`)}`,
    `tags: [${note.tags.map(yamlString).join(", ")}]`,
    `exported: ${exportedOn}`,
    "---",
    "",
    `# ${escapedLine(note.kind === "statement" ? statementWords(note.id, note.title) : note.title)}`,
    "",
    // A team's claim says what it rests on, as the page does.
    ...(note.kind === "statement" && isTeamClaim(note.id)
      ? [`*${escapedLine(teamClaimBasis(note.id))}*`, ""]
      : []),
    escapeMarkdown(note.summary),
    "",
    ...note.points.map(
      (point) =>
        `- **${escapedLine(labelled(point.label))}** ${point.refs.map(link).join(", ")}`
    ),
  ];

  if (note.article) {
    lines.push(
      "",
      `## ${t`Article`}`,
      "",
      note.article.map(escapeMarkdown).join("\n\n")
    );
  }

  lines.push("", `## ${t`Timeline`}`, "", ...note.timeline.flatMap(eventLine));
  if (note.open.length > 0) {
    lines.push(
      "",
      `### ${t({ message: "Open", context: "on a timeline: not happened yet" })}`,
      "",
      ...note.open.map((item) => `- ${escapedLine(item)}`)
    );
  }

  if (note.linked.length > 0 || note.mentions.length > 0) {
    lines.push("", `## ${t`Linked`}`);
    for (const group of note.linked) {
      lines.push(
        "",
        `### ${escapedLine(group.title)}`,
        "",
        ...group.refs.map((ref) => `- ${link(ref)}`)
      );
    }
    if (note.mentions.length > 0) {
      lines.push(
        "",
        `### ${t`Named, not linked`}`,
        "",
        ...note.mentions.map(
          (mention) =>
            `- ${quoteLink(mention.text, mention.sourceId, mention.statementId)}`
        )
      );
    }
  }

  return `${lines.join("\n")}\n`;
};
