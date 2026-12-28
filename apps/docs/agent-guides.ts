/**
 * The guides as the chat's agent reads them in its system prompt: core's
 * build embeds them (apps/core/build-steps/build-agent-docs.ts), in the order
 * the sidebar lists them. Each guide's frontmatter gives its title, what it
 * covers and its place; its Markdown is kept as written, links and examples
 * included: a link such as `/guides/data` is a path the agent's `readDocs`
 * reads.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { parse } from "yaml";
import { z } from "zod";

/** The guides, as the docs keep them. */
export const guidesDir = path.join(import.meta.dirname, "content/guides");

/**
 * A guide's frontmatter, as far as the agent's copy reads it: a guide
 * without a place in the sidebar comes after those with one, as Blume
 * lists it.
 */
const frontmatterSchema = z.object({
  title: z.string().min(1),
  description: z.string().min(1),
  sidebar: z
    .object({ order: z.number().default(Number.POSITIVE_INFINITY) })
    .default({ order: Number.POSITIVE_INFINITY }),
});

/** A page's frontmatter (YAML between `---` lines at its start), and its body. */
const pageParts = /^---\n(?<frontmatter>[\s\S]*?)\n---\n(?<body>[\s\S]*)$/u;

interface Guide {
  path: string;
  title: string;
  description: string;
  order: number;
  body: string;
}

const guideOf = (dir: string, file: string): Guide => {
  const parts = pageParts.exec(readFileSync(path.join(dir, file), "utf-8"));
  if (parts?.groups === undefined) {
    throw new Error(`The guide ${file} has no frontmatter.`);
  }
  const { frontmatter = "", body = "" } = parts.groups;
  const { title, description, sidebar } = frontmatterSchema.parse(
    parse(frontmatter)
  );
  return {
    path: `/guides/${file.replace(/\.md$/u, "")}`,
    title,
    description,
    order: sidebar.order,
    body: body.trim(),
  };
};

/**
 * The guide to writing a connector: half of all the guides' words, and of
 * no use to an App or a workflow, whose own guides say how to call one.
 */
const connectorGuide = "/guides/connectors";

/** `guides`, each whole, as a `<doc>` element holding its Markdown. */
const docsOf = (guides: readonly Guide[]): string =>
  guides
    .map(
      ({ path: page, title, body }) =>
        `<doc path="${page}" title=${JSON.stringify(title)}>\n${body}\n</doc>`
    )
    .join("\n\n");

/** The guides, as the agent's system prompt gives them. */
export interface AgentGuides {
  /** Every guide on a line: its path, its title and what it covers. */
  list: string;
  /** The guides to building Apps and workflows, whole. */
  building: string;
  /** The guide to writing a connector, whole. */
  connector: string;
}

/** The guides in `dir`, in the sidebar's order (then by path). */
export const agentGuides = (dir: string = guidesDir): AgentGuides => {
  const guides = readdirSync(dir)
    .filter((file) => file.endsWith(".md"))
    .map((file) => guideOf(dir, file))
    .toSorted((a, b) => a.order - b.order || a.path.localeCompare(b.path));
  return {
    list: guides
      .map(
        ({ path: page, title, description }) =>
          `- \`${page}\`: ${title}. ${description}`
      )
      .join("\n"),
    building: docsOf(
      guides.filter(({ path: page }) => page !== connectorGuide)
    ),
    connector: docsOf(
      guides.filter(({ path: page }) => page === connectorGuide)
    ),
  };
};
