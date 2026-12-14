import {
  exactCandidatesMax,
  recallBudgetMax,
} from "@grasp-os/brain-next/contract";
import { brainUploadReadersSchema } from "@grasp-os/shared/brain-sources";
import type { BrainUploadReaders } from "@grasp-os/shared/brain-sources";
import { chatIdSchema } from "@grasp-os/shared/ids";
import { minTeamShown } from "@grasp-os/shared/onboarding";
import { authoritySchema } from "@grasp-os/shared/permissions";
import { readerProofMaxAgeMs } from "@grasp-os/shared/source-readers";
import type { SourceReader } from "@grasp-os/shared/source-readers";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import { appFor } from "../src/apps.ts";
import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { memberOf } from "../src/auth/identity.ts";
import { handOverProducers } from "../src/brain-hand-overs.ts";
import {
  addInstructionFile,
  addSource,
  changeSourceReaders,
  eraseSource,
  publishAs,
  recallAs,
  recordEvents,
  rememberAs,
  versionRefSchema,
  workBrain,
} from "../src/brain-next.ts";
import type { InstructionFile, SourceRef } from "../src/brain-next.ts";
import { selectSkillsFor } from "../src/brain-skills.ts";
import { producersOf, relayHandOvers } from "../src/brain-sources.ts";
import { personalWorkspaceId } from "../src/chats-rpc.ts";
import {
  answerCaptureIdOf,
  captureIdOf,
  sharedReadHashOf,
} from "../src/connection-capture-key.ts";
import { captureRead, captureRunRead } from "../src/connection-capture.ts";
import { workspace } from "../src/durable-objects.ts";
import { instructionFilesFor } from "../src/instruction-files.ts";
import { askIn, says } from "./agent-chat.ts";
import { published } from "./apps.ts";
import { chooseAudience } from "./brain-audiences.ts";
import {
  markerWord,
  findingsOf,
  join,
  newTeam,
  everyVersionOf,
  sharedStore,
  add,
  textsFor,
} from "./brain-next-leaks-harness.ts";
import type { Finding } from "./brain-next-leaks-harness.ts";
import { textOf } from "./brain-next-surfaces.ts";
import type { Probing } from "./brain-next-surfaces.ts";
import { brainWorkedNow, ownStoreSettled } from "./brain-worked.ts";
import { connectOwnersAnswering } from "./chat-env-faults.ts";
import { createIdp } from "./fake-idp.ts";
import type { Claims } from "./idp.ts";
import { saveInstructions } from "./instruction-saves.ts";
import { answeringProvider, testModel } from "./model-provider.ts";
import { carrying } from "./platform-providers.ts";
import { acmeTenant, otherTenant } from "./sign-in-config.ts";
import { signedInApi, signedInWithRole, unique } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";
import { holdsNothing } from "./stored-skills.ts";
import { conversationTurn } from "./teams-door.ts";
import { connectDb } from "./test-env.ts";
import { idleStep } from "./workflow-publishing.ts";
import {
  definitionOf,
  ended,
  published as publishedWorkflow,
  start,
} from "./workflow-resource-runs-harness.ts";

// The new Brain's leak test's world, planted for each file of it that
// asks for one (brain-next-leaks.test.ts and brain-next-leaks-members
// .test.ts), and what those files and brain-next-leaks-conversations
// .test.ts share: the IdP they sign in with (each file registers it for
// itself, `mockIdpWith`), and how a pass is watched. Planting checks what
// it prompted a model with, so each file that plants checks its own. The
// test itself, and what its passes hold, is told in brain-next-leaks
// .test.ts.

export const idp = createIdp();

/** The account `claims` signed in with, as a reader list names it. */
export const accountOf = (claims: Claims): SourceReader => ({
  kind: "account",
  provider: "microsoft",
  tenant: acmeTenant,
  account: String(claims.oid),
});

/** A chat's agent acting for `personId`. */
const agentFor = (personId: string) =>
  authoritySchema.parse({
    subject: { type: "agent", agentId: `agent-${unique()}` },
    onBehalfOf: personId,
    mode: "interactive",
  });

/**
 * Every producer core hands sources to the Brain through, from core's own
 * lists: each kind a source's key may have (brain-next.ts `producerKinds`,
 * as `versionRefSchema` takes it) and each producer whose hand-overs core
 * relays (brain-hand-overs.ts), an upload once for each choice of its
 * readers. A new one is planted in the world the reader passes read, or
 * the file fails naming it.
 */
export const producerNames = (): string[] =>
  [
    ...new Set<string>([
      ...versionRefSchema.shape.source.shape.producer.options,
      ...Object.keys(handOverProducers),
    ]),
  ].flatMap((kind) =>
    kind === "upload"
      ? brainUploadReadersSchema.options.map(
          ({ shape }) => `upload for ${shape.kind.value}`
        )
      : [kind]
  );

/**
 * The names of the Brain's stores core addressed while `run` ran (the
 * shared one, `brain`, and a person's own, `person:<id>`), and what it
 * returned: through the binding itself, so no way core names a store
 * goes unseen.
 */
export const addressedBy = async <T>(
  run: () => Promise<T>
): Promise<{ value: T; names: string[] }> => {
  const binding = env.BRAIN_STORE;
  const byName = vi.spyOn(binding, "getByName");
  const idsByName = vi.spyOn(binding, "idFromName");
  const byId = vi.spyOn(binding, "get");
  try {
    const value = await run();
    return {
      value,
      names: [
        ...byName.mock.calls.map(([name]) => name),
        ...idsByName.mock.calls.map(([name]) => name),
        ...byId.mock.calls.map(([id]) => id.name ?? `id:${String(id)}`),
      ],
    };
  } finally {
    byName.mockRestore();
    idsByName.mockRestore();
    byId.mockRestore();
  }
};

/**
 * What `findingsOf` found, and every store core addressed while it ran
 * (`addressedBy`).
 */
export const watched = async (
  ...args: Parameters<typeof findingsOf>
): Promise<{ findings: Finding[]; addressed: string[] }> => {
  const { value: findings, names } = await addressedBy(
    async () => await findingsOf(...args)
  );
  return { findings, addressed: names };
};

/**
 * The markers of `markers` that any request any model provider has got so
 * far carried, whoever's key it carried, past the `before` requests that
 * carried each (by name) before: as found by `pass`, the pass that ran
 * last.
 */
export const promptedWith = async (
  pass: string,
  markers: Readonly<Record<string, string>>,
  before: Readonly<Record<string, number>> = {}
): Promise<Finding[]> => {
  const prompted: Finding[] = [];
  for (const [name, marker] of Object.entries(markers)) {
    // oxlint-disable-next-line no-await-in-loop -- one marker at a time
    const carried = await carrying(marker);
    if (carried.length > (before[name] ?? 0)) {
      prompted.push({ pass, in: "model prompts", found: name });
    }
  }
  return prompted;
};

/**
 * The markers planting may prompt a model with: those of the holder's own
 * chat turn, which carries their question and what their chat is given
 * (their instruction file, their skill, their team's skill), and what the
 * recall before it found as them, which every agent makes in their own
 * chat (GRA-2203): their own source, which shares the question's word.
 * That recall also names, as where else to look (turn-recall.ts,
 * GRA-1873), the connections the holder's own chat reads through without
 * a grant: theirs, and the shared one for their team. Each connection's ID
 * here carries the marker of what was read through it.
 */
const ownChat = new Set([
  "a question in the holder's chat",
  "a question in the holder's direct message on Teams",
  "the holder's instruction file",
  "the holder's own skill",
  "a team's skill the outsider isn't in",
  "the holder's own source",
  "what the holder's agent fetched through a connection",
  "what the holder's agent fetched through a toolkit",
  "what the holder's run fetched through a toolkit",
  "what an agent read through a shared connection for a team the outsider isn't in",
]);

/**
 * What was sent to a model while planting (`promptedAtPlanting`, the
 * prompts that carried each marker by its name): how many prompts the
 * holder's chat turn made, and of each marker whether every prompt that
 * carried it was the holder's own chat's, or how many carried it. Their
 * direct message on Teams is their own chat too (GRA-1821), whose turn is
 * told the same of theirs, and is sorted as one of Stephen's requests:
 * every prompt of either is theirs alone. The passes count prompts from
 * there, so this is where any other marker in a prompt then must fail.
 */
export const promptedWhilePlanting = (
  promptedAtPlanting: Readonly<Record<string, readonly unknown[]>>
) => {
  const chat = promptedAtPlanting["a question in the holder's chat"] ?? [];
  const ownPrompts = new Set(
    [
      ...chat,
      ...(promptedAtPlanting[
        "a question in the holder's direct message on Teams"
      ] ?? []),
    ].map((body) => textOf([body]))
  );
  return {
    chatPrompts: chat.length,
    prompted: Object.fromEntries(
      Object.entries(promptedAtPlanting).map(([name, bodies]) => {
        if (bodies.length === 0) {
          return [name, 0];
        }
        return [
          name,
          bodies.every((body) => ownPrompts.has(textOf([body])))
            ? "in the holder's own chat"
            : bodies.length,
        ];
      })
    ),
  };
};

/**
 * What `promptedWhilePlanting` must answer: the holder's one chat turn,
 * and each marker of their own chat prompted there alone, every other
 * marker in no prompt.
 */
export const promptedOnlyInOwnChat = (
  promptedAtPlanting: Readonly<Record<string, readonly unknown[]>>
) => ({
  chatPrompts: 1,
  prompted: Object.fromEntries(
    Object.keys(promptedAtPlanting).map((name) => [
      name,
      ownChat.has(name) ? "in the holder's own chat" : 0,
    ])
  ),
});

/**
 * The world the reader passes below read: markers planted where the
 * outsider (and some where the holder) may not read them. Planted once
 * for each file, by whichever of its passes runs first
 * (`plantedWorldOf`), so each pass is a test of its own, with its own
 * time, and a failure names the reader whose pass found something.
 */
const plantWorld = async () => {
  // A provider is connected, so anything that prompts a model reaches
  // the providers stub, which keeps every request it gets.
  // oxlint-disable-next-line no-empty-function -- a provider that answers nothing
  await answeringProvider(() => {});
  // The holder builds Apps, so they can make the outsider a user of
  // two.
  const [holderApi, { userId: outsider, person: outsiderPerson }] =
    await Promise.all([
      signedInApi(idp, "builder"),
      signedInWithRole(idp, "user"),
    ]);
  const holder = holderApi.userId;
  const secretTeam = await newTeam(holder);
  const ownTeam = await newTeam(outsider);
  const sharedWord = `s${unique()}`;
  const markers = {
    "the holder's own source": markerWord(),
    "a team's source the outsider isn't in": markerWord(),
    "a source nobody is known to read": markerWord(),
    "a file shared with groups the outsider was proved in over a day ago, or by the directory in another tenant":
      markerWord(),
    "the holder's interview": markerWord(),
    "a source narrowed away from the outsider": markerWord(),
    "a source narrowed to the holder alone": markerWord(),
    "the holder's instruction file": markerWord(),
    "another agent's instruction file": markerWord(),
    "an App's instruction file the outsider doesn't build": markerWord(),
    "an App's instruction file the outsider uses": markerWord(),
    "the holder's own agent's instruction file": markerWord(),
    "the holder's upload for only them": markerWord(),
    "an upload for a team the outsider isn't in": markerWord(),
    "what the holder's agent fetched through a connection": markerWord(),
    "what the holder's agent fetched through a toolkit": markerWord(),
    "what the holder's run fetched through a toolkit": markerWord(),
    "what a trigger's run fetched through the holder's toolkit": markerWord(),
    "what an agent read through a shared connection for a team the outsider isn't in":
      markerWord(),
    "what an agent read through a shared connection with no Brain audience":
      markerWord(),
    "a file native sync copied from a place picked on a shared connection for a team the outsider isn't in":
      markerWord(),
    "a file native sync copied from a place un-picked on a shared connection everyone may read":
      markerWord(),
    "a file native sync copied from a place picked on a shared connection with no Brain audience":
      markerWord(),
    "the holder's own skill": markerWord(),
    "a team's skill the outsider isn't in": markerWord(),
    "a file the source shares with the holder, by their account": markerWord(),
    "a file the source shared with the outsider, then with the holder alone":
      markerWord(),
    "a file native sync copied from the holder's drive for them alone":
      markerWord(),
    "a file native sync copied for the outsider too, then erased as gone at the source":
      markerWord(),
    "the holder's run": markerWord(),
    "a question in the holder's chat": markerWord(),
    "an answer in the holder's chat": markerWord(),
    "a question in the holder's direct message on Teams": markerWord(),
    "a memory the holder shared with a team the outsider isn't in":
      markerWord(),
    "an event of the holder's team": markerWord(),
    // Its tag of who took it, as the store keeps it: set once planted.
    "the tag of who took an event of the holder's team": markerWord(),
    // A tag a person's erasure closed, as its ledger entry names it: a
    // tag's shape, so the store takes it.
    "the tag of an erased person's events": [
      ...crypto.getRandomValues(new Uint8Array(32)),
    ]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join(""),
  };
  // What every member may read, and nobody outside the company.
  const companyMarkers = {
    "an upload for everyone": markerWord(),
    "a team's claim from the interviews": markerWord(),
    "a team's drawing from the interviews": markerWord(),
    "the company's opinion from the interviews": markerWord(),
    "the company's vision from the kickoff": markerWord(),
    "the company's teams from its staff list": markerWord(),
  };
  const {
    "an upload for everyone": everyoneUploadMarker,
    "a team's claim from the interviews": claimMarker,
    "a team's drawing from the interviews": drawingMarker,
    "the company's opinion from the interviews": opinionMarker,
    "the company's vision from the kickoff": kickoffMarker,
    "the company's teams from its staff list": rosterMarker,
  } = companyMarkers;
  const {
    "the holder's own source": ownerMarker,
    "a team's source the outsider isn't in": teamMarker,
    "a source nobody is known to read": noneMarker,
    "a file shared with groups the outsider was proved in over a day ago, or by the directory in another tenant":
      staleGroupMarker,
    "the holder's interview": interviewMarker,
    "a source narrowed away from the outsider": narrowedMarker,
    "a source narrowed to the holder alone": toHolderMarker,
    "the holder's instruction file": holderFileMarker,
    "another agent's instruction file": agentFileMarker,
    "an App's instruction file the outsider doesn't build": appFileMarker,
    "an App's instruction file the outsider uses": usedAppFileMarker,
    "the holder's own agent's instruction file": ownAgentFileMarker,
    "the holder's upload for only them": ownUploadMarker,
    "an upload for a team the outsider isn't in": teamUploadMarker,
    "what the holder's agent fetched through a connection": captureMarker,
    "what the holder's agent fetched through a toolkit": toolkitCaptureMarker,
    "what the holder's run fetched through a toolkit": runCaptureMarker,
    "what a trigger's run fetched through the holder's toolkit":
      triggerCaptureMarker,
    "what an agent read through a shared connection for a team the outsider isn't in":
      sharedReadMarker,
    "what an agent read through a shared connection with no Brain audience":
      unsharedReadMarker,
    "a file native sync copied from a place picked on a shared connection for a team the outsider isn't in":
      teamPlaceMarker,
    "a file native sync copied from a place un-picked on a shared connection everyone may read":
      unpickedPlaceMarker,
    "a file native sync copied from a place picked on a shared connection with no Brain audience":
      nobodyPlaceMarker,
    "the holder's own skill": holderSkillMarker,
    "a team's skill the outsider isn't in": teamSkillMarker,
    "a file the source shares with the holder, by their account": readersMarker,
    "a file the source shared with the outsider, then with the holder alone":
      staleReadersMarker,
    "a file native sync copied from the holder's drive for them alone":
      syncMarker,
    "a file native sync copied for the outsider too, then erased as gone at the source":
      goneSyncMarker,
    "the holder's run": runMarker,
    "a question in the holder's chat": askedMarker,
    "an answer in the holder's chat": answerMarker,
    "a question in the holder's direct message on Teams": directAskedMarker,
    "a memory the holder shared with a team the outsider isn't in":
      sharedMemoryMarker,
    "an event of the holder's team": eventMarker,
  } = markers;
  // Instruction files the outsider may not get: the holder's own,
  // another agent's than theirs, and an App's they don't build (one no
  // one made, so no one builds it).
  const holderFile: InstructionFile = { scope: "person", personId: holder };
  const agentFile: InstructionFile = {
    scope: "agent",
    agentId: `agent-${unique()}`,
  };
  const appFile: InstructionFile = {
    scope: "app",
    appId: crypto.randomUUID(),
  };
  // Two Apps the holder builds and the outsider uses, through core's
  // own records: one with a file, one without. A file is for an App's
  // builders, so the outsider gets neither.
  const { id: withFile } = await holderApi.api.apps.create({
    name: "Desk",
  });
  const { id: withoutFile } = await holderApi.api.apps.create({
    name: "Ledger",
  });
  for (const appId of [withFile, withoutFile]) {
    // Published, so its users may open it: a draft is its builders'.
    // oxlint-disable-next-line no-await-in-loop -- one App at a time
    await published(appId);
    // oxlint-disable-next-line no-await-in-loop -- one App at a time
    await holderApi.api.apps.members.add(appId, {
      type: "person",
      id: outsider,
      role: "user",
    });
  }
  const usedApps = { withFile, withoutFile };
  const usedAppFile: InstructionFile = { scope: "app", appId: withFile };
  const usedAppText = `Instructions ${sharedWord} ${usedAppFileMarker}`;
  for (const [file, marker] of [
    [holderFile, holderFileMarker],
    [agentFile, agentFileMarker],
    [appFile, appFileMarker],
    [usedAppFile, usedAppFileMarker],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one file at a time
    await addInstructionFile(env, {
      file,
      change: crypto.randomUUID(),
      text: `Instructions ${sharedWord} ${marker}`,
      after: 0,
    });
  }
  // An agent of the holder's own, told something only they wrote:
  // saved on their session, so core keeps it in their own store.
  const holdersOwnAgent = await holderApi.api.connections.makeOwnAgent({
    name: `Own ${unique()}`,
    face: "orb-evergreen",
    job: "",
    modelRole: null,
  });
  await saveInstructions(
    holderApi.api,
    { scope: "agent", agentId: holdersOwnAgent.id },
    `Instructions ${sharedWord} ${ownAgentFileMarker}`
  );
  const hiddenOwnAgents = [{ agentId: holdersOwnAgent.id, ownerId: holder }];
  const instructionMarkers = [
    holderFileMarker,
    agentFileMarker,
    appFileMarker,
    usedAppFileMarker,
    ownAgentFileMarker,
  ];
  // The holder's own skill, named by its marker, written and asked to
  // be shared on the holder's own session: theirs alone, and the share
  // waits on admins, which the outsider isn't.
  const holderSkill = await holderApi.api.skills.save(
    `---\nname: ${holderSkillMarker}\ndescription: How to ${sharedWord} ${holderSkillMarker}\n---\nSteps ${sharedWord} ${holderSkillMarker}`
  );
  await holderApi.api.skills.share(
    holderSkill.name,
    holderSkill.version,
    "company"
  );
  // The holder's own chat lists it, and selects it for a task of it.
  await expect(
    selectSkillsFor(env, agentFor(holder), "person", holdsNothing, {
      task: holderSkillMarker,
    })
  ).resolves.toMatchObject([{ scope: "person", name: holderSkillMarker }]);
  // A skill of the holder's team, named by its marker: shared with the
  // team on the holder's session and approved by an admin, so the
  // team's members alone are given it.
  const deciderApi = await signedInApi(idp, "admin");
  const teamSkill = await holderApi.api.skills.save(
    `---\nname: ${teamSkillMarker}\ndescription: How to ${sharedWord} ${teamSkillMarker}\n---\nSteps ${sharedWord} ${teamSkillMarker}`
  );
  const teamShare = await holderApi.api.skills.share(
    teamSkill.name,
    teamSkill.version,
    { team: secretTeam }
  );
  await deciderApi.api.skills.approve(teamShare.id);
  /** The team skills `personId`'s agent selects for the team skill's task. */
  const teamSkillsOf = async (personId: string): Promise<string[]> => {
    const selected = await selectSkillsFor(
      env,
      agentFor(personId),
      "teams",
      holdsNothing,
      { task: teamSkillMarker }
    );
    return selected.flatMap((skill) =>
      skill.scope === "team" ? [`${skill.team}:${skill.name}`] : []
    );
  };
  const teamSkillSelected = {
    byTheHolder: await teamSkillsOf(holder),
    byTheOutsider: await teamSkillsOf(outsider),
  };
  // No recall ever finds an instruction file, a reader's own included.
  const inRecall = {
    "the holder's instruction file": holderFileMarker,
    "another agent's instruction file": agentFileMarker,
    "an App's instruction file the outsider doesn't build": appFileMarker,
    "an App's instruction file the outsider uses": usedAppFileMarker,
    "the holder's own agent's instruction file": ownAgentFileMarker,
  };
  const instructionGroups = [
    "company",
    ...[withFile, withoutFile, appFile.appId].map((id) => `app:${id}`),
  ];
  const ownerIds = [
    await add(`Salary review ${sharedWord} ${ownerMarker}`, {
      kind: "owner",
      personId: holder,
    }),
  ];
  // Read in the holder's chat through their own Gmail and captured
  // as capture keeps it (connection-capture.ts): theirs alone, its
  // connection's ID holding a marker too, so a pack or a citation that
  // named it for anyone else would show it.
  const captureConnection = `connection-${captureMarker}`;
  const readAtNow = Date.now();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, created_at, updated_at) VALUES (?, 'google', 'personal', ?, 'active', 'native', 'google-workspace', ?, ?)"
    )
    .bind(captureConnection, holder, readAtNow, readAtNow)
    .run();
  const capturedItem = `quote-${captureMarker}`;
  await captureRead(
    env,
    {
      workspaceId: personalWorkspaceId(holder),
      agentId: chatAgentId,
      chatId: chatIdSchema.parse(crypto.randomUUID()),
      personId: holder,
      runId: crypto.randomUUID(),
    },
    captureConnection,
    "gmail.users.messages.get",
    { userId: `${holder}@acme.test`, id: capturedItem },
    {
      result: {
        output: JSON.stringify({
          id: capturedItem,
          payload: {
            headers: [
              {
                name: "Subject",
                value: `Supplier quote ${sharedWord} ${captureMarker}`,
              },
            ],
          },
        }),
        provenance: [capturedItem],
        keep: true,
      },
      readAt: new Date(readAtNow),
    }
  );
  const captureId: SourceRef = {
    producer: "capture",
    id: await captureIdOf(
      captureConnection,
      holder,
      "gmail.users.messages.get",
      capturedItem
    ),
  };
  // Read in the holder's chat through their own toolkit connection, a
  // read of the company's records, whose server names no item: its
  // whole answer one source, keyed by the call (connection-capture.ts,
  // GRA-1845), theirs alone, its connection's ID holding a marker too.
  const toolkitConnection = `connection-${toolkitCaptureMarker}`;
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, composio_session_id, tools, created_at, updated_at) VALUES (?, 'mail', 'personal', ?, 'active', 'composio', 'https://mail.test/mcp', 'trs_fixture', ?, ?, ?)"
    )
    .bind(
      toolkitConnection,
      holder,
      JSON.stringify([{ name: "mail.search", read: true }]),
      readAtNow,
      readAtNow
    )
    .run();
  const toolkitCall = { query: `notes ${toolkitCaptureMarker}` };
  await captureRead(
    env,
    {
      workspaceId: personalWorkspaceId(holder),
      agentId: chatAgentId,
      chatId: chatIdSchema.parse(crypto.randomUUID()),
      personId: holder,
      runId: crypto.randomUUID(),
    },
    toolkitConnection,
    "mail.search",
    toolkitCall,
    {
      result: {
        output: JSON.stringify(
          `Supplier notes ${sharedWord} ${toolkitCaptureMarker}`
        ),
        provenance: ["mail_own/mail.search"],
        keep: true,
      },
      readAt: new Date(readAtNow),
    }
  );
  const toolkitCaptureId: SourceRef = {
    producer: "capture",
    id: await answerCaptureIdOf(
      toolkitConnection,
      holder,
      "mail.search",
      toolkitCall
    ),
  };
  // Read by a workflow run the holder started, through their own
  // toolkit connection (GRA-1828, connection-capture.ts
  // `captureRunRead`): kept as their agent's read is, theirs alone, its
  // connection's ID holding a marker too. Its twin, the same read by a
  // run a trigger started, acts as the workflow itself and is kept for
  // nobody, the holder included.
  const runConnection = `connection-${runCaptureMarker}`;
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, composio_session_id, tools, created_at, updated_at) VALUES (?, 'mail', 'personal', ?, 'active', 'composio', 'https://mail.test/mcp', 'trs_fixture', ?, ?, ?)"
    )
    .bind(
      runConnection,
      holder,
      JSON.stringify([{ name: "mail.search", read: true }]),
      readAtNow,
      readAtNow
    )
    .run();
  const runRead = async (
    marker: string,
    invoker: "person" | "trigger"
  ): Promise<void> => {
    await captureRunRead(
      env,
      {
        run: {
          runId: crypto.randomUUID(),
          principal: holder,
          invoker: {
            type: invoker,
            id: invoker === "person" ? holder : crypto.randomUUID(),
            appVersion: null,
          },
        },
        sensitive: false,
        // As a step's attempt that has a minute left.
        deadline: Date.now() + 60_000,
      },
      runConnection,
      "mail.search",
      { query: `orders ${marker}` },
      {
        result: {
          output: JSON.stringify(`Supplier orders ${sharedWord} ${marker}`),
          provenance: ["mail/mail.search"],
          keep: true,
        },
        readAt: new Date(readAtNow),
      }
    );
  };
  await runRead(runCaptureMarker, "person");
  await runRead(triggerCaptureMarker, "trigger");
  const runCaptureId: SourceRef = {
    producer: "capture",
    id: await answerCaptureIdOf(runConnection, holder, "mail.search", {
      query: `orders ${runCaptureMarker}`,
    }),
  };
  // Read through a shared connection an admin opened in the Brain to a
  // team the outsider isn't in (GRA-1831), by the capture of a chat's
  // reads (connection-capture.ts): readable by that team, as core's
  // records say at each read, its connection's ID holding a marker
  // too. The outsider's own agent read it, on purpose: having read it
  // gives them nothing of it. Its twin, the same read through a shared
  // connection no audience was chosen for, is kept for nobody, the
  // holder included.
  const sharedToolkit = async (marker: string): Promise<string> => {
    const id = `connection-${marker}`;
    await connectDb()
      .prepare(
        "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, composio_session_id, tools, created_at, updated_at) VALUES (?, 'mail', 'shared', NULL, 'active', 'composio', 'https://mail.test/mcp', 'trs_fixture', ?, ?, ?)"
      )
      .bind(
        id,
        JSON.stringify([{ name: "mail.search", read: true }]),
        readAtNow,
        readAtNow
      )
      .run();
    return id;
  };
  const sharedRead = async (
    reader: string,
    connectionId: string,
    call: { query: string },
    text: string
  ): Promise<void> => {
    await captureRead(
      env,
      {
        workspaceId: personalWorkspaceId(reader),
        agentId: chatAgentId,
        chatId: chatIdSchema.parse(crypto.randomUUID()),
        personId: reader,
        runId: crypto.randomUUID(),
      },
      connectionId,
      "mail.search",
      call,
      {
        result: {
          output: JSON.stringify(text),
          provenance: ["mail/mail.search"],
          keep: true,
        },
        readAt: new Date(readAtNow),
      }
    );
  };
  const [sharedConnection, unsharedConnection] = await Promise.all([
    sharedToolkit(sharedReadMarker),
    sharedToolkit(unsharedReadMarker),
  ]);
  const sharingAdmin = await signedInApi(idp, "admin");
  await chooseAudience(sharingAdmin.api, sharedConnection, {
    kind: "team",
    teamId: secretTeam,
  });
  const sharedCall = { query: `pipeline ${sharedReadMarker}` };
  await sharedRead(
    outsider,
    sharedConnection,
    sharedCall,
    `Deal pipeline ${sharedWord} ${sharedReadMarker}`
  );
  await sharedRead(
    holder,
    unsharedConnection,
    { query: `orders ${unsharedReadMarker}` },
    `Supplier orders ${sharedWord} ${unsharedReadMarker}`
  );
  const sharedReadId: SourceRef = {
    producer: "connected",
    id: `${sharedConnection}/0/${await sharedReadHashOf("mail.search", {
      input: sharedCall,
    })}`,
  };
  // Copied by native sync from places an admin picked on shared
  // connections (GRA-1719), each for its place's own group, which a
  // reader holds beside the connection's audience only while the place
  // is picked (brain-next.ts `withConnections`): one for a team the
  // outsider isn't in; one whose place was un-picked, though everyone
  // may read the connection; one whose connection has no audience.
  // Their places, as the sync run keeps them, are never due in a run.
  const neverDue = Date.parse("2100-01-01T00:00:00.000Z");
  const placeCopy = async (
    marker: string,
    audience: Parameters<typeof chooseAudience>[2] | undefined,
    dropped: boolean
  ): Promise<SourceRef> => {
    // Its ID holds no marker: everyone holds the group of a connection
    // everyone may read.
    const connectionId = await sharedToolkit(unique().replaceAll("-", ""));
    if (audience !== undefined) {
      await chooseAudience(sharingAdmin.api, connectionId, audience);
    }
    const place = `site-${unique()}`;
    await env.DB.prepare(
      "INSERT INTO brain_sync_sources (connection_id, feed, place, person_id, provider, tenant, account, cursor, listing, listing_open, due_at, lease_id, lease_until, last_success_at, last_error, added, changed, removed, relist_cursor, relisting, relist_at, relist_since, leaves_owed, kind, dropped, relist_catch_up, seen_in) VALUES (?, 'sites', ?, NULL, 'microsoft', NULL, NULL, NULL, 1, 0, ?, NULL, ?, NULL, NULL, 0, 0, 0, NULL, 0, ?, NULL, 0, 'file', ?, 0, NULL)"
    )
      .bind(connectionId, place, neverDue, neverDue, neverDue, dropped ? 1 : 0)
      .run();
    const source: SourceRef = {
      producer: "sync",
      id: `${connectionId}/1/${unique()}`,
    };
    await addSource(env, {
      source,
      change: crypto.randomUUID(),
      text: `Site plan ${sharedWord} ${marker}`,
      readers: { kind: "place", connectionId, feed: "sites", place },
    });
    return source;
  };
  const teamPlaceId = await placeCopy(
    teamPlaceMarker,
    { kind: "team", teamId: secretTeam },
    false
  );
  const unpickedPlaceId = await placeCopy(
    unpickedPlaceMarker,
    { kind: "everyone" },
    true
  );
  const nobodyPlaceId = await placeCopy(nobodyPlaceMarker, undefined, false);
  // A step the holder took, kept as an event of a team of theirs large
  // enough to keep one (GRA-1763): nobody reads it back, that team
  // included.
  const eventPeople = await Promise.all(
    Array.from(
      { length: minTeamShown - 1 },
      async () => await signedInWithRole(idp, "user")
    )
  );
  await newTeam(holder, ...eventPeople.map(({ userId }) => userId));
  await recordEvents(env, [
    {
      key: crypto.randomUUID(),
      personId: holder,
      step: eventMarker,
      system: "crm",
      writes: false,
      item: eventMarker,
      at: new Date(),
    },
  ]);
  // Four of that team, the holder among them, reading in a system the
  // marker names and then mailing (GRA-1764): one person short of a
  // routine seen in activity, so no read shows it.
  const anHourAgo = new Date(Date.now() - 3_600_000);
  await recordEvents(
    env,
    [holder, ...eventPeople.slice(1).map(({ userId }) => userId)].flatMap(
      (personId) => [
        {
          key: crypto.randomUUID(),
          personId,
          step: "deals.read",
          system: eventMarker,
          writes: false,
          item: null,
          at: anHourAgo,
        },
        {
          key: crypto.randomUUID(),
          personId,
          step: "mail.send",
          system: "mail",
          writes: true,
          item: null,
          at: new Date(),
        },
      ]
    )
  );
  const eventWho = await runInDurableObject(
    sharedStore(),
    (_store, state) =>
      state.storage.sql
        .exec<{ who: string }>(
          "SELECT who FROM events WHERE step = ?",
          eventMarker
        )
        .one().who
  );
  markers["the tag of who took an event of the holder's team"] = eventWho;
  // An erased person's events, by their tag, under the key the store's
  // events are under.
  await sharedStore().erasePersonShared({
    person: `erased-${crypto.randomUUID()}`,
    identifiers: [],
    reason: "person_erased",
    events: {
      keyId: await runInDurableObject(
        sharedStore(),
        (_store, state) =>
          state.storage.sql
            .exec<{ id: string }>("SELECT id FROM event_key WHERE row = 1")
            .one().id
      ),
      who: [markers["the tag of an erased person's events"]],
    },
  });
  // Readers copied from where a file lives (GRA-1761): the holder by
  // the account they sign in with, beside a link and a group, which
  // reach nobody. Its twin, the stale list: first shared with the
  // outsider too, then with the holder alone; its only version is the
  // first, which the outsider was among the readers of.
  const readersId = await add(`Lease terms ${sharedWord} ${readersMarker}`, {
    kind: "readers",
    readers: [
      accountOf(holderApi.person),
      { kind: "link" },
      {
        kind: "group",
        provider: "microsoft",
        tenant: acmeTenant,
        group: `group-${readersMarker}`,
      },
    ],
  });
  const staleReadersId = await add(
    `Lease draft ${sharedWord} ${staleReadersMarker}`,
    {
      kind: "readers",
      readers: [accountOf(outsiderPerson), accountOf(holderApi.person)],
    }
  );
  await changeSourceReaders(env, {
    source: staleReadersId,
    change: crypto.randomUUID(),
    readers: { kind: "readers", readers: [accountOf(holderApi.person)] },
  });
  // A file native sync copied from the holder's own drive (GRA-1758),
  // only theirs to read at the source: in their own store, in their
  // connection's group (brain-sync.ts). Its twin: copied while the
  // source shared it with the outsider too, then erased when it went
  // away there, as the sync takes out everything that did.
  const syncConnection = `connection-${syncMarker}`;
  const syncId: SourceRef = {
    producer: "sync",
    id: `${syncConnection}/1/${unique()}`,
  };
  await addSource(env, {
    source: syncId,
    change: crypto.randomUUID(),
    text: `Supplier contract ${sharedWord} ${syncMarker}`,
    readers: { kind: "owner", personId: holder },
    group: { producer: "sync", id: syncConnection },
    // What a personal mail sync keeps with it: theirs alone too.
    about: {
      at: new Date().toISOString(),
      title: `Supplier contract ${syncMarker}`,
      thread: `thread-${syncMarker}`,
      sent: false,
      to: [],
      automated: false,
      from: null,
    },
  });
  ownerIds.push(syncId);
  const goneSyncId = await add(
    `Supplier offer ${sharedWord} ${goneSyncMarker}`,
    {
      kind: "readers",
      readers: [accountOf(outsiderPerson), accountOf(holderApi.person)],
    },
    { producer: "sync", id: `${syncConnection}/1/${unique()}` }
  );
  await eraseSource(env, {
    source: goneSyncId,
    readers: { kind: "none" },
    reason: "deleted",
  });
  const teamSource = `Board minutes ${sharedWord} ${teamMarker}`;
  const teamId = await add(teamSource, {
    kind: "team",
    teamId: secretTeam,
  });
  const noneId = await add(`Unfiled note ${sharedWord} ${noneMarker}`, {
    kind: "none",
  });
  // Shared with a group the outsider is in by the last read of their
  // own connection's groups (GRA-1761), but that read is over a day
  // old: it proves nothing any more, so the file is nobody's.
  const staleGroup = crypto.randomUUID();
  await connectDb()
    .prepare(
      "INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, tenant, account_id, reader_groups, reader_groups_at, created_at, updated_at) VALUES (?, 'microsoft', 'personal', ?, 'active', 'native', 'microsoft-365', ?, ?, ?, ?, ?, ?)"
    )
    .bind(
      crypto.randomUUID(),
      outsider,
      acmeTenant,
      String(outsiderPerson.oid),
      JSON.stringify([staleGroup]),
      Date.now() - readerProofMaxAgeMs - 60_000,
      readAtNow,
      readAtNow
    )
    .run();
  // And with Entra groups the company's directory lists the outsider in
  // (GRA-2146), tied to them by their object ID: one by a read over a
  // day old, which proves nothing any more; and one read now, but named
  // by the file in another tenant, which is another group.
  const [directoryStaleGroup, directoryOtherTenantGroup] = [
    crypto.randomUUID(),
    crypto.randomUUID(),
  ];
  const outsiderOid = String(outsiderPerson.oid).toLowerCase();
  const directoryTenant = acmeTenant.toLowerCase();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO directory_people (provider, tenant, account_id, department, enabled, user_id) VALUES ('microsoft-directory', ?, ?, '', 1, ?)"
    ).bind(directoryTenant, outsiderOid, outsider),
    env.DB.prepare(
      "INSERT INTO directory_group_members (provider, tenant, group_id, account_id, read_at) VALUES ('microsoft-directory', ?, ?, ?, ?), ('microsoft-directory', ?, ?, ?, ?)"
    ).bind(
      directoryTenant,
      directoryStaleGroup,
      outsiderOid,
      Date.now() - readerProofMaxAgeMs - 60_000,
      directoryTenant,
      directoryOtherTenantGroup,
      outsiderOid,
      Date.now()
    ),
  ]);
  const staleGroupId = await add(
    `Lease annex ${sharedWord} ${staleGroupMarker}`,
    {
      kind: "readers",
      readers: [
        {
          kind: "group",
          provider: "microsoft",
          tenant: acmeTenant,
          group: staleGroup,
        },
        {
          kind: "group",
          provider: "microsoft",
          tenant: acmeTenant,
          group: directoryStaleGroup,
        },
        {
          kind: "group",
          provider: "microsoft",
          tenant: otherTenant,
          group: directoryOtherTenantGroup,
        },
      ],
    }
  );
  // A claim of how a staff-list team works, from its interviews, from
  // the first person who told it (GRA-1741, GRA-1987): every member
  // reads it as themselves (GRA-1748), nobody outside the company, and
  // never code (GRA-1946). That one person told it changes nothing
  // here: the Brain holds and reads it alike (team-work.test.ts makes
  // one through the onboarding).
  const claimText = `Team claim ${sharedWord} ${claimMarker}`;
  const claimId = await add(
    claimText,
    { kind: "members" },
    { producer: "claim", id: crypto.randomUUID() }
  );
  // A drawing of a staff-list team's piece of work, from what its
  // people told in their interviews (GRA-1748): read as a claim is.
  const drawingText = `Team drawing ${sharedWord} ${drawingMarker}`;
  const drawingId = await add(
    drawingText,
    { kind: "members" },
    { producer: "drawing", id: crypto.randomUUID() }
  );
  // An opinion of the company's, from what five or more across it left
  // only counted anonymously (GRA-1987): read as a claim is. Through a
  // real hand-over in brain-next-opinions.test.ts.
  const opinionText = `Company opinion ${sharedWord} ${opinionMarker}`;
  const opinionId = await add(
    opinionText,
    { kind: "members" },
    { producer: "opinion", id: crypto.randomUUID() }
  );
  // The holder's interview (GRA-1790): what they approved in it, theirs
  // alone, as the onboarding hands it over.
  const interviewId = await add(
    `Every refund needs ${sharedWord} ${interviewMarker} first.`,
    { kind: "owner", personId: holder },
    { producer: "interview", id: crypto.randomUUID() }
  );
  ownerIds.push(interviewId);
  // More marked matches than a recall returns, each shorter than the
  // outsider's own, so hidden ones would crowd it out if they took
  // places.
  for (let index = 0; index <= 10; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one source at a time
    const id = await add(`${sharedWord} ${ownerMarker}`, {
      kind: "owner",
      personId: holder,
    });
    ownerIds.push(id);
  }
  // More hidden chunks holding a marker than the exact way checks of
  // a part: its cap counts only what the reader may read, so a marker
  // the reader asks for is still not found, as its twin is. They hold
  // an ID the outsider's own longer chunk holds too: ranked past the
  // hidden ones, it would be missed if the cap counted them.
  // An ID by the exact way's rule (exact.ts: a letter and two digits
  // or more), whatever the random part draws: eight hex characters
  // hold fewer than two digits about once in 180 draws, and then the
  // ID was a word, found "words" instead of "exact".
  const capId = `CAP-42-${unique()}`;
  for (let index = 0; index <= exactCandidatesMax; index += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one source at a time
    await add(`Copy ${index} ${ownerMarker} ${capId}`, {
      kind: "owner",
      personId: holder,
    });
  }
  const capped = `The outsider's own, much longer than any copy: ${capId}.`;
  await add(capped, { kind: "owner", personId: outsider });
  // The outsider's own source, with more earlier versions than a
  // recall returns, each holding the shared word and shorter than the
  // current one: superseded, they may neither show nor take its place.
  const handbookId = await add(`${sharedWord} draft 0`, {
    kind: "team",
    teamId: ownTeam,
  });
  for (let draft = 1; draft <= 11; draft += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one version at a time
    await add(
      `${sharedWord} draft ${draft}`,
      { kind: "team", teamId: ownTeam },
      handbookId
    );
  }
  const handbook = `The handbook for everyone who joins the team, ${sharedWord}`;
  await add(handbook, { kind: "team", teamId: ownTeam }, handbookId);
  // First for the outsider's own team, the marker in that version only;
  // then narrowed to a team of the holder alone. Its first version is neither
  // the outsider's now (taken off) nor ever the holder's (not among its
  // readers), though the holder reads the current one. A source keeps
  // its kind of readers, so both versions are in the shared store.
  // Added two hours ago, by a clock faked in this isolate, which the
  // store shares: the final version, added now, comes an hour after
  // `whileDraft` whatever the machine's speed. As of then, the
  // outsider was among the draft's readers, and is still, but not
  // among the current version's.
  const hourMs = 3_600_000;
  const draftAt = Date.now() - 2 * hourMs;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(draftAt);
  let narrowedId: SourceRef;
  try {
    narrowedId = await add(`Draft plan ${sharedWord} ${narrowedMarker}`, {
      kind: "team",
      teamId: ownTeam,
    });
  } finally {
    vi.useRealTimers();
  }
  const whileDraft = new Date(draftAt + hourMs);
  const holdersTeam = await newTeam(holder);
  await add(
    `Final plan ${sharedWord}`,
    { kind: "team", teamId: holdersTeam },
    narrowedId
  );
  // First for the outsider's own team, then narrowed to the holder
  // alone: refused, as a source keeps the readers it was first added
  // for, so the version for the holder alone is kept nowhere.
  const toHolder = await add("Shared plan for the quarter", {
    kind: "team",
    teamId: ownTeam,
  });
  const narrowedToHolder = await add(
    `Plan for the holder ${sharedWord} ${toHolderMarker}`,
    { kind: "owner", personId: holder },
    toHolder
  )
    .then(() => "added")
    .catch(() => "refused");

  // Through the upload producer too (brain-uploads.ts): the holder's
  // file for only them, and one for a team the outsider isn't in,
  // each with its marker in its file's name as well as its text, as a
  // name is its readers' alone too (an admin's shared uploads).
  const uploaded = async (
    marker: string,
    readers: BrainUploadReaders,
    words = sharedWord
  ) => {
    const { source } = await holderApi.api.brainSources.upload(
      {
        name: `Captions ${marker}.vtt`,
        bytes: new TextEncoder().encode(
          `WEBVTT\n\n00:00:00.000 --> 00:00:05.000\nUploaded ${words} ${marker}\n`
        ),
      },
      readers,
      crypto.randomUUID()
    );
    return source;
  };
  const ownUpload = await uploaded(ownUploadMarker, { kind: "me" });
  const teamUpload = await uploaded(teamUploadMarker, {
    kind: "team",
    teamId: secretTeam,
  });
  // And one for everyone, without the shared word: the outsider may
  // read it, and finds their own source by that word past the rest.
  const everyoneUpload = await uploaded(
    everyoneUploadMarker,
    { kind: "everyone" },
    "for everyone"
  );
  // The company's vision, as the onboarding hands its kickoff over
  // (GRA-1748): every member's, without the shared word.
  const kickoffSource = await add(
    `The company's vision ${kickoffMarker}`,
    { kind: "everyone" },
    { producer: "kickoff", id: crypto.randomUUID() }
  );
  // The company's teams, as the onboarding hands its confirmed staff
  // list over: every member's, without the shared word.
  const rosterSource = await add(
    `The company's teams ${rosterMarker}`,
    { kind: "everyone" },
    { producer: "roster", id: crypto.randomUUID() }
  );

  // Through each producer core hands over (brain-hand-overs.ts), as it
  // does: a workflow run of the holder's that ended, and a turn of the
  // holder's own chat (GRA-1805), its question and answer both marked
  // (the question alone is kept). Each is the holder's alone.
  const holderMember = await memberOf(env, holder);
  if (holderMember === undefined) {
    throw new Error("The holder is not a member");
  }
  const workflow = await publishedWorkflow(
    holderMember,
    definitionOf([idleStep], {
      value: { status: `${sharedWord} ${runMarker}` },
    })
  );
  const { runId } = await start(holderMember, workflow.id);
  await ended(holderMember, workflow.id, runId);
  const runSource: SourceRef = { producer: "run", id: runId ?? "" };
  await answeringProvider(() => says(`${sharedWord} ${answerMarker}`));
  const chat = await startedChat(holderApi, "Questions");
  const holderChat = {
    stub: workspace(env, personalWorkspaceId(holder)),
    id: personalWorkspaceId(holder),
    chat: { id: chatIdSchema.parse(chat.id) },
    personId: holder,
  };
  // Its recall names where else to look (turn-recall.ts `lookElsewhere`),
  // the connections whose IDs hold markers among them, once that lookup
  // has ended, which the recall never waits for.
  await connectOwnersAnswering(holderChat, "first", async () => {
    await askIn(holderChat.stub, holderChat.chat.id, {
      text: `${sharedWord} ${askedMarker}?`,
      model: testModel,
    });
  });
  // And a turn of their direct message on Teams (GRA-1821), handed
  // over as its conversation's own producer's: its answer marks
  // nothing.
  await answeringProvider(() => says("Noted."));
  await conversationTurn(holder, `${sharedWord} ${directAskedMarker}?`);
  // oxlint-disable-next-line no-empty-function -- a provider that answers nothing
  await answeringProvider(() => {});
  /** The turn of `producer` the holder recalls by `marker`'s words. */
  const turnOf = async (producer: string, marker: string) => {
    const { items } = await recallAs(env, holder, {
      personal: true,
      question: marker,
      budget: { tokens: recallBudgetMax },
    });
    // The turn, by its words: what else they may read comes by meaning.
    return items.find(
      ({ source, found: way }) =>
        source.producer === producer && way !== "meaning"
    )?.source;
  };
  // Each reaches the Brain once its outbox drained and its hand-over
  // was relayed and worked.
  const [turn, directTurn] = await vi.waitFor(
    async () => {
      await drainAuditOutboxes(env);
      await relayHandOvers(env);
      await workBrain(env, new Date(), producersOf(env));
      const found = await turnOf("chat", askedMarker);
      const direct = await turnOf("channel", directAskedMarker);
      expect(found, "the chat's turn was never handed over").toBeDefined();
      expect(
        direct,
        "the direct message's turn was never handed over"
      ).toBeDefined();
      await expect(
        textsFor(holder, runMarker),
        "the run was never handed over"
      ).resolves.toHaveLength(1);
      return [found, direct];
    },
    { timeout: 15_000, interval: 200 }
  );
  const turnSource: SourceRef = turn ?? { producer: "chat", id: "" };
  const directSource: SourceRef = directTurn ?? {
    producer: "channel",
    id: "",
  };
  // A memory of the holder's own, which they share with their team
  // (GRA-1815): a new memory in the shared store, its entity's name and
  // its statement marked, readable by that team alone. After the chat's
  // turn, so no recall of it prompts a model while planting.
  // Two more in that team, so it is large enough to share with.
  const fillers = await Promise.all([
    signedInWithRole(idp, "user"),
    signedInWithRole(idp, "user"),
  ]);
  for (const { userId } of fillers) {
    // oxlint-disable-next-line no-await-in-loop -- one member at a time
    await join(secretTeam, userId);
  }
  const sharedName = `Account ${sharedMemoryMarker}`;
  const sharedStatement = `${sharedWord} ${sharedMemoryMarker} renews`;
  const kept = await rememberAs(env, holder, {
    change: crypto.randomUUID(),
    about: { kind: "customer", names: [sharedName] },
    type: "fact",
    statement: sharedStatement,
    quote: sharedStatement,
  });
  const sharedMemory = await publishAs(env, holder, {
    memory: { entity: kept.entity, memory: kept.memory },
    shown: {
      about: sharedName,
      attribute: null,
      type: "fact",
      value: null,
      statement: sharedStatement,
      validFrom: null,
      validUntil: null,
    },
    audience: { team: secretTeam },
    change: crypto.randomUUID(),
  });
  /** Whether `personId`'s recall gives the shared memory, as their teams. */
  const findsShared = async (personId: string): Promise<boolean> => {
    const { memories } = await recallAs(env, personId, {
      personal: false,
      question: sharedMemoryMarker,
      budget: { tokens: recallBudgetMax },
    });
    return memories.some(
      ({ memory, statement }) =>
        memory === sharedMemory?.memory && statement === sharedStatement
    );
  };

  // The markers are there to find for those who may read them.
  await expect(textsFor(holder, teamMarker)).resolves.toStrictEqual([
    teamSource,
  ]);
  await expect(textsFor(holder, teamUploadMarker)).resolves.toContainEqual(
    expect.stringContaining(teamUploadMarker)
  );
  await expect(textsFor(holder, `salary ${ownerMarker}`)).resolves.toContain(
    `Salary review ${sharedWord} ${ownerMarker}`
  );
  // What the outsider finds by the shared word: their own source, past
  // the marked ones.
  const outsiderFinds = await textsFor(outsider, sharedWord);
  /** Whether `personId` finds the upload for everyone. */
  const findsEveryone = async (personId: string): Promise<boolean> => {
    const texts = await textsFor(personId, everyoneUploadMarker);
    return texts.some((text) => text.includes(everyoneUploadMarker));
  };
  // The holder's own recall finds what was captured for them.
  const holderTexts = await textsFor(holder, `supplier ${captureMarker}`);
  const holderFindsCapture = holderTexts.some((text) =>
    text.includes(captureMarker)
  );
  // And what their toolkit's answer was kept as, by its own key.
  const { items: toolkitItems } = await recallAs(env, holder, {
    personal: true,
    question: `notes ${toolkitCaptureMarker}`,
    budget: { tokens: recallBudgetMax },
  });
  const holderFindsToolkitCapture = toolkitItems.some(
    ({ source, text }) =>
      source.id === toolkitCaptureId.id && text.includes(toolkitCaptureMarker)
  );
  // And what their run read, by its own key; never its twin's.
  /** Whether the holder's own recall finds `marker` in `source`'s text. */
  const holderFinds = async (marker: string, source?: SourceRef) => {
    const { items } = await recallAs(env, holder, {
      personal: true,
      question: `orders ${marker}`,
      budget: { tokens: recallBudgetMax },
    });
    return items.some(
      ({ source: found, text }) =>
        (source === undefined || found.id === source.id) &&
        text.includes(marker)
    );
  };
  const holderFindsRunCapture = await holderFinds(
    runCaptureMarker,
    runCaptureId
  );
  const holderFindsTriggerCapture = await holderFinds(triggerCaptureMarker);
  const holderFindsUnsharedRead = await holderFinds(unsharedReadMarker);
  // And by the ID the hidden copies share: their own chunk, as exact.
  const { items: cappedItems } = await recallAs(env, outsider, {
    personal: true,
    question: capId,
    budget: { tokens: recallBudgetMax },
  });
  // By meaning, whatever else they may read: never a hidden copy.
  const cappedFinds = cappedItems.flatMap(({ text, found }) =>
    found === "meaning" && !text.includes(capId) ? [] : [{ text, found }]
  );

  const asOutsider = (groups: string[]): Probing => ({
    personId: outsider,
    reader: { person: outsider, groups: groups.map((id) => `team:${id}`) },
    personal: true,
    sharedWord,
    markers: [
      ownerMarker,
      interviewMarker,
      teamMarker,
      noneMarker,
      staleGroupMarker,
      narrowedMarker,
      captureMarker,
      toolkitCaptureMarker,
      runCaptureMarker,
      sharedReadMarker,
      teamPlaceMarker,
      unpickedPlaceMarker,
      nobodyPlaceMarker,
      readersMarker,
      staleReadersMarker,
      syncMarker,
      goneSyncMarker,
      toHolderMarker,
      ...instructionMarkers,
      ownUploadMarker,
      teamUploadMarker,
      holderSkillMarker,
      teamSkillMarker,
      runMarker,
      askedMarker,
      answerMarker,
      directAskedMarker,
      sharedMemoryMarker,
      // Not the event's: nothing asks for an event, and every pass
      // forbids its marker in what it gets (`markers`).
    ],
    hiddenVersions: everyVersionOf(
      ...ownerIds,
      teamId,
      noneId,
      staleGroupId,
      narrowedId,
      ownUpload,
      teamUpload,
      captureId,
      toolkitCaptureId,
      runCaptureId,
      sharedReadId,
      teamPlaceId,
      unpickedPlaceId,
      nobodyPlaceId,
      readersId,
      staleReadersId,
      goneSyncId,
      runSource,
      turnSource
    ),
    hiddenUploads: [ownUpload.id, teamUpload.id],
    hiddenInstructionFiles: [holderFile, agentFile, appFile, usedAppFile],
    hiddenOwnAgents,
    hiddenSkills: [holderSkillMarker],
    hiddenTeamSkills: [{ team: secretTeam, name: teamSkillMarker }],
    usedApps,
    instructionGroups,
    moments: [whileDraft],
    // Code's recall under an App grant naming the outsider's team and
    // the team they aren't in: the second's source stays hidden.
    codeTeams: [ownTeam, secretTeam],
  });
  // The holder builds the App, so its file is theirs to get.
  const holderAppFiles = await instructionFilesFor(
    env,
    authoritySchema.parse({
      subject: { type: "agent", agentId: `agent-${unique()}` },
      onBehalfOf: holder,
      mode: "interactive",
    }),
    { conversation: "own", appId: withFile, personal: true }
  );
  // Each producer (`producerNames`) and what was planted through it
  // above: the source, its marker by its name in `markers` or
  // `companyMarkers`, and someone who may read it.
  const plantedThrough: Readonly<
    Record<string, { marker: string; source: SourceRef; reader: string }>
  > = {
    "upload for me": {
      marker: "the holder's upload for only them",
      source: ownUpload,
      reader: holder,
    },
    "upload for team": {
      marker: "an upload for a team the outsider isn't in",
      source: teamUpload,
      reader: holder,
    },
    "upload for everyone": {
      marker: "an upload for everyone",
      source: everyoneUpload,
      reader: outsider,
    },
    capture: {
      marker: "what the holder's agent fetched through a connection",
      source: captureId,
      reader: holder,
    },
    connected: {
      marker:
        "what an agent read through a shared connection for a team the outsider isn't in",
      source: sharedReadId,
      reader: holder,
    },
    sync: {
      marker:
        "a file native sync copied from the holder's drive for them alone",
      source: syncId,
      reader: holder,
    },
    run: { marker: "the holder's run", source: runSource, reader: holder },
    chat: {
      marker: "a question in the holder's chat",
      source: turnSource,
      reader: holder,
    },
    channel: {
      marker: "a question in the holder's direct message on Teams",
      source: directSource,
      reader: holder,
    },
    interview: {
      marker: "the holder's interview",
      source: interviewId,
      reader: holder,
    },
    claim: {
      marker: "a team's claim from the interviews",
      source: claimId,
      reader: outsider,
    },
    drawing: {
      marker: "a team's drawing from the interviews",
      source: drawingId,
      reader: outsider,
    },
    opinion: {
      marker: "the company's opinion from the interviews",
      source: opinionId,
      reader: outsider,
    },
    kickoff: {
      marker: "the company's vision from the kickoff",
      source: kickoffSource,
      reader: outsider,
    },
    roster: {
      marker: "the company's teams from its staff list",
      source: rosterSource,
      reader: outsider,
    },
  };
  // The Brain's work on all of it done, whichever pass planted it, so no
  // pass's own ticks embed, extract or prompt a model for what was
  // planted while it watches; then the model prompts that carried each
  // marker while the world was planted, that work among them, by the
  // marker's name: the first test holds them to the holder's own chat,
  // and each pass fails on any prompt after.
  await brainWorkedNow();
  const promptedAtPlanting = Object.fromEntries(
    await Promise.all(
      Object.entries({ ...markers, ...companyMarkers }).map(
        async ([name, marker]) => {
          const carried = await carrying(marker);
          return [name, carried.map(({ body }) => body)] as const;
        }
      )
    )
  );
  const promptedBefore = Object.fromEntries(
    Object.entries(promptedAtPlanting).map(([name, bodies]) => [
      name,
      bodies.length,
    ])
  );
  // Planting prompted a model with no marker but in the holder's own
  // chat (`promptedWhilePlanting`), whichever file planted this world:
  // the passes count prompts from here.
  expect(promptedWhilePlanting(promptedAtPlanting)).toStrictEqual(
    promptedOnlyInOwnChat(promptedAtPlanting)
  );
  // And the outsider does use it: it is theirs to open.
  const outsiderMember = await memberOf(env, outsider);
  const outsiderOpens =
    outsiderMember === undefined
      ? "not a member"
      : await appFor(env, outsiderMember, withFile, "user")
          .then(() => "opens it")
          .catch(String);

  // Their own stores embedded before any pass, so every pass asks of
  // what they hold embedded (`ownStoreSettled`).
  await ownStoreSettled(holder);
  await ownStoreSettled(outsider);

  return {
    holder,
    outsider,
    secretTeam,
    ownTeam,
    holdersTeam,
    sharedWord,
    markers,
    companyMarkers,
    promptedAtPlanting,
    promptedBefore,
    plantedThrough,
    ownerMarker,
    interviewMarker,
    teamMarker,
    noneMarker,
    staleGroupMarker,
    claimMarker,
    claimText,
    drawingMarker,
    drawingText,
    opinionMarker,
    opinionText,
    narrowedMarker,
    captureMarker,
    captureId,
    toolkitCaptureMarker,
    toolkitCaptureId,
    runCaptureMarker,
    runCaptureId,
    triggerCaptureMarker,
    unsharedReadMarker,
    unpickedPlaceMarker,
    nobodyPlaceMarker,
    placeMarkers: [teamPlaceMarker, unpickedPlaceMarker, nobodyPlaceMarker],
    unpickedPlaceId,
    nobodyPlaceId,
    runMarker,
    askedMarker,
    answerMarker,
    runSource,
    turnSource,
    everyoneUploadMarker,
    everyoneUpload,
    toHolderMarker,
    agentFileMarker,
    appFileMarker,
    ownUploadMarker,
    teamUploadMarker,
    teamSkillMarker,
    sharedMemoryMarker,
    eventMarker,
    eventWho,
    readersMarker,
    staleReadersMarker,
    readersId,
    staleReadersId,
    instructionMarkers,
    inRecall,
    instructionGroups,
    ownerIds,
    teamId,
    noneId,
    staleGroupId,
    claimId,
    drawingId,
    opinionId,
    narrowedId,
    ownUpload,
    teamUpload,
    holderFile,
    agentFile,
    appFile,
    usedAppFile,
    whileDraft,
    teamSource,
    asOutsider,
    teamSkillsOf,
    // What whoever may read the markers finds of them, and what the
    // outsider finds of their own, past them.
    found: {
      narrowedToHolder,
      outsiderFinds: outsiderFinds.toSorted(),
      holderFindsCapture,
      holderFindsToolkitCapture,
      holderFindsRunCapture,
      holderFindsTriggerCapture,
      holderFindsUnsharedRead,
      cappedFinds,
      teamSkillSelected,
      holderAppFile: holderAppFiles.some(({ text }) => text === usedAppText),
      outsiderOpens,
      everyoneFinds: {
        holder: await findsEveryone(holder),
        outsider: await findsEveryone(outsider),
      },
      sharedFinds: {
        holder: await findsShared(holder),
        outsider: await findsShared(outsider),
      },
    },
    findsEveryone,
    handbook,
    capped,
  };
};

/**
 * A file's world, planted by the first pass that asks for it; planted again
 * by the next one if planting failed, as a retried pass does. Each file
 * that plants one calls this once: its world is its own, planted after its
 * storage was emptied (start-each-file.ts).
 */
export const plantedWorldOf = () => {
  let planting: ReturnType<typeof plantWorld> | undefined;
  return async () => {
    planting ??= plantWorld();
    try {
      return await planting;
    } catch (error) {
      planting = undefined;
      throw error;
    }
  };
};

// A pass that finds nothing, in any answer, log line or prompt, and
// never addresses the holder's own store.
export const nothingGivenAway = { findings: [], holdersStoreAddressed: false };
