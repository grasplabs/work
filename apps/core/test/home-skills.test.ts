import type { Authority } from "@grasp-os/shared/permissions";
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vite-plus/test";

import { addOwnSkill } from "../src/brain-next.ts";
import {
  readSkillFor,
  selectSkillsFor,
  skillsFor,
} from "../src/brain-skills.ts";
import type { HeldNow } from "../src/brain-skills.ts";
import {
  readRoutedSpokes,
  resolveHomeSkillsForPerson,
} from "../src/home-skills-resolve.ts";
import releaseSkills from "../src/release-skills.ts";
import {
  approveShare,
  saveOwnSkill,
  shareOwnSkill,
} from "../src/skill-shares.ts";
import { actingFor } from "./contexts.ts";
import { person } from "./sealed-apps.ts";
import { outcome, unique } from "./sign-in.ts";
import { holding, holdsNothing, storeSkill } from "./stored-skills.ts";
import { newTeam } from "./teams.ts";

// Home's suite in the Brain, from its threat model: a skill for Home alone
// reaches a chat, an App or a workflow, and answers it in Home's shape; a
// spoke reaches someone who can't use its connection; a company's own
// skill or policy is left out of Home because of its name; a team's or a
// person's adaptation reaches anyone else; a skill whose Home declaration
// can't be read is written, then read as one that says nothing. Core's
// tests ship fixture skills as Grasp's (#shipped-skills), so here the
// release's Home skills are the company's, as a company that adapted all
// three would have them: the listing decides the same way whichever scope
// each comes from (brain-skills.test.ts).

/** The release's Home skill `name`. */
const released = (name: string): string => {
  const skill = releaseSkills.find((each) => each.name === name);
  if (skill === undefined) {
    throw new Error(`The release ships no ${name}`);
  }
  return skill.text;
};

/** A skill named `name`, with `frontmatter` added. */
const skillText = (name: string, frontmatter: string, body: string) =>
  `---\nname: ${name}\ndescription: Helps with ${name}.\n${frontmatter}---\n\n${body}\n`;

const word = unique()
  .toLowerCase()
  .replaceAll(/[^a-z0-9]/gu, "");

/** A company policy every Home prompt holds, not named for Home. */
const policy = `pricing-approvals-${word}`;

/** A company skill not named for Home, which Home may route a card to. */
const spoke = `support-escalation-${word}`;

/** A member, and Home or a chat acting for them. */
const member = async () => {
  const identity = await person("user");
  const by: Authority = actingFor(
    { type: "agent", agentId: `agent-${unique()}` },
    identity.userId
  );
  return { identity, by };
};

/** What of a suite a test compares: names, and the hub's texts. */
const shapeOf = async (by: Authority, held: HeldNow = holdsNothing) => {
  const suite = await resolveHomeSkillsForPerson(env, by, held);
  const ours = new Set(["home-attio", spoke]);
  return {
    triage: suite.triageSkill?.text,
    draft: suite.draftSkill?.text,
    policies: suite.mandatoryPolicies.map(({ card, text }) => [
      card.name,
      text.includes("Never quote a price"),
    ]),
    spokes: suite.availableSpokes
      .map(({ card }) => card.name)
      .filter((name) => ours.has(name)),
  };
};

describe("Home's skills for a person", { timeout: 60_000 }, () => {
  // The release's Home skills as the company's, and two of its own.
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
    await storeSkill(
      "company",
      spoke,
      skillText(spoke, "", "Escalate to the support lead.")
    );
  });

  it("are in the Brain's format, each accepted as a skill of its own name", async () => {
    const { identity } = await member();
    const written = await Promise.all(
      releaseSkills.map(
        async ({ text }) =>
          await addOwnSkill(env, identity.userId, {
            change: crypto.randomUUID(),
            text,
          })
      )
    );

    expect(written.map(({ name }) => name)).toStrictEqual(
      releaseSkills.map(({ name }) => name)
    );
  });

  it("give someone with Attio the hub, the company's policy whatever its name, and every spoke", async () => {
    const { by } = await member();

    await expect(
      shapeOf(by, holding({ connections: ["attio"] }))
    ).resolves.toStrictEqual({
      triage: released("home-triage"),
      draft: released("home-draft"),
      policies: [[policy, true]],
      spokes: ["home-attio", spoke],
    });
  });

  it("leave the Attio spoke out for someone without Attio, as if it weren't there", async () => {
    const { by } = await member();

    await expect(shapeOf(by)).resolves.toStrictEqual({
      triage: released("home-triage"),
      draft: released("home-draft"),
      policies: [[policy, true]],
      spokes: [spoke],
    });
  });

  it("read a routed spoke whole for its draft", async () => {
    const { by } = await member();
    const held = holding({ connections: ["attio"] });
    const suite = await resolveHomeSkillsForPerson(env, by, held);
    const routed = suite.availableSpokes.filter(
      ({ card }) => card.name === "home-attio"
    );

    const read = await readRoutedSpokes(env, by, held, routed);

    expect(read.map(({ text }) => text)).toStrictEqual([
      released("home-attio"),
    ]);
  });

  it("are never listed, selected or read for a chat, an App or a workflow, while the company's own skills are", async () => {
    const { by } = await member();
    const held = holding({ connections: ["attio"] });
    const listed = await skillsFor(env, by, "person", held);
    const selected = await selectSkillsFor(env, by, "person", held, {
      task: "Draft a reply and triage my mail for Home",
    });
    const read = await outcome(
      readSkillFor(env, by, "person", held, {
        skill: { scope: "company", name: "home-draft", version: 1 },
      })
    );

    expect({
      listed: listed
        .map(({ name }) => name)
        .filter((name) => name.startsWith("home-") || name === spoke),
      selected: selected
        .map(({ name }) => name)
        .filter((name) => name.startsWith("home-")),
      read,
    }).toStrictEqual({
      listed: [spoke],
      selected: [],
      read: "skills.not_found",
    });
  });

  it("put a team's adapted draft in the company's place for its members, and a person's own over both, each for them alone", async () => {
    const admin = await person("admin");
    const ada = await member();
    const uma = await member();
    const cy = await member();
    const bob = await member();
    const team = await newTeam(
      ada.identity.userId,
      uma.identity.userId,
      cy.identity.userId
    );
    const teams = skillText(
      "home-draft",
      "home:\n  only: true\n",
      "Draft every reply the team's way."
    );
    const saved = await saveOwnSkill(env, ada.identity, teams);
    const share = await shareOwnSkill(
      env,
      ada.identity,
      "home-draft",
      saved.version,
      { team }
    );
    await approveShare(env, admin, share.id);
    const umas = skillText(
      "home-draft",
      "home:\n  only: true\n",
      "Draft every reply in three lines, signed Uma."
    );
    await addOwnSkill(env, uma.identity.userId, {
      change: crypto.randomUUID(),
      text: umas,
    });

    const forAda = await shapeOf(ada.by);
    const forUma = await shapeOf(uma.by);
    const forCy = await shapeOf(cy.by);
    const forBob = await shapeOf(bob.by);

    expect({
      ada: forAda.draft,
      uma: forUma.draft,
      cy: forCy.draft,
      bob: forBob.draft,
    }).toStrictEqual({
      ada: teams,
      uma: umas,
      cy: teams,
      bob: released("home-draft"),
    });
  });

  it("refuse to write a skill whose Home declaration can't be read", async () => {
    const { identity } = await member();
    const write = async (frontmatter: string) =>
      await outcome(
        addOwnSkill(env, identity.userId, {
          change: crypto.randomUUID(),
          text: skillText("home-spoke", frontmatter, "Look it up."),
        })
      );

    expect({
      unknownKey: await write("home:\n  sendTools: [mail.send]\n"),
      badTool: await write('home:\n  readTools: ["not a tool"]\n'),
      fine: await write("home:\n  readTools: [CRM_SEARCH]\n"),
    }).toStrictEqual({
      unknownKey: "skills.invalid",
      badTool: "skills.invalid",
      fine: "ok",
    });
  });
});
