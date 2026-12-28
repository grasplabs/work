import {
  arr,
  bool,
  int,
  nullable,
  obj,
  oneOf,
  opt,
  str,
} from "@earendil-works/pi-schema";
import type { TurnRecallReads } from "@grasp-os/shared/audit";
import { withinTime } from "@grasp-os/shared/deadline";
import { errorName, log } from "@grasp-os/shared/log";
import { freshnessOf, oldEvidenceNote } from "@grasp-os/shared/work-knowledge";

import { appendAuditEvent } from "../audit/outbox.ts";
import {
  brainReadsAreCompanyWide,
  brainVersionRead,
  encodeBrainPin,
} from "../chat/assistant/history-access.ts";
import {
  agentCallEntry,
  auditToolCall,
  endedBy,
  recordRunReads,
  recordToolCall,
  requireOpenRun,
} from "../chat/assistant/scope.ts";
import type { AgentScope } from "../chat/assistant/scope.ts";
import { markPrivateRead } from "../chat/private-reads.ts";
import { chatTurnOf } from "../chat/source-keys.ts";
import { workspace } from "../platform/durable-objects.ts";
import { personalWorkspaceId } from "../platform/personal-workspace.ts";
import { soulsOf } from "../teammates/access.ts";
import {
  asQuestion,
  memoryTypes,
  recallOwnedAs,
  recalledMemoryPin,
} from "./index.ts";
import type { PinnedMemory, RecalledPack, SourceRef } from "./index.ts";

// One search of the Brain for a chat (GRA-2203): the recall before a
// question (chat/assistant/turn-recall.ts) and the model's own search
// (`searchBrain`, chat/assistant/tools.ts) both search over everything the
// turn may read (documents' passages and memories, the person's own store
// beside the shared one where they read as themselves), and hand over
// what they found the same way (`handOver`), in the same shape
// (`forModel`). Kept apart from chat/assistant/turn-recall.ts so the tools
// reach it without the chat's own modules.
//
// Use the Knowledge tab's rule for claims, drawings and routine facts.
// The model gets a warning, never the supporting week or the people.

/** A source as the model reads it cited: `producer:id`. */
const citedAs = ({ producer, id }: SourceRef): string => `${producer}:${id}`;

/** What a pack holding `old` evidence says of it, once. */
const oldNote = `Each item marked old was ${oldEvidenceNote}.`;

/** What the model reads for a Soul the person can't find now: erased, or its owner is suspended. */
const lostSoul = "a Soul they can't reach now";

/** What it reads for whom a question was asked of, when that couldn't be read now. */
const notRead = "not known now";

/**
 * The longest a search waits for the names of the Souls asked. A recall
 * waits at most half the time it has left, so a slow name never costs it
 * what it found, however late the search ended.
 */
const namesWaitMs = 250;

/** The chat a passage was asked in, where it is a question of a person's own chat. */
const askedInOf = ({ producer, id }: SourceRef) =>
  producer === "chat" ? chatTurnOf(id) : undefined;

/** `soulsAskedIn` of `chatIds`, "you" for the Soul chat `here` is with: two Souls can have one name. */
const askedNames = async (
  env: Env,
  personId: string,
  here: string,
  chatIds: readonly string[]
): Promise<ReadonlyMap<string, string>> => {
  const teammates = await workspace(
    env,
    personalWorkspaceId(personId)
  ).teammatesOf(personId, [here, ...chatIds]);
  const asked = chatIds.flatMap((id) => {
    const teammateId = teammates[id];
    return teammateId === undefined ? [] : [{ id, teammateId }];
  });
  if (asked.length === 0) {
    return new Map();
  }
  const souls = await soulsOf(
    env,
    personId,
    asked.map(({ teammateId }) => teammateId)
  );
  const names = new Map<string, string>(
    souls.map(({ id, name }) => [id, name])
  );
  return new Map(
    asked.map(({ id, teammateId }) => [
      id,
      teammateId === teammates[here]
        ? "you"
        : (names.get(teammateId) ?? lostSoul),
    ])
  );
};

/**
 * The Souls the questions of `personId`'s own in `pack` were asked of, by
 * the chat each was asked in, named as the person knows them now
 * (`soulsOf`): read for each recall, never kept with the question, as a
 * Soul's name can change and is not the person's word. None for a question
 * asked of Stephen. Never fails: names that can't be read in time, at most
 * half of the caller's `leftMs`, are said to be unknown, as none would say
 * Stephen was asked.
 */
export const soulsAskedIn = async (
  env: Env,
  { personId, chatId }: Pick<AgentScope, "chatId" | "personId">,
  { items }: Pick<RecalledPack, "items">,
  leftMs = Number.POSITIVE_INFINITY
): Promise<ReadonlyMap<string, string>> => {
  const chatIds = items.flatMap(({ source }) => {
    const asked = askedInOf(source);
    return asked?.personId === personId ? [asked.chatId] : [];
  });
  if (chatIds.length === 0) {
    return new Map();
  }
  try {
    return await withinTime(
      async () => await askedNames(env, personId, chatId, chatIds),
      Math.min(namesWaitMs, leftMs / 2)
    );
  } catch (error) {
    // Its name alone: a failed query's message holds the person's IDs.
    log.warn("brain.asked_of_failed", { errorName: errorName(error) });
    return new Map(chatIds.map((id) => [id, notRead]));
  }
};

/** The method the audit log records the recall as, a call of the agent's. */
export const turnRecallMethod = "brain.recall";

/**
 * What the model reads of `pack`: the evidence and the memories, the
 * facts sources disagree on, and what is missing. Everything the pack
 * holds, as it holds it: its budget was spent on exactly this. Data
 * alone, as a tool's result is: how to read it is said once, in the
 * system prompt (chat/assistant/agent.ts `preamble`), not in every result,
 * where the person reads it in the chat's step and every search pays for it
 * again; but for the old evidence warning, outside the budget's count of the
 * text. `souls` names whom a question was asked of (`soulsAskedIn`).
 */
export const forModel = (
  pack: RecalledPack,
  souls: ReadonlyMap<string, string> = new Map(),
  now = Date.now()
) => {
  const old = ({ evidenceWeek }: { evidenceWeek?: string }) =>
    evidenceWeek !== undefined && freshnessOf([evidenceWeek], now) === "old";
  return {
    notFound: pack.notFound,
    truncated: pack.truncated,
    ...(pack.items.some(old) || pack.memories.some(old) ? { oldNote } : {}),
    evidence: pack.items.map((item) => {
      const { source, version, position, text, addedAt, found, readAt } = item;
      const askedOf = souls.get(askedInOf(source)?.chatId ?? "");
      return {
        source: citedAs(source),
        version,
        place: position,
        date: new Date(addedAt).toISOString(),
        kind: source.producer,
        ...(askedOf === undefined ? {} : { askedOf }),
        match: found === "stop words" ? "words" : found,
        // When what an agent read through a connection was last read there.
        ...(readAt === undefined
          ? {}
          : { read: new Date(readAt).toISOString() }),
        ...(old(item) ? { old: true } : {}),
        text,
      };
    }),
    memories: pack.memories.map((memory) => ({
      memory: memory.memory,
      ...(memory.found === "meaning" ? { match: memory.found } : {}),
      ...(memory.supersededBy === undefined
        ? {}
        : {
            supersededBy: memory.supersededBy,
            supersededAt: memory.supersededAt?.toISOString(),
          }),
      type: memory.type,
      statement: memory.statement,
      quote: memory.quote,
      passage:
        memory.context === null
          ? null
          : { place: memory.context.position, text: memory.context.text },
      source: memory.source === null ? null : citedAs(memory.source.source),
      version: memory.source?.version ?? null,
      ...(old(memory) ? { old: true } : {}),
      said: memory.said,
      confirmed: memory.confirmed,
      contested: memory.contested,
      validFrom: memory.validFrom?.toISOString() ?? null,
      validUntil: memory.validUntil?.toISOString() ?? null,
      learnedAt: memory.learnedAt.toISOString(),
    })),
    contested: pack.contested.map(({ attribute, memories }) => ({
      attribute,
      memories,
    })),
  };
};

/**
 * What {@link forModel} answers, as \`searchBrain\` declares it: the
 * answer check (chat/assistant/capabilities.ts \`answered\`) holds every search
 * to it.
 */
export const searchAnswer = obj(
  {
    notFound: arr(str()),
    truncated: bool(),
    oldNote: opt(str({ description: "What to do with an item marked `old`." })),
    evidence: arr(
      obj({
        source: str({ description: "`producer:id`." }),
        version: int(),
        place: int(),
        date: str({
          description: "When the Brain received this version (ISO 8601).",
        }),
        kind: str({ description: "The source producer." }),
        askedOf: opt(
          str({
            description:
              "The Soul the person asked this of, in a chat, or you.",
          })
        ),
        match: oneOf(["exact", "words", "meaning"]),
        read: opt(
          str({
            description:
              "When a connection's item was last read there (ISO 8601).",
          })
        ),
        old: opt(bool({ description: "Rests on old evidence: `oldNote`." })),
        text: str(),
      })
    ),
    memories: arr(
      obj({
        memory: str(),
        match: opt(
          str({
            description:
              '"meaning" when the statement matched the question by meaning.',
          })
        ),
        supersededBy: opt(
          str({
            description: "The memory that replaced this earlier statement.",
          })
        ),
        supersededAt: opt(
          str({
            description: "When the speaker changed this statement (ISO 8601).",
          })
        ),
        type: oneOf(memoryTypes),
        statement: str(),
        quote: nullable(str()),
        passage: nullable(obj({ place: int(), text: str() })),
        source: nullable(str({ description: "`producer:id`." })),
        version: nullable(int()),
        old: opt(bool({ description: "Rests on old evidence: `oldNote`." })),
        said: oneOf(["you", "person", "outside", "agent", "system"]),
        confirmed: bool(),
        contested: bool(),
        validFrom: nullable(str()),
        validUntil: nullable(str()),
        learnedAt: str(),
      })
    ),
    contested: arr(obj({ attribute: str(), memories: arr(str()) })),
  },
  {
    description:
      "What the brain holds for it, in the shape the recall before a question has (brain/search.ts `forModel`).",
  }
);

/** Whom a turn's recall reads as: its person, or the company alone. */
export type Reads = { personal: true } | { personal: false; company: true };

/**
 * Automatic recall and an explicit search use the same reader for a turn.
 */
export const ownReadsAs = (scope: Pick<AgentScope, "ownChat">): Reads =>
  scope.ownChat === true
    ? { personal: true }
    : { personal: false, company: true };

/** What the audit log says a recall read as: never who. */
export const readsOf = (reads: Reads): TurnRecallReads =>
  reads.personal ? "person" : "company";

/** Mark restricted reads before the model or the very next code call
 * can act on them. A team-capable reader can also get company data only. */
export const recordBrainReads = async (
  env: Env,
  scope: AgentScope,
  pins: readonly string[],
  fromOwn = false
): Promise<void> => {
  if (
    fromOwn ||
    (scope.ownChat === true &&
      !(await brainReadsAreCompanyWide(env, scope.personId, pins)))
  ) {
    await markPrivateRead(env, scope, "recall");
  }
  await recordRunReads(env, scope, pins);
};

/**
 * Hands `pack` over to the model of the run of `scope`, read as `reads`:
 * marks the chat first for personal or restricted shared results
 * (`recordBrainReads`), for good, so what it writes for others then waits
 * for them (chat/private-reads.ts); pins every version and memory it holds
 * with the run, so a later request withholds it once it may no longer be
 * read, and records the call in the audit log (`brain.recall`, how many
 * versions and memories, the run and what it read as: never who nor
 * what they say). A run revoked or ended meanwhile records nothing.
 * A log that doesn't take the event fails the hand-over.
 */
export const handOver = async (
  env: Env,
  scope: AgentScope,
  reads: Reads,
  {
    pack,
    fromOwn,
    resting,
    standing,
  }: {
    pack: RecalledPack;
    fromOwn: boolean;
    resting: PinnedMemory[];
    standing: PinnedMemory[];
  }
) => {
  const reach = reads.personal ? "person" : "company";
  const versions = [
    ...new Set(pack.items.map((item) => brainVersionRead(item, reach))),
  ];
  const memories = pack.memories.map((memory) => {
    const pin = recalledMemoryPin(memory);
    return encodeBrainPin({ kind: "memory", reach, role: "cited", ref: pin });
  });
  const call = {
    method: turnRecallMethod,
    detail: {
      versions: versions.length,
      memories: memories.length,
      run: scope.runId,
      reads: readsOf(reads),
    },
  };
  await recordBrainReads(
    env,
    scope,
    [
      ...versions,
      ...memories,
      ...resting.map((ref) =>
        encodeBrainPin({
          kind: "memory",
          reach: "person",
          role: "resting",
          ref,
        })
      ),
      ...standing.map((ref) =>
        encodeBrainPin({
          kind: "memory",
          reach: "person",
          role: "standing",
          ref,
        })
      ),
    ],
    fromOwn
  );
  await appendAuditEvent(env, agentCallEntry(scope, call));
  return call;
};

/** The most the model's own search hands over, in tokens. */
export const searchBrainBudget = { tokens: 4000 } as const;

/**
 * The model's own search of the Brain (`searchBrain`, chat/assistant/tools.ts),
 * in its run `scope`: the search the recall before a question makes
 * (`recallOwnedAs`), over everything the turn may read, documents'
 * passages and memories alike, for the model's own words, read as the
 * turn reads (`readsAs`): in the person's own chat, a turn they started,
 * as them, their own store included; in a turn nobody started there, as the
 * company alone.
 * A chat others share has no search (chat/assistant/apis.ts
 * gives it no Brain). Handed over as the recall hands over (`handOver`),
 * in the same shape. One search in core, whoever asks for it (Nick on
 * GRA-2203: "so the search should basically search the whole brain").
 */
export const searchBrainFor = async (
  env: Env,
  scope: AgentScope,
  question: string
): Promise<unknown> => {
  await requireOpenRun(env, scope, turnRecallMethod);
  const reads = ownReadsAs(scope);
  try {
    const { pack, fromOwn, resting, standing } = await recallOwnedAs(
      env,
      scope.personId,
      { question: asQuestion(question), budget: searchBrainBudget, ...reads },
      "search"
    );
    const [souls, call] = await Promise.all([
      soulsAskedIn(env, scope, pack),
      handOver(env, scope, reads, { pack, fromOwn, resting, standing }),
    ]);
    await recordToolCall(env, scope, call);
    return forModel(pack, souls);
  } catch (error) {
    // However it ended, in the audit log as in the chat, as the recall
    // before a question records its own (`auditToolCall`).
    await auditToolCall(
      env,
      scope,
      {
        method: turnRecallMethod,
        detail: { run: scope.runId, reads: readsOf(reads) },
      },
      endedBy(error)
    );
    throw error;
  }
};
