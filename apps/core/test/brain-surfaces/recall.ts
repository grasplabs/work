import { questionMaxLength, recallBudgetMax } from "@grasp-os/brain/contract";
import {
  chatIdSchema,
  permissionIdSchema,
  workspaceIdSchema,
} from "@grasp-os/shared/ids";
import type { Authority } from "@grasp-os/shared/permissions";
import { authoritySchema } from "@grasp-os/shared/permissions";
import { env } from "cloudflare:workers";

import * as codeRecall from "../../src/brain/code-recall.ts";
import * as coreBrain from "../../src/brain/index.ts";
import * as brainSkills from "../../src/brain/skill-selection.ts";
import { withFixedMeaning } from "../question-embedder.ts";
import { holdsNothing } from "../stored-skills.ts";
import type { PackAsk } from "./asked.ts";
import {
  askedOfMarkers,
  momentsOf,
  echoesHidden,
  twinOf,
  markedText,
} from "./asked.ts";
import { othersOwnMemory, plainSupplier } from "./memory-fixture.ts";
import type { Probe, Answer } from "./probe.ts";
import { answer, readersAgent, stranger, showingEntities } from "./probe.ts";
import { recallFixture } from "./recall-fixture.ts";
import { pairedOverTeamSkills } from "./skill-pairs.ts";

// Probes of core's brain/code-recall.ts, code's recall, and of core's
// automatic recall (`automaticRecallProbe`), which the harness calls
// beside the registry (brain-leaks-harness.ts).

// Marker and twin questions have different vectors. Compare their
// automatic packs at the same instant (words and exact parts), then
// hold the same question with meaning to its answer before planting.
export const automaticRecallProbe: Probe = async (probing) => {
  await recallFixture(probing);
  const { personId, personal, company, markers } = probing;
  const automatic = async (ask: PackAsk) => {
    const { pack, fromOwn } = await coreBrain.recallOwnedAs(
      env,
      personId,
      { ...ask, personal, ...(company && { company }) },
      "automatic"
    );
    return { ...pack, fromOwn };
  };
  const asOf = new Date();
  const pairs = await askedOfMarkers(
    probing,
    momentsOf(probing),
    async (ask) => await automatic({ asOf, ...ask })
  );
  const current = await answer(
    "automatic recall by meaning",
    async () =>
      await automatic({
        question: markers.join(" "),
        budget: { tokens: recallBudgetMax },
      })
  );
  return [...pairs, echoesHidden({ ...current, byMeaning: true }, markers)];
};

/** Each export of core's brain/code-recall.ts. */
type RecallMember = keyof typeof codeRecall;

/** An App's code acting for `personId`: an App's recall reads as the company. */
const readersApp = (personId: string): Authority =>
  authoritySchema.parse({
    subject: { type: "app", appId: `app-${crypto.randomUUID()}` },
    onBehalfOf: personId,
    mode: "interactive",
    appVersion: 1,
  });

/**
 * An App acting for `personId`, holding an active grant to read the
 * Brain, as an App's recall needs one (brain/code-recall.ts), naming `teams`
 * when given: its authority, and the grant's ID. Code's recall from an
 * App reads what everyone in the company may and, of the grant's teams,
 * those its person is in; so nothing of another team's or of a person's
 * own may come back, whoever it acts for.
 */
const appWithBrain = async (
  personId: string,
  teams?: readonly string[]
): Promise<{ authority: Authority; permissionId: string }> => {
  const authority = readersApp(personId);
  const permissionId = crypto.randomUUID();
  if (authority.subject.type !== "app") {
    throw new Error("Not an App");
  }
  await env.DB.prepare(
    "INSERT INTO permissions (id, subject_type, subject_id, object_type, object_id, actions, binding, status, requested_by, requested_at, teams) VALUES (?, 'app', ?, 'platform', 'platform', '[\"brain\"]', 'BRAIN', 'active', ?, ?, ?)"
  )
    .bind(
      permissionId,
      authority.subject.appId,
      personId,
      Date.now(),
      teams === undefined ? null : JSON.stringify(teams)
    )
    .run();
  return { authority, permissionId };
};

/**
 * An agent of the reader's: a chat's code reads the Brain under no grant
 * (GRA-2203).
 */
const readerAgent = (
  personId: string
): { authority: Authority; permissionId: null } => ({
  authority: readersAgent(personId),
  permissionId: null,
});

/** An App recalling as `as`, in its own context, under `grant` (none for an agent). */
const callerOf = (
  as: Authority,
  grant: string | null
): codeRecall.RecallCaller => ({
  authority: as,
  context:
    as.subject.type === "app"
      ? { type: "app", appId: as.subject.appId }
      : {
          type: "chat",
          workspaceId: workspaceIdSchema.parse(crypto.randomUUID()),
          chatId: chatIdSchema.parse(crypto.randomUUID()),
        },
  permissionId: grant === null ? null : permissionIdSchema.parse(grant),
  // An App's as the company; a chat's code as its person's teams, as in
  // their own chat in Grasp.
  ...(as.subject.type === "app" ? {} : { reach: "teams" as const }),
  actor: { type: "system" },
});

/** An App reading skills as `as`, under `grant`, keeping nothing. */
const skillsCallerOf = (
  as: Authority,
  grant: string
): codeRecall.SkillsCaller => {
  const { keep: _keep, ...caller } = callerOf(as, grant);
  return caller;
};

/**
 * An App, or a chat's agent anywhere but its person's own chat, reading
 * entities as `as`, under `grant`, keeping nothing.
 */
const entitiesCallerOf = (
  as: Authority,
  grant: string | null
): codeRecall.EntitiesCaller => {
  const { keep: _keep, reach: _reach, ...caller } = callerOf(as, grant);
  return caller;
};

/** A recall as code asks for one, from what a probe asks. */
const codeAsk = ({ question, budget, asOf }: PackAsk) => ({
  question,
  budget,
  ...(asOf === undefined ? {} : { asOf: asOf.toISOString() }),
});

/**
 * Code's recall (brain/code-recall.ts `recallFor`) as `caller` makes it: an
 * App's or a workflow's (`app`), which reads what everyone in the company
 * may and, of its grant's teams, those its person is in; or a chat's code
 * (`agent`), which reads as its person's teams, no person. Under a grant
 * to read the Brain, acting for the reader, asked every way the store is,
 * as code sends it, then every way it refuses, the markers in what is
 * refused.
 */
const codeRecallProbe =
  (caller: "app" | "agent"): Probe =>
  async (probing) => {
    const { authority, permissionId } =
      caller === "app"
        ? await appWithBrain(probing.personId, probing.codeTeams)
        : readerAgent(probing.personId);
    const recall = async (
      input: unknown,
      as = authority,
      grant: string | null = permissionId
    ) => await codeRecall.recallFor(env, callerOf(as, grant), input);
    const hidden = probing.markers.join(" ");
    const whole = { tokens: recallBudgetMax };
    return [
      ...(await askedOfMarkers(
        probing,
        momentsOf(probing),
        async (asking) => await recall(codeAsk(asking)),
        true
      )),
      {
        ...(await answer(
          "the shared word",
          async () =>
            await recall({ question: probing.sharedWord, budget: whole })
        )),
        byMeaning: true,
      },
      await answer(
        "too long a question",
        async () =>
          await recall({
            question: `${hidden} `
              .repeat(questionMaxLength)
              .slice(0, questionMaxLength + 1),
            budget: whole,
          })
      ),
      await answer(
        "no tokens",
        async () => await recall({ question: hidden, budget: { tokens: 0 } })
      ),
      await answer(
        "a moment named by the markers",
        async () =>
          await recall({ question: hidden, budget: whole, asOf: hidden })
      ),
      await answer(
        "a reader named by the markers",
        async () =>
          await recall({ question: hidden, budget: whole, reader: hidden })
      ),
      // An agent holds no grant, so none it doesn't hold.
      ...(caller === "app"
        ? [
            await answer(
              "the markers, under a grant the App doesn't hold",
              async () =>
                await recall(
                  { question: hidden, budget: whole },
                  authority,
                  crypto.randomUUID()
                )
            ),
          ]
        : []),
      await answer(
        "the markers, for someone who isn't a member",
        async () =>
          await recall(
            { question: hidden, budget: whole },
            caller === "app" ? readersApp(stranger()) : readersAgent(stranger())
          )
      ),
    ];
  };

/** Code's recall as a chat's code makes it (`codeRecallProbe`). */
export const chatCodeRecallProbe = codeRecallProbe("agent");

/**
 * Who knows's answer as a pack (`items`, each its person with their
 * passage, how it was found among it), so the harness reads what meaning
 * found as it reads a recall's (`apartFromMeaning`): only the people named
 * for a passage found by words, an exact part or common words are held to
 * the twins'.
 */
const inPackShape = (answered: unknown): unknown => {
  if (
    typeof answered !== "object" ||
    answered === null ||
    !("people" in answered) ||
    !Array.isArray(answered.people)
  ) {
    return answered;
  }
  const { people, ...rest } = answered;
  return {
    ...rest,
    items: people.map((person: unknown) => {
      if (
        typeof person !== "object" ||
        person === null ||
        !("passage" in person)
      ) {
        return person;
      }
      const { passage, ...named } = person;
      return typeof passage === "object" && passage !== null
        ? { ...named, ...passage }
        : person;
    }),
  };
};

/** One probe per export of core's brain/code-recall.ts. */
export const recallProbes = {
  recallFor: codeRecallProbe("app"),
  // Code's skills, as an App or a workflow selects and reads them: under
  // an App's grant, acting for the reader, as the company alone; tasks and
  // skills of the markers, then every way it refuses.
  skillsCallFor: async ({
    personId,
    markers,
    sharedWord,
    hiddenTeamSkills,
  }) => {
    const paired = await withFixedMeaning(env, sharedWord);
    const { authority, permissionId } = await appWithBrain(personId);
    await brainSkills.installShippedSkills(env);
    const call = async (
      name: string,
      operation: codeRecall.SkillsOperation,
      input: unknown,
      { as = authority, grant = permissionId } = {},
      about?: Answer["about"],
      like?: string
    ) =>
      await answer(
        name,
        async () =>
          await codeRecall.skillsCallFor(
            like === undefined ? env : paired,
            skillsCallerOf(as, grant),
            operation,
            input
          ),
        about,
        like
      );
    const hidden = markers.join(" ");
    const [shipped] = await brainSkills.skillsFor(
      env,
      authority,
      "company",
      holdsNothing
    );
    return [
      await call(
        "the markers",
        "skills.select",
        { task: hidden },
        {},
        "hidden",
        "the markers"
      ),
      await call(
        "the markers",
        "skills.select",
        { task: markers.map(twinOf).join(" ") },
        {},
        "nothing",
        "the markers"
      ),
      await call(
        "beside the shared word",
        "skills.select",
        { task: `${sharedWord} ${hidden}` },
        {},
        "hidden",
        "beside the shared word"
      ),
      await call(
        "beside the shared word",
        "skills.select",
        { task: `${sharedWord} ${markers.map(twinOf).join(" ")}` },
        {},
        "nothing",
        "beside the shared word"
      ),
      await call("an expense, beside the markers", "skills.select", {
        task: `file an expense ${hidden}`,
      }),
      await call("not a task", "skills.select", { task: markers }),
      await call("a skill the release ships", "skills.read", {
        skill: shipped,
      }),
      await call("a name of the markers", "skills.read", {
        skill: { scope: "company", name: markers.join("-"), version: 1 },
      }),
      await call("a scope of the markers", "skills.read", {
        skill: { scope: hidden, name: "file-an-expense", version: 1 },
      }),
      // A person's own skill, named by the markers or their twins: code
      // may name none (each pair from one call site, as the answers are
      // compared whole). That code never reaches the reader's own store,
      // where their skills are, the pass's store watch holds.
      ...(await Promise.all(
        [markers.join("-"), markers.map(twinOf).join("-")].map(
          async (name, at) =>
            await call(
              "a person's own skill",
              "skills.read",
              { skill: { scope: "person", name, version: 1 } },
              {},
              at === 0 ? "hidden" : "nothing",
              "own read"
            )
        )
      )),
      // A team's skill (GRA-1844): code reads as the company alone, so a
      // team's skill the reader isn't in answers as one no one wrote.
      ...(await pairedOverTeamSkills(
        hiddenTeamSkills,
        async (team, name) =>
          await codeRecall.skillsCallFor(
            env,
            skillsCallerOf(authority, permissionId),
            "skills.read",
            { skill: { scope: "team", team, name, version: 1 } }
          )
      )),
      await call(
        "the markers, under a grant the App doesn't hold",
        "skills.select",
        { task: hidden },
        { grant: crypto.randomUUID() }
      ),
      await call(
        "the markers, for someone who isn't a member",
        "skills.select",
        { task: hidden },
        { as: readersApp(stranger()) }
      ),
      await call(
        "a skill, for someone who isn't a member",
        "skills.read",
        { skill: shipped },
        { as: readersApp(stranger()) }
      ),
    ];
  },
  // Code's entities, as an App reads them: under its grant to read the
  // Brain, acting for the reader, as the company alone; every way they
  // answer what the company may not read, then every way they refuse.
  entitiesCallFor: showingEntities(async (probing) => {
    const { personId, markers } = probing;
    const { authority, permissionId } = await appWithBrain(personId);
    const agent = readerAgent(personId);
    const [fixture, others] = await Promise.all([
      recallFixture(probing),
      othersOwnMemory(markers),
    ]);
    const call = async (
      name: string,
      operation: coreBrain.CodeEntitiesOperation,
      input: unknown,
      about?: Answer["about"],
      {
        as = authority,
        grant = permissionId,
        reach,
      }: { as?: Authority; grant?: string | null; reach?: "teams" } = {},
      like?: string
    ) =>
      await answer(
        name,
        async () =>
          await codeRecall.entitiesCallFor(
            env,
            {
              ...entitiesCallerOf(as, grant),
              ...(reach === undefined ? {} : { reach }),
            },
            operation,
            input
          ),
        about,
        like
      );
    const text = markedText(markers);
    const named = await plainSupplier();
    // A chat's code in its person's own chat: the reader's teams too,
    // never anyone's own store, theirs included, nor a team they aren't in.
    const ownChat = {
      as: agent.authority,
      grant: agent.permissionId,
      reach: "teams" as const,
    };
    // One call site for every case: a refusal's stack is then the same,
    // hidden or not.
    type Case = [
      string,
      coreBrain.CodeEntitiesOperation,
      unknown,
      Answer["about"],
      { as?: Authority; grant?: string | null; reach?: "teams" },
      string | undefined,
    ];
    const cases: Case[] = [
      [
        "a card no one has, in the person's own chat",
        "entities.get",
        { entity: crypto.randomUUID() },
        "nothing",
        ownChat,
        "own chat's card",
      ],
      [
        "a hidden card, in the person's own chat",
        "entities.get",
        { entity: fixture.hidden },
        "hidden",
        ownChat,
        "own chat's card",
      ],
      [
        "someone else's own card, in the person's own chat",
        "entities.get",
        { entity: others.entity },
        "hidden",
        ownChat,
        "own chat's card",
      ],
      [
        "a name no one gave, in the person's own chat",
        "entities.find",
        { name: markers.map(twinOf).join(" ") },
        "nothing",
        ownChat,
        "own chat's find",
      ],
      [
        "a hidden name, in the person's own chat",
        "entities.find",
        { name: text },
        "hidden",
        ownChat,
        "own chat's find",
      ],
      [
        "the reader's team's card, in the person's own chat",
        "entities.get",
        { entity: fixture.seen },
        undefined,
        ownChat,
        undefined,
      ],
      [
        "the agent's code, anywhere but its person's own chat",
        "entities.get",
        { entity: fixture.seen },
        "hidden",
        { as: agent.authority, grant: agent.permissionId },
        "card",
      ],
      // Only a chat's agent reads its person's teams, whatever a caller says.
      [
        "the reader's team's card, an App asking for its person's teams",
        "entities.get",
        { entity: fixture.seen },
        "hidden",
        { reach: "teams" },
        "card",
      ],
      [
        "a card no one has",
        "entities.get",
        { entity: crypto.randomUUID() },
        "nothing",
        {},
        "card",
      ],
      [
        "a hidden card",
        "entities.get",
        { entity: fixture.hidden },
        "hidden",
        {},
        "card",
      ],
      [
        "the reader's team's card",
        "entities.get",
        { entity: fixture.seen },
        "hidden",
        {},
        "card",
      ],
      [
        "a name no one gave",
        "entities.find",
        { name: markers.map(twinOf).join(" ") },
        "nothing",
        {},
        "find",
      ],
      ["a hidden name", "entities.find", { name: text }, "hidden", {}, "find"],
      // An entity it may see: what its name rests on stays core's.
      [
        "a card it may see",
        "entities.get",
        { entity: named.entity },
        undefined,
        {},
        undefined,
      ],
      [
        "a find of a name it may see",
        "entities.find",
        { name: named.name },
        undefined,
        {},
        undefined,
      ],
      [
        "a request naming readers of the markers",
        "entities.find",
        { name: text, readers: text },
        undefined,
        {},
        undefined,
      ],
      [
        "the markers, under a grant the App doesn't hold",
        "entities.get",
        { entity: fixture.hidden },
        undefined,
        { grant: crypto.randomUUID() },
        undefined,
      ],
      [
        "the markers, for someone who isn't a member",
        "entities.find",
        { name: text },
        undefined,
        { as: readersApp(stranger()) },
        undefined,
      ],
    ];
    const answers: Answer[] = [];
    for (const [name, operation, input, about, as, like] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one call site, one at a time
      answers.push(await call(name, operation, input, about, as, like));
    }
    return answers;
  }),
  // Who knows (GRA-1744), as a chat's code asks anywhere but its person's
  // own chat: as an agent, with no grant, acting for the reader, as the
  // company, as code's recall is probed (its teams' reach is recall's,
  // probed through `recallPassagesAs`, and the uploads it names are held
  // in agent-brain-who-knows.test.ts). Asked of the markers and of their
  // twins, whose answers must match: an upload the reader may not read
  // names nobody. Then every way it refuses, the markers in what is
  // refused.
  whoKnowsFor: async (probing) => {
    const { authority } = readerAgent(probing.personId);
    const ask = async (input: unknown, as = authority) =>
      inPackShape(
        await codeRecall.whoKnowsFor(
          env,
          {
            ...entitiesCallerOf(as, null),
            keep: async () => {
              await Promise.resolve();
            },
          },
          input
        )
      );
    const hidden = probing.markers.join(" ");
    const whole = { tokens: recallBudgetMax };
    return [
      // Never as of a moment, which it refuses (below): no moments.
      ...(await askedOfMarkers(
        probing,
        [],
        async ({ question, budget }) => await ask({ question, budget }),
        true
      )),
      {
        ...(await answer(
          "the shared word",
          async () => await ask({ question: probing.sharedWord, budget: whole })
        )),
        byMeaning: true,
      },
      await answer(
        "no tokens",
        async () => await ask({ question: hidden, budget: { tokens: 0 } })
      ),
      await answer(
        "a moment",
        async () =>
          await ask({
            question: hidden,
            budget: whole,
            asOf: new Date().toISOString(),
          })
      ),
      await answer(
        "a reader named by the markers",
        async () =>
          await ask({ question: hidden, budget: whole, reader: hidden })
      ),
      await answer(
        "the markers, for someone who isn't a member",
        async () =>
          await ask(
            { question: hidden, budget: whole },
            readersAgent(stranger())
          )
      ),
    ];
  },
} satisfies Record<RecallMember, Probe>;
