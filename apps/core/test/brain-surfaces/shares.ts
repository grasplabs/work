import type { Identity } from "@grasp-os/shared/rpc";
import { env } from "cloudflare:workers";

import * as coreBrain from "../../src/brain/index.ts";
import * as skillShares from "../../src/skills/shares.ts";
import { markedText } from "./asked.ts";
import { sessionOf, answer, stranger } from "./probe.ts";
import type { Probe } from "./probe.ts";
import { pairedOverSkills, pairedOverTeamSkills } from "./skill-pairs.ts";

// Probes of core's skills/shares.ts.

/** A `SKILL.md` named `name`, holding no marker. */
const plainSkillText = (name: string): string =>
  `---\nname: ${name}\ndescription: A probe.\n---\nSteps.`;

/** `personId` signed in as one of the organization's admins. */
const adminSessionOf = (personId: string): Identity => ({
  ...sessionOf(personId),
  role: "admin",
});

/** A new skill of `personId`'s own, holding no marker: its name. */
const plainOwnSkill = async (personId: string): Promise<string> => {
  const { name } = await skillShares.saveOwnSkill(
    env,
    sessionOf(personId),
    plainSkillText(`probe-${crypto.randomUUID()}`)
  );
  return name;
};

/** A share of a new skill of `personId`'s own with the company, holding no marker: its ID. */
const plainShare = async (personId: string): Promise<string> => {
  const { id } = await skillShares.shareOwnSkill(
    env,
    sessionOf(personId),
    await plainOwnSkill(personId),
    1,
    "company"
  );
  return id;
};

/** Each export of core's skills/shares.ts. */
type ShareMember = keyof typeof skillShares;

/**
 * Writing and sharing skills (skills/shares.ts), as the signed-in reader,
 * who is no admin: someone else's own skills answer as ones no one wrote,
 * shares wait on admins alone, and what is written lands in the reader's
 * own store only. Nothing here writes a marker anywhere the reader reads.
 */
export const shareProbes = {
  skillsOverview: async ({ personId }) => [
    await answer(
      "the reader's skills and shares",
      async () => await skillShares.skillsOverview(env, sessionOf(personId))
    ),
    await answer(
      "as someone who isn't a member",
      async () => await skillShares.skillsOverview(env, sessionOf(stranger()))
    ),
  ],
  readSkill: async ({ personId, markers, hiddenSkills }) => [
    await answer(
      "the reader's own",
      async () =>
        await skillShares.readSkill(
          env,
          sessionOf(personId),
          "own",
          await plainOwnSkill(personId)
        )
    ),
    await answer(
      "a company skill of the markers",
      async () =>
        await skillShares.readSkill(
          env,
          sessionOf(personId),
          "company",
          markers.join("-")
        )
    ),
    await answer(
      "a scope of the markers",
      async () =>
        await skillShares.readSkill(
          env,
          sessionOf(personId),
          markers.join(""),
          "unwritten"
        )
    ),
    ...(await pairedOverSkills(
      hiddenSkills,
      async (name) =>
        await skillShares.readSkill(env, sessionOf(personId), "own", name)
    )),
  ],
  saveOwnSkill: async ({ personId, markers }) => {
    const text = markedText(markers);
    return [
      await answer(
        "a skill of the reader's own",
        async () =>
          await skillShares.saveOwnSkill(
            env,
            sessionOf(personId),
            plainSkillText(`probe-${crypto.randomUUID()}`)
          )
      ),
      await answer(
        "text with no card",
        async () =>
          await skillShares.saveOwnSkill(env, sessionOf(personId), text)
      ),
      await answer(
        "not text",
        async () =>
          await skillShares.saveOwnSkill(env, sessionOf(personId), markers)
      ),
      await answer(
        "as someone who isn't a member",
        async () =>
          await skillShares.saveOwnSkill(
            env,
            sessionOf(stranger()),
            plainSkillText("unwritten")
          )
      ),
    ];
  },
  removeOwnSkill: async ({ personId, markers, hiddenSkills }) => [
    await answer("a skill never written", async () => {
      await skillShares.removeOwnSkill(env, sessionOf(personId), "unwritten");
    }),
    await answer("a name of the markers", async () => {
      await skillShares.removeOwnSkill(
        env,
        sessionOf(personId),
        markers.join(" ")
      );
    }),
    ...(await pairedOverSkills(hiddenSkills, async (name) => {
      await skillShares.removeOwnSkill(env, sessionOf(personId), name);
      return await skillShares.skillsOverview(env, sessionOf(personId));
    })),
  ],
  // A team the reader isn't in is refused as one that doesn't exist: one
  // asked of as each hidden team skill's team, then a team no one made.
  shareOwnSkill: async ({
    personId,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => [
    await answer(
      "the reader's own",
      async () =>
        await skillShares.shareOwnSkill(
          env,
          sessionOf(personId),
          await plainOwnSkill(personId),
          1,
          "company"
        )
    ),
    await answer(
      "a name of the markers",
      async () =>
        await skillShares.shareOwnSkill(
          env,
          sessionOf(personId),
          markers.join(" "),
          1,
          "company"
        )
    ),
    await answer(
      "an audience of the markers",
      async () =>
        await skillShares.shareOwnSkill(
          env,
          sessionOf(personId),
          await plainOwnSkill(personId),
          1,
          markers
        )
    ),
    ...(await pairedOverSkills(
      hiddenSkills,
      async (name) =>
        await skillShares.shareOwnSkill(
          env,
          sessionOf(personId),
          name,
          1,
          "company"
        )
    )),
    // Each hidden team skill's team, paired with a team no one made.
    ...(await pairedOverSkills(
      hiddenTeamSkills?.map(({ team }) => team),
      async (team) =>
        await skillShares.shareOwnSkill(
          env,
          sessionOf(personId),
          await plainOwnSkill(personId),
          1,
          { team }
        ),
      "a team the reader isn't in"
    )),
  ],
  // Deciding is an admin's: the reader is refused, for a share there is
  // and one there isn't alike; as an admin, the reader's own share holding
  // no marker is approved.
  approveShare: async ({ personId, markers }) => [
    await answer(
      "the reader's page after",
      async () => await skillShares.skillsOverview(env, sessionOf(personId))
    ),
    await answer(
      "the reader's share",
      async () =>
        await skillShares.approveShare(
          env,
          sessionOf(personId),
          await plainShare(personId)
        )
    ),
    await answer(
      "a share of the markers",
      async () =>
        await skillShares.approveShare(
          env,
          adminSessionOf(personId),
          markers.join("")
        )
    ),
    await answer(
      "the reader's share, as an admin",
      async () =>
        await skillShares.approveShare(
          env,
          adminSessionOf(personId),
          await plainShare(personId)
        )
    ),
  ],
  // Only one of the organization's admins decides, checked in the
  // decision's own statement: the readers here aren't, so each decline is
  // refused, and their page after says so.
  declineShare: async ({ personId, markers }) => [
    await answer(
      "the reader's page after",
      async () => await skillShares.skillsOverview(env, sessionOf(personId))
    ),
    await answer(
      "a share of the markers",
      async () =>
        await skillShares.declineShare(
          env,
          adminSessionOf(personId),
          markers.join("")
        )
    ),
    await answer(
      "the reader's share, as an admin",
      async () =>
        await skillShares.declineShare(
          env,
          adminSessionOf(personId),
          await plainShare(personId)
        )
    ),
  ],
  retireSkill: async ({
    personId,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => [
    await answer(
      "the reader's page after",
      async () => await skillShares.skillsOverview(env, sessionOf(personId))
    ),
    await answer("a company skill holding no marker, as an admin", async () => {
      const approved = await skillShares.approveShare(
        env,
        adminSessionOf(personId),
        await plainShare(personId)
      );
      await skillShares.retireSkill(
        env,
        adminSessionOf(personId),
        approved.name,
        "company"
      );
      return approved;
    }),
    await answer("a name of the markers", async () => {
      await skillShares.retireSkill(
        env,
        adminSessionOf(personId),
        markers.join("-"),
        "company"
      );
    }),
    await answer("an audience of the markers", async () => {
      await skillShares.retireSkill(
        env,
        adminSessionOf(personId),
        "unwritten",
        markers
      );
    }),
    ...(await pairedOverSkills(hiddenSkills, async (name) => {
      await skillShares.retireSkill(
        env,
        adminSessionOf(personId),
        name,
        "company"
      );
    })),
    // The reader, no admin, retiring a team's skill they aren't in: refused
    // as one no one wrote.
    ...(await pairedOverTeamSkills(hiddenTeamSkills, async (team, name) => {
      await skillShares.retireSkill(env, sessionOf(personId), name, { team });
    })),
  ],
  // It answers statements for a batch, never run here: what it answers
  // is how many, and what it records first is the store's version alone.
  // The reconciler writes only what a recorded decision says: a name with
  // none, the markers' or someone's own skill's, is left as it is, and
  // answers nothing.
  reconcileSkill: async ({
    personId,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => [
    await answer("a name with no decision", async () => {
      await skillShares.reconcileSkill(env, {
        audience: { kind: "company" },
        name: "undecided",
      });
    }),
    await answer("a name of the markers", async () => {
      await skillShares.reconcileSkill(env, {
        audience: { kind: "company" },
        name: markers.join("-"),
      });
    }),
    ...(await pairedOverSkills(hiddenSkills, async (name) => {
      await skillShares.reconcileSkill(env, {
        audience: { kind: "company" },
        name,
      });
      return await coreBrain.listSkillsAs(env, personId, new Set<string>(), {
        reach: "person",
      });
    })),
    // A team's skill the reader isn't in, reconciled: what the reader is
    // given after is what they were given before.
    ...(await pairedOverTeamSkills(hiddenTeamSkills, async (team, name) => {
      await skillShares.reconcileSkill(env, {
        audience: { kind: "team", team },
        name,
      });
      return await coreBrain.listSkillsAs(env, personId, new Set<string>(), {
        reach: "person",
      });
    })),
  ],
  reconcileSkills: async ({ personId }) => [
    await answer("every name with a decision on its way", async () => {
      await skillShares.reconcileSkills(env);
      return await coreBrain.listSkillsAs(env, personId, new Set<string>(), {
        reach: "person",
      });
    }),
  ],
  waitingShares: async ({ personId }) => [
    await answer(
      "what waits on the reader",
      async () => await skillShares.waitingShares(env, sessionOf(personId))
    ),
  ],
} satisfies Record<ShareMember, Probe>;
