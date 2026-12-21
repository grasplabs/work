import { skillNeedsOf } from "@grasp-os/brain/skill-needs";
import { skillBodyOf, skillCardOf } from "@grasp-os/brain/skills";
import { isNeverTool } from "@grasp-os/runtime/connector";
import { describe, expect, it } from "vite-plus/test";

import { ownSkillTextOf } from "../src/brain/index.ts";
import releaseSkills from "../src/release-skills.ts";
import { servedTools } from "./fixtures/connector-tools.ts";
import type { ServedTools } from "./fixtures/connector-tools.ts";

// The skills this release ships (src/release-skills.ts), which core's
// other tests don't see: they ship fixtures of their own as
// `#shipped-skills`. What can go wrong before the install does: a skill
// the Brain refuses (src/brain/skill-selection.ts installs the rest and audits it,
// but nobody gets it); a skill that sends the agent to a tool its
// connection doesn't serve, or to one Grasp never runs; a skill
// that names a connector's tools but doesn't require its connection, so
// it reaches people who have none. That a skill needing a connection and
// its tools reaches only those who may use them is skill-needs.test.ts's.

/** The names of the skills this release ships, which name skills, not tools. */
const shippedNames: ReadonlySet<string> = new Set(
  releaseSkills.map(({ name }) => name)
);

/** `word` as a pattern: a dot alone is more to one than itself. */
const literal = (word: string): string => word.replaceAll(".", "[.]");

/**
 * Every name a skill may call one of a connector's tools by: those it
 * serves and those its address leaves out.
 */
const namesOf = ({ tools, unserved = [] }: ServedTools): readonly string[] => [
  ...tools,
  ...unserved,
];

/**
 * Every word of `text` shaped as one of a connector's tools, on word
 * boundaries, wherever it stands (code, prose, quotes), but a shipped
 * skill's name: led by one of its prefixes (`notion-`, `drive.`), or,
 * where it has none, one of its tools' whole names, which only a skill
 * requiring its connection is read for (`requires`), as another
 * connector may have a tool of the same name.
 */
const toolsNamedIn = (
  text: string,
  served: ServedTools,
  requires: boolean
): string[] => {
  if (served.prefixes.length === 0 && !requires) {
    return [];
  }
  // A prefix and a name are letters, digits, hyphens, dots and
  // underscores (connector-tools.ts). A whole name ends where no word
  // goes on: a dot that ends a sentence does.
  const shaped =
    served.prefixes.length > 0
      ? new RegExp(
          `(?<![\\w.-])(?:${served.prefixes.map(literal).join("|")})[A-Za-z0-9_]+(?:[.-][A-Za-z0-9_]+)*`,
          "gu"
        )
      : new RegExp(
          `(?<![\\w.-])(?:${namesOf(served).map(literal).join("|")})(?![\\w-]|[.]\\w)`,
          "gu"
        );
  return [
    ...new Set(
      [...text.matchAll(shaped)]
        .map(([word]) => word)
        .filter((word) => !shippedNames.has(word))
    ),
  ];
};

/** Whether `tool` is one of `served`'s, by its prefix or its whole name. */
const isToolOf = (
  tool: string,
  served: ServedTools,
  requires: boolean
): boolean =>
  served.prefixes.length > 0
    ? served.prefixes.some((prefix) => tool.startsWith(prefix))
    : requires && namesOf(served).includes(tool);

const sentence = /^[^.!?…]+\.$/u;
const routing = /\buse\s+(?:when|for|to)\b/iu;
const whitespace = /\s+/u;

describe("the skills this release ships", () => {
  it.each(releaseSkills)(
    "$name describes its job in one short sentence",
    ({ text }) => {
      const description = skillCardOf(text)?.description ?? "";
      expect(description).toMatch(sentence);
      expect(description.length).toBeLessThanOrEqual(65);
      expect(description.split(whitespace).length).toBeLessThanOrEqual(9);
      expect(description).not.toMatch(routing);
    }
  );

  it("are each one the Brain takes: in the format and an instruction file's length, named by its folder, with needs it can read", () => {
    expect(
      releaseSkills.map(({ name, text }) => ({
        name,
        // Throws for text the Brain refuses: not the format, over an
        // instruction file's length, or needs it can't read.
        taken: ownSkillTextOf(text) === text,
        named: skillCardOf(text)?.name,
      }))
    ).toStrictEqual(
      releaseSkills.map(({ name }) => ({ name, taken: true, named: name }))
    );
  });

  it("name a connector's tools only where they require its connection, only tools it serves, and none Grasp never runs", () => {
    const named = releaseSkills.map(({ name, text }) => {
      const needs = skillNeedsOf(text);
      const required = needs?.connections ?? [];
      const toolsOf = Object.entries(servedTools).map(([provider, served]) => ({
        provider,
        served,
        tools: [
          ...new Set([
            ...toolsNamedIn(
              skillBodyOf(text),
              served,
              required.includes(provider)
            ),
            ...(needs?.tools ?? []).filter((tool) =>
              isToolOf(tool, served, required.includes(provider))
            ),
          ]),
        ],
      }));
      const all = toolsOf.flatMap(({ tools }) => tools);
      // With the tools of every connection it requires known, each tool it
      // requires is one of theirs, however it is spelled. An unknown one's
      // tools can't be told from a misspelling, nor can a tool required with no
      // connection, which may be any.
      const listed = new Set(
        required.flatMap((provider) => servedTools[provider]?.tools ?? [])
      );
      const misspelled =
        required.length > 0 &&
        required.every((provider) => Object.hasOwn(servedTools, provider))
          ? (needs?.tools ?? []).filter((tool) => !listed.has(tool))
          : [];
      return {
        name,
        // A connector's tools with no need of its connection.
        unrequired: toolsOf.flatMap(({ provider, tools }) =>
          tools.length > 0 && !required.includes(provider) ? [provider] : []
        ),
        // A known connector's connection needed, none of its tools named.
        namesNone: toolsOf.flatMap(({ provider, tools }) =>
          tools.length === 0 && required.includes(provider) ? [provider] : []
        ),
        unlisted: toolsOf.flatMap(({ served, tools }) =>
          tools.filter((tool) => !served.tools.includes(tool))
        ),
        misspelled,
        // What it requires counts too, of whatever server.
        never: [...new Set([...all, ...(needs?.tools ?? [])])].filter((tool) =>
          isNeverTool(tool)
        ),
      };
    });

    expect(named).toStrictEqual(
      releaseSkills.map(({ name }) => ({
        name,
        unrequired: [],
        namesNone: [],
        unlisted: [],
        misspelled: [],
        never: [],
      }))
    );
  });
});
