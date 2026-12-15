import { skillCardOf } from "@grasp-os/brain-next/skills";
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
// connection's server doesn't list, or to one Grasp never runs. That a
// skill needing a connection reaches only those who hold one is
// skill-needs.test.ts's.

/**
 * The tools `text` names of a server whose tool names start with
 * `prefix`: in backticks, or as the `action` of a call.
 */
const toolsNamedIn = (text: string, prefix: string): string[] => [
  ...new Set(
    [...text.matchAll(/`(?<inline>[^`\s]+)`|action: "(?<action>[^"]+)"/gu)]
      .map(({ groups }) => groups?.inline ?? groups?.action ?? "")
      .filter((name) => name.startsWith(prefix))
  ),
];

describe("the skills this release ships", () => {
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
      releaseSkills.map(({ name }) => ({
        name,
        taken: true,
        named: name,
      }))
    );
  });

  it("name only tools the server of the connection they need lists, as recorded, and none Grasp never runs", () => {
    const named = releaseSkills.flatMap(({ name, text }) =>
      (skillNeedsOf(text)?.connections ?? []).map((provider) => {
        const recorded = recordedTools[provider];
        const tools =
          recorded === undefined ? [] : toolsNamedIn(text, recorded.prefix);
        return {
          name,
          provider,
          recorded: recorded !== undefined,
          namesSome: tools.length > 0,
          unlisted: tools.filter(
            (tool) => recorded?.tools.includes(tool) !== true
          ),
          never: tools.filter((tool) => isNeverTool(tool)),
        };
      })
    );

    expect(named).toStrictEqual(
      named.map(({ name, provider }) => ({
        name,
        provider,
        recorded: true,
        namesSome: true,
        unlisted: [],
        never: [],
      }))
    );
  });
});
