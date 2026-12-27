import { env } from "cloudflare:workers";

import * as brainSkills from "../../src/brain/skill-selection.ts";
import { withFixedMeaning } from "../question-embedder.ts";
import { holding, holdsNothing } from "../stored-skills.ts";
import { markedText, twinOf } from "./asked.ts";
import { answer, stranger, readersAgent, unchecked } from "./probe.ts";
import type { Answer, Probe } from "./probe.ts";
import {
  skillsReach,
  pairedOverSkills,
  pairedOverTeamSkills,
} from "./skill-pairs.ts";

// Probes of core's brain/skill-selection.ts.

/** Each export of core's brain/skill-selection.ts. */
type SkillMember = keyof typeof brainSkills;

/** One probe per export of core's brain/skill-selection.ts. */
export const skillProbes = {
  // The release's own, then skills holding the markers that aren't one:
  // each refused, logged by its place alone.
  installShippedSkills: async ({ markers }) => {
    const text = markedText(markers);
    return [
      await answer(
        "the release's skills",
        async () => await brainSkills.installShippedSkills(env)
      ),
      await answer(
        "marked skills that aren't one",
        async () =>
          await brainSkills.installShippedSkills(env, [
            { name: "unwritten", text },
            { name: markers.join("-"), text },
          ])
      ),
    ];
  },
  connectorSkillsFor: async ({ personId, markers }) => [
    await answer(
      "the reader's connector previews",
      async () => await brainSkills.connectorSkillsFor(env, personId, "notion")
    ),
    await answer(
      "a connector named by the markers",
      async () =>
        await brainSkills.connectorSkillsFor(env, personId, markers.join("-"))
    ),
    await answer(
      "as someone who isn't a member",
      async () =>
        await brainSkills.connectorSkillsFor(env, stranger(), "notion")
    ),
  ],
  chatSkillsFor: async ({ personId, markers }) => [
    await answer(
      "the reader's own chat",
      async () =>
        await brainSkills.chatSkillsFor(
          env,
          readersAgent(personId),
          "person",
          holding({ connections: [...markers], tools: [...markers] })
        )
    ),
    await answer(
      "someone who isn't a member",
      async () =>
        await brainSkills.chatSkillsFor(
          env,
          readersAgent(stranger()),
          "person",
          holdsNothing
        )
    ),
  ],
  skillsFor: async ({ personId, personal, markers }) => [
    await answer(
      "the reader's agent",
      async () =>
        await brainSkills.skillsFor(
          env,
          readersAgent(personId),
          skillsReach(personal),
          holdsNothing
        )
    ),
    await answer(
      "the reader's agent in a chat others share",
      async () =>
        await brainSkills.skillsFor(
          env,
          readersAgent(personId),
          "company",
          holdsNothing
        )
    ),
    await answer(
      "the reader's agent, holding every need the markers name",
      async () =>
        await brainSkills.skillsFor(
          env,
          readersAgent(personId),
          skillsReach(personal),
          holding({ connections: [...markers], tools: [...markers] })
        )
    ),
    await answer(
      "an agent of someone who isn't a member",
      async () =>
        await brainSkills.skillsFor(
          env,
          readersAgent(stranger()),
          skillsReach(personal),
          holdsNothing
        )
    ),
    await answer(
      "no authority",
      async () =>
        await brainSkills.skillsFor(
          env,
          unchecked({ onBehalfOf: personId }),
          skillsReach(personal),
          holdsNothing
        )
    ),
  ],
  // Pure: what a scope may read of skills, the person's own only when it
  // says it is their own attended turn, and no team's where others share.
  skillsReachOf: async () => [
    await answer(
      "a scope that says nothing",
      async () => await Promise.resolve(brainSkills.skillsReachOf({}, false))
    ),
    await answer(
      "their own attended turn",
      async () =>
        await Promise.resolve(
          brainSkills.skillsReachOf({ ownChat: true }, false)
        )
    ),
    await answer(
      "a chat others share",
      async () =>
        await Promise.resolve(
          brainSkills.skillsReachOf({ ownChat: true }, true)
        )
    ),
  ],
  // Marker words and their twins would embed differently. Compare the
  // same semantic query, so only a visible lexical hit can change the order.
  selectSkillsFor: async ({ personId, personal, markers, sharedWord }) => {
    const paired = await withFixedMeaning(env, sharedWord);
    const select = async (
      name: string,
      task: unknown,
      about?: Answer["about"],
      like?: string
    ) =>
      await answer(
        name,
        async () =>
          await brainSkills.selectSkillsFor(
            like === undefined ? env : paired,
            readersAgent(personId),
            skillsReach(personal),
            holdsNothing,
            task
          ),
        about,
        like
      );
    return [
      await select(
        "the markers",
        { task: markers.join(" ") },
        "hidden",
        "the markers"
      ),
      await select(
        "the markers",
        { task: markers.map(twinOf).join(" ") },
        "nothing",
        "the markers"
      ),
      await select(
        "beside the shared word",
        { task: `${sharedWord} ${markers.join(" ")}` },
        "hidden",
        "beside the shared word"
      ),
      await select(
        "beside the shared word",
        { task: `${sharedWord} ${markers.map(twinOf).join(" ")}` },
        "nothing",
        "beside the shared word"
      ),
      await select("an expense, beside the markers", {
        task: `file an expense ${markers.join(" ")}`,
      }),
      await select("not a task", { task: markers }),
      await answer(
        "as someone who isn't a member",
        async () =>
          await brainSkills.selectSkillsFor(
            env,
            readersAgent(stranger()),
            skillsReach(personal),
            holdsNothing,
            { task: markers.join(" ") }
          )
      ),
    ];
  },
  readSkillFor: async ({
    personId,
    personal,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => {
    const reach = skillsReach(personal);
    const read = async (name: string, skill: unknown) =>
      await answer(
        name,
        async () =>
          await brainSkills.readSkillFor(
            env,
            readersAgent(personId),
            reach,
            holdsNothing,
            { skill }
          )
      );
    await brainSkills.installShippedSkills(env);
    const usable = await brainSkills.skillsFor(
      env,
      readersAgent(personId),
      "teams",
      holdsNothing
    );
    const shipped = usable.find(({ scope }) => scope === "grasp");
    return [
      await read("a skill the release ships", shipped),
      await read("a skill never written", {
        scope: "company",
        name: "unwritten",
        version: 1,
      }),
      await read("a name of the markers", {
        scope: "company",
        name: markers.join("-"),
        version: 1,
      }),
      await read("a team of the markers", {
        scope: "team",
        team: markers.join(""),
        name: "unwritten",
        version: 1,
      }),
      await read("a Grasp skill this release doesn't ship", {
        scope: "grasp",
        name: "unwritten",
        version: 1,
      }),
      await read("a version past any", {
        scope: "grasp",
        name: "file-an-expense",
        version: 1_000_000,
      }),
      await answer(
        "as someone who isn't a member",
        async () =>
          await brainSkills.readSkillFor(
            env,
            readersAgent(stranger()),
            reach,
            holdsNothing,
            { skill: { scope: "grasp", name: "file-an-expense", version: 1 } }
          )
      ),
      ...(await pairedOverSkills(
        hiddenSkills,
        async (name) =>
          await brainSkills.readSkillFor(
            env,
            readersAgent(personId),
            reach,
            holdsNothing,
            { skill: { scope: "person", name, version: 1 } }
          )
      )),
      ...(await pairedOverTeamSkills(
        hiddenTeamSkills,
        async (team, name) =>
          await brainSkills.readSkillFor(
            env,
            readersAgent(personId),
            reach,
            holdsNothing,
            { skill: { scope: "team", team, name, version: 1 } }
          )
      )),
    ];
  },
  // Home's own listing: the person's own reach, never anyone else's.
  homeSkillsFor: async ({ personId, markers }) => [
    await answer(
      "the reader's agent",
      async () =>
        await brainSkills.homeSkillsFor(
          env,
          readersAgent(personId),
          holdsNothing
        )
    ),
    await answer(
      "the reader's agent, holding every need the markers name",
      async () =>
        await brainSkills.homeSkillsFor(
          env,
          readersAgent(personId),
          holding({ connections: [...markers], tools: [...markers] })
        )
    ),
    await answer(
      "an agent of someone who isn't a member",
      async () =>
        await brainSkills.homeSkillsFor(
          env,
          readersAgent(stranger()),
          holdsNothing
        )
    ),
    await answer(
      "no authority",
      async () =>
        await brainSkills.homeSkillsFor(
          env,
          unchecked({ onBehalfOf: personId }),
          holdsNothing
        )
    ),
  ],
  readHomeSkillFor: async ({
    personId,
    markers,
    hiddenSkills,
    hiddenTeamSkills,
  }) => {
    const read = async (name: string, skill: unknown) =>
      await answer(
        name,
        async () =>
          await brainSkills.readHomeSkillFor(
            env,
            readersAgent(personId),
            holdsNothing,
            { skill }
          )
      );
    await brainSkills.installShippedSkills(env);
    const usable = await brainSkills.homeSkillsFor(
      env,
      readersAgent(personId),
      holdsNothing
    );
    const shipped = usable.find(({ card }) => card.scope === "grasp")?.card;
    return [
      await read("a skill the release ships", shipped),
      await read("a skill never written", {
        scope: "company",
        name: "unwritten",
        version: 1,
      }),
      await read("a name of the markers", {
        scope: "company",
        name: markers.join("-"),
        version: 1,
      }),
      await read("a team of the markers", {
        scope: "team",
        team: markers.join(""),
        name: "unwritten",
        version: 1,
      }),
      await answer(
        "as someone who isn't a member",
        async () =>
          await brainSkills.readHomeSkillFor(
            env,
            readersAgent(stranger()),
            holdsNothing,
            { skill: { scope: "grasp", name: "file-an-expense", version: 1 } }
          )
      ),
      ...(await pairedOverSkills(
        hiddenSkills,
        async (name) =>
          await brainSkills.readHomeSkillFor(
            env,
            readersAgent(personId),
            holdsNothing,
            { skill: { scope: "person", name, version: 1 } }
          )
      )),
      ...(await pairedOverTeamSkills(
        hiddenTeamSkills,
        async (team, name) =>
          await brainSkills.readHomeSkillFor(
            env,
            readersAgent(personId),
            holdsNothing,
            { skill: { scope: "team", team, name, version: 1 } }
          )
      )),
    ];
  },
} satisfies Record<SkillMember, Probe>;
