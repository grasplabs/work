import { defineTool } from "@earendil-works/pi-durable";
import { int, obj, opt, str } from "@earendil-works/pi-schema";
import {
  docsMarkdownFile,
  docsPagesSchema,
  docsSearchIndexFile,
} from "@grasp-os/shared/docs";
import type { DocsPage } from "@grasp-os/shared/docs";
import { create, insertMultiple, search } from "@orama/orama";
import { z } from "zod";

import guides from "#agent-docs";

import { fileLines } from "./agent-builds.ts";
import { resultLimits } from "./code-mode.ts";
import { docsPath } from "./http/security-headers.ts";

// What the chat's agent knows of building with Grasp: the SDK docs
// (apps/docs) of the release its deployment runs, as people read them at
// /docs. Never the SDK's sources or a blueprint's files: the docs say what
// an App and a workflow are and how to write them, and their API
// reference is generated from the SDK's own types.
//
// Only a person who builds gets them (`TurnContext.builds`). Every chat of
// theirs is told what the guides are and how to read them (`docsSection`);
// a chat that builds gets them whole in its system prompt (`guidesSection`
// and `connectorGuideSection`), as chat-guides.ts decides: they are tens
// of thousands of tokens, which a question about one's mail shouldn't wait
// on. Each is the same text for every chat that gets it
// (build-agent-docs.ts embeds them at build time), which the gateway
// caches apart (models/prompt-cache.ts). The rest, the API reference above all,
// the agent finds with `searchDocs` and reads with `readDocs`, from the
// release's own docs among core's static files, the files http/docs.ts serves:
// a page's Markdown is read at each call, the list of pages and its index
// once an isolate (`docsPages`).

/**
 * The docs section of the system prompt: what the guides are, and how to
 * read them. The same whether or not the chat's prompt has them whole, so
 * a chat that comes to build keeps the prompt it had.
 */
export const docsSection = `<docs>
How to build Apps, workflows and connectors with Grasp: the docs of the release this deployment runs. Follow them, and never guess a shape that they don't show. Their guides:
${guides.list}
Once this chat builds, your instructions hold the guides it needs in full, in \`<guides>\` and \`<connector-guide>\`. While they don't and the person asks you to build or change something, first read with \`readDocs\` every guide that covers it, to its end, before you write any of it: for an App its project, server functions, data and pages, for a workflow \`/guides/workflows\`, for a connector \`/guides/connectors\`. Find anything else with \`searchDocs\`, which answers the matching lines of each page it finds, and read a page with \`readDocs\`, from a line on when you know where: the API reference (\`/reference\` lists the App, workflow and connector SDK modules), or a page a guide links to, such as \`/guides/data\`.
</docs>`;

/** The guides to building Apps and workflows, whole. */
export const guidesSection = `<guides>
${guides.building}
</guides>`;

/** The guide to writing a connector, whole. */
export const connectorGuideSection = `<connector-guide>
${guides.connector}
</connector-guide>`;

/** A file of the release's docs, among core's static files. */
const assetUrl = (file: string): string => `https://assets${docsPath}${file}`;

/** What a docs tool says when the release's docs can't be read. */
const unreadable = "This deployment's docs aren't there to read.";

/**
 * The pages' full-text index: Orama's, as the docs' own search box builds
 * it over the same file, with the same weights (`searchDocs`).
 */
const indexOf = async (pages: readonly DocsPage[]) => {
  const index = create({
    schema: { title: "string", description: "string", content: "string" },
  });
  await insertMultiple(index, [...pages]);
  return index;
};

const readPages = async (assets: Fetcher): Promise<DocsPage[]> => {
  const response = await assets.fetch(assetUrl(docsSearchIndexFile));
  // A file the release lacks answers with the frontend's page.
  const isJson =
    response.headers.get("content-type")?.includes("application/json") ?? false;
  if (!(response.ok && isJson)) {
    await response.body?.cancel();
    throw new Error(unreadable);
  }
  const pages = docsPagesSchema.safeParse(await response.json());
  if (!pages.success) {
    throw new Error(unreadable);
  }
  return pages.data;
};

/** The release's docs, as the first tool to need them read them. */
let kept:
  | { pages: DocsPage[]; index?: Awaited<ReturnType<typeof indexOf>> }
  | undefined;

/**
 * The release's docs' pages, from its static files. Kept for the isolate,
 * as is their index (`docsIndex`), which takes a tenth of a second and
 * more to build: they are the same public pages for everyone, for as long
 * as the release runs. Kept once read, never as the promise of it, which
 * belongs to the request that made it.
 */
const docsPages = async (assets: Fetcher): Promise<DocsPage[]> => {
  kept ??= { pages: await readPages(assets) };
  return kept.pages;
};

/** The index of the release's docs' pages. */
const docsIndex = async (assets: Fetcher) => {
  const pages = await docsPages(assets);
  const index = kept?.index ?? (await indexOf(pages));
  kept = { pages, index };
  return index;
};

/** A page's Markdown, refused when the static files answer with the frontend's page instead. */
const markdownOf = async (assets: Fetcher, route: string): Promise<string> => {
  const response = await assets.fetch(assetUrl(docsMarkdownFile(route)));
  const isHtml =
    response.headers.get("content-type")?.includes("text/html") ?? false;
  if (!response.ok || isHtml) {
    await response.body?.cancel();
    throw new Error(`The page ${route} isn't there to read.`);
  }
  return await response.text();
};

/**
 * `path` as the docs' pages are keyed: a link as the docs write it
 * (`/docs/reference/server.md#query`) reads as `/reference/server`.
 */
export const docsRoute = (path: string): string => {
  const route = path
    .replace(/#.*$/u, "")
    .replace(/^\/docs(?=\/|$)/u, "")
    .replace(/\.md$/u, "")
    .replace(/\/+$/u, "");
  if (route === "" || route === "/index") {
    return "/";
  }
  return route.startsWith("/") ? route : `/${route}`;
};

/** Most pages `searchDocs` answers with. */
const maxHits = 5;

/** Most lines of a page `searchDocs` answers with. */
const maxLinesPerPage = 8;

/** Most characters of a line `searchDocs` answers with. */
const maxLineChars = 200;

/** Most characters of a page's text a hit without a description shows. */
const excerptChars = 200;

/** What a hit says of its page, as Blume's own docs search tool says it. */
const excerptOf = ({ description, content }: DocsPage): string => {
  if (description !== "") {
    return description;
  }
  const head = content.slice(0, excerptChars).trim();
  return content.length > excerptChars ? `${head}…` : head;
};

/** A query's words, as a line is matched by them: any of two letters or more. */
const wordsOf = (query: string): string[] =>
  query
    .toLowerCase()
    .split(/[^\p{L}\p{N}_$]+/u)
    .filter((word) => word.length > 1);

/**
 * The lines of `markdown` that hold the query, as `line: text` (from 1):
 * those with the whole query first, then those with most of its words.
 */
const matchingLines = (markdown: string, query: string): string[] => {
  const phrase = query.toLowerCase();
  const words = wordsOf(query);
  return markdown
    .split("\n")
    .map((text, at) => {
      const lower = text.toLowerCase();
      const found = words.filter((word) => lower.includes(word)).length;
      return {
        line: at + 1,
        text,
        score: lower.includes(phrase) ? words.length + 1 : found,
      };
    })
    .filter(({ score }) => score > 0)
    .toSorted((a, b) => b.score - a.score || a.line - b.line)
    .slice(0, maxLinesPerPage)
    .toSorted((a, b) => a.line - b.line)
    .map(({ line, text }) => `${line}: ${text.trim().slice(0, maxLineChars)}`);
};

/**
 * The lines of the page at `route` that hold the query; none when the page
 * can't be read, which `readDocs` then says.
 */
const linesOf = async (
  assets: Fetcher,
  route: string,
  query: string
): Promise<string[]> => {
  try {
    return matchingLines(await markdownOf(assets, route), query);
  } catch {
    return [];
  }
};

const searchParameters = obj({
  query: str({
    minLength: 1,
    maxLength: 200,
    description:
      "What to look for, in words or by name: `row rules`, `withIndex`, `useWorkflow`.",
  }),
});

const searchInputSchema = z.strictObject({
  query: z.string().trim().min(1).max(200),
});

/**
 * Finds the docs' pages for a query, best first, as the docs' search
 * does, each with its lines that match.
 */
export const searchDocs = (assets: Fetcher) =>
  defineTool({
    name: "searchDocs",
    // The model's own: a script never calls it.
    callers: ["model"],
    outputLimits: resultLimits,
    description: `Searches Grasp's docs (the guides and the API reference) and answers with the best pages, at most ${maxHits}: each one's \`path\`, which \`readDocs\` reads, its title, what it covers, and its \`lines\` that match, each as \`line: text\`, so \`readDocs\` can read on from there with \`fromLine\`.`,
    parameters: searchParameters,
    prepareArguments: (args) => {
      const input = searchInputSchema.safeParse(args);
      if (!input.success) {
        throw new Error(
          "searchDocs takes one field, `query`: what to look for, at most 200 characters."
        );
      }
      return input.data;
    },
    executionMode: "parallel",
    execute: async ({ query }) => {
      const index = await docsIndex(assets);
      const { hits } = await search<typeof index, DocsPage>(index, {
        term: query,
        properties: ["title", "description", "content"],
        boost: { title: 3, description: 2 },
        limit: maxHits,
      });
      const found = await Promise.all(
        hits.map(async ({ document: page }) => ({
          path: page.route,
          title: page.title,
          excerpt: excerptOf(page),
          lines: await linesOf(assets, page.route, query),
        }))
      );
      const text =
        found.length === 0
          ? "No page of the docs matches. Try other words, or read the API reference's index (`/reference`)."
          : JSON.stringify(found);
      return { output: [{ type: "text" as const, text }] };
    },
  });

const readParameters = obj({
  path: str({
    minLength: 1,
    maxLength: 200,
    description:
      "The page, by its path in the docs or a link to it as the docs write it: `/reference/server`, `/guides/data`, `/docs/reference/server.md#query`.",
  }),
  fromLine: opt(int({ minimum: 1 })),
  toLine: opt(int({ minimum: 1 })),
});

const readInputSchema = z.strictObject({
  path: z.string().min(1).max(200),
  fromLine: z.number().int().min(1).optional(),
  toLine: z.number().int().min(1).optional(),
});

/** Reads one page of the docs, as its Markdown. */
export const readDocs = (assets: Fetcher) =>
  defineTool({
    name: "readDocs",
    // The model's own: a script never calls it.
    callers: ["model"],
    outputLimits: resultLimits,
    description:
      "Reads one page of Grasp's docs as Markdown: all of it, or the lines `fromLine` to `toLine` (from 1). A long page is cut, and then ends with a note of the lines shown and where to read on.",
    parameters: readParameters,
    prepareArguments: (args) => {
      const input = readInputSchema.safeParse(args);
      if (!input.success) {
        throw new Error(
          "readDocs takes `path`, a page's path in the docs, and optionally `fromLine` and `toLine`, whole numbers from 1."
        );
      }
      return input.data;
    },
    executionMode: "parallel",
    execute: async ({ path, fromLine, toLine }) => {
      const pages = await docsPages(assets);
      // Only a page the docs list, by its own file: never another of core's
      // static files.
      const route = docsRoute(path);
      const page = pages.find((listed) => listed.route === route);
      if (page === undefined) {
        throw new Error(
          `No page ${path} in the docs. Their pages: ${pages
            .map((listed) => listed.route)
            .toSorted()
            .join(", ")}.`
        );
      }
      return {
        output: [
          {
            type: "text" as const,
            text: fileLines(
              await markdownOf(assets, page.route),
              fromLine,
              toLine
            ),
          },
        ],
      };
    },
  });
