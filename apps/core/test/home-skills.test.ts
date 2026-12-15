import type { Authority } from "@grasp-os/shared/permissions";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { addOwnSkill } from "../src/brain-next.ts";
import { resolveHomeSkillsForPerson } from "../src/home-skills-resolve.ts";
import releaseSkills from "../src/release-skills.ts";
import { actingFor } from "./contexts.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInWithRole, unique } from "./sign-in.ts";
import { holding, holdsNothing, storeSkill } from "./stored-skills.ts";

// Home's suite in the Brain, from its threat model: a spoke reaches
// someone who can't use its connection; a person's own adaptation reaches
// anyone else; a company's policy is left out of a prompt; a skill whose
// Home declaration can't be read is written, then read as one that says
// nothing. Core's tests ship fixture skills as Grasp's (#shipped-skills),
// so here the release's Home skills are the company's, as a company that
// adapted all three would have them: the listing decides the same way
// whichever scope each comes from (brain-skills.test.ts).

const idp = mockIdp();

/** Signing people in can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** The release's Home skill `name`. */
const released = (name: string): string => {
  const skill = releaseSkills.find((each) => each.name === name);
  if (skill === undefined) {
    throw new Error(`The release ships no ${name}`);
  }
  return skill.text;
};

/** A Home skill named `name`, with `frontmatter` added. */
const skillText = (name: string, frontmatter: string, body: string) =>
  `---\nname: ${name}\ndescription: Home's ${name}.\n${frontmatter}---\n\n${body}\n`;

/** A company policy every Home prompt holds. */
const policy = `home-policy-${unique().toLowerCase()}`;

/** Home acting for a new member. */
const member = async (): Promise<{ userId: string; by: Authority }> => {
  const { userId } = await signedInWithRole(idp, "user");
  return {
    userId,
    by: actingFor({ type: "agent", agentId: `agent-${unique()}` }, userId),
  };
};

/** What of a suite a test compares: names, and the hub's texts. */
const shapeOf = async (by: Authority, held = holdsNothing) => {
  const suite = await resolveHomeSkillsForPerson(env, by, held);
  return {
    triage: suite.triageSkill?.text,
    draft: suite.draftSkill?.text,
    policies: suite.mandatoryPolicies
      .map(({ card }) => card.name)
      .filter((name) => name === policy),
    spokes: suite.availableSpokes.map(({ card }) => card.name),
  };
};

describe("Home's skills for a person", setUpTime, () => {
  // The release's Home skills as the company's, and a policy of its own.
  beforeAll(async () => {
    for (const { name, text } of releaseSkills) {
      // oxlint-disable-next-line no-await-in-loop -- a few, one at a time
      await storeSkill("company", name, text);
    }
    await storeSkill(
      "company",
      policy,
      skillText(
        policy,
        "home:\n  alwaysInclude: true\n",
        "Never quote a price."
      )
    );
  });

  it("are in the Brain's format, each accepted as a skill of its own name", async () => {
    const { userId } = await member();
    const written = await Promise.all(
      releaseSkills.map(
        async ({ text }) =>
          await addOwnSkill(env, userId, { change: crypto.randomUUID(), text })
      )
    );

    expect(written.map(({ name }) => name)).toStrictEqual(
      releaseSkills.map(({ name }) => name)
    );
  });

  it("give someone with Attio the hub, the Attio spoke and the company's policy", async () => {
    const { by } = await member();

    await expect(
      shapeOf(by, holding({ connections: ["attio"] }))
    ).resolves.toStrictEqual({
      triage: released("home-triage"),
      draft: released("home-draft"),
      policies: [policy],
      spokes: ["home-attio"],
    });
  });

  it("leave the Attio spoke out for someone without Attio, as if it weren't there", async () => {
    const { by } = await member();

    await expect(shapeOf(by)).resolves.toStrictEqual({
      triage: released("home-triage"),
      draft: released("home-draft"),
      policies: [policy],
      spokes: [],
    });
  });

  it("put a person's own adapted draft in the company's place, for them alone", async () => {
    const ada = await member();
    const uma = await member();
    const own = skillText(
      "home-draft",
      "",
      "Draft every reply in three lines, signed Ada."
    );
    await addOwnSkill(env, ada.userId, {
      change: crypto.randomUUID(),
      text: own,
    });

    const forAda = await shapeOf(ada.by);
    const forUma = await shapeOf(uma.by);

    expect({ ada: forAda.draft, uma: forUma.draft }).toStrictEqual({
      ada: own,
      uma: released("home-draft"),
    });
  });

  it("refuse to write a skill whose Home declaration can't be read", async () => {
    const { userId } = await member();
    const write = async (frontmatter: string) =>
      await outcome(
        addOwnSkill(env, userId, {
          change: crypto.randomUUID(),
          text: skillText("home-spoke", frontmatter, "Look it up."),
        })
      );

    expect({
      unknownKey: await write("home:\n  sendTools: [mail.send]\n"),
      badTool: await write('home:\n  readTools: ["not a tool"]\n'),
      fine: await write("home:\n  readTools: [crm.search]\n"),
    }).toStrictEqual({
      unknownKey: "skills.invalid",
      badTool: "skills.invalid",
      fine: "ok",
    });
  });
});
