import { skillBodyOf, skillCardOf } from "@grasp-os/brain-next/skills";
import { isNeverTool } from "@grasp-os/runtime/connector";
import { describe, expect, it } from "vite-plus/test";

import { ownSkillTextOf } from "../src/brain-next.ts";
import releaseSkills from "../src/release-skills.ts";
import { skillNeedsOf } from "../src/skill-needs.ts";
import { recordedTools } from "./fixtures/connector-tools.ts";

// The skills this release ships (src/release-skills.ts), which core's
// other tests don't see: they ship fixtures of their own as
// `#shipped-skills`. What can go wrong before the install does: a skill
// the Brain refuses (src/brain-skills.ts installs the rest and audits it,
// but nobody gets it); a skill that sends the agent to a tool its
// connection's server doesn't list, or to one Grasp never runs; a skill
// that names a connector's tools but doesn't require its connection, so
// it reaches people who have none. That a skill needing a connection and
// its tools reaches only those who may use them is skill-needs.test.ts's.

/** The names of the skills this release ships, which name skills, not tools. */
const shippedNames: ReadonlySet<string> = new Set(
  releaseSkills.map(({ name }) => name)
);

/**
 * Every word of `text` shaped as one of a recorded server's tools: led by
 * its prefix (`notion-`), on word boundaries, wherever it stands (code,
 * prose, quotes), but a shipped skill's name.
 */
const toolsNamedIn = (text: string, prefix: string): string[] => {
  // A prefix is lower-case letters, digits and hyphens (connector-tools.ts),
  // none of which a pattern reads as more than itself.
  const shaped = new RegExp(
    `(?<![\\w-])${prefix}[a-z0-9]+(?:-[a-z0-9]+)*`,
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

  it("name a recorded server's tools only where they require its connection, only tools it lists, and none Grasp never runs", () => {
    const named = releaseSkills.map(({ name, text }) => {
      const needs = skillNeedsOf(text);
      const required = needs?.connections ?? [];
      const toolsOf = Object.entries(recordedTools).map(
        ([provider, recorded]) => ({
          provider,
          recorded,
          tools: [
            ...new Set([
              ...toolsNamedIn(skillBodyOf(text), recorded.prefix),
              ...(needs?.tools ?? []).filter((tool) =>
                tool.startsWith(recorded.prefix)
              ),
            ]),
          ],
        })
      );
      const all = toolsOf.flatMap(({ tools }) => tools);
      // With every connection it requires recorded, each tool it requires
      // is one of theirs, however it is spelled. An unrecorded one's tools
      // can't be told from a misspelling, nor can a tool required with no
      // connection, which may be any.
      const listed = new Set(
        required.flatMap((provider) => recordedTools[provider]?.tools ?? [])
      );
      const misspelled =
        required.length > 0 &&
        required.every((provider) => Object.hasOwn(recordedTools, provider))
          ? (needs?.tools ?? []).filter((tool) => !listed.has(tool))
          : [];
      return {
        name,
        // A server's tools with no need of its connection.
        unrequired: toolsOf.flatMap(({ provider, tools }) =>
          tools.length > 0 && !required.includes(provider) ? [provider] : []
        ),
        // A recorded server's connection needed, none of its tools named.
        namesNone: toolsOf.flatMap(({ provider, tools }) =>
          tools.length === 0 && required.includes(provider) ? [provider] : []
        ),
        unlisted: toolsOf.flatMap(({ recorded, tools }) =>
          tools.filter((tool) => !recorded.tools.includes(tool))
        ),
        misspelled,
        // What it requires counts too, of whatever server.
        never: [...new Set([...all, ...(needs?.tools ?? [])])].filter((tool) =>
          isNeverTool(tool, false)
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
