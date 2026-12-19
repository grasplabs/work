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
import { freshnessOf, oldEvidenceNote } from "@grasp-os/shared/work-knowledge";

import {
  agentCallEntry,
  auditToolCall,
  endedBy,
  recordRunReads,
  recordToolCall,
  requireOpenRun,
} from "./agent-scope.ts";
import type { AgentScope } from "./agent-scope.ts";
import { appendAuditEvent } from "./audit-outbox.ts";
import {
  memoryKeyOf,
  memoryTypes,
  recallOwnedAs,
  recallQuestionMaxLength,
} from "./brain.ts";
import type {
  PinnedMemory,
  RecalledMemory,
  RecalledPack,
  SourceRef,
  Withhold,
} from "./brain.ts";
import {
  brainCompanyMemoryRead,
  brainCompanyVersionRead,
  brainMemoryRead,
  brainProfileMemoryRead,
  brainReadsFit,
  brainRestingMemoryRead,
  brainStandingMemoryRead,
  brainVersionRead,
  recalledMemoryPin,
} from "./history-access.ts";
import { onboardingStore } from "./onboarding/store-stub.ts";
import { markPrivateRead } from "./private-reads.ts";

// One search of the Brain for a chat (GRA-2203): the recall before a
// question (turn-recall.ts) and the model's own search (`searchBrain`,
// agent-tools.ts) both search with `recallOwnedAs`, over everything the
// turn may read (documents' passages and memories, the person's own store
// beside the shared one where they read as themselves), and hand over
// what they found the same way (`handOver`), in the same shape
// (`forModel`). Kept apart from turn-recall.ts so the tools reach it
// without the chat's own modules.
//
// A team's claim or drawing, and a routine filed on a drawing, rests on
// what its people told, maybe long ago, though it reads as how the team
// works now. Each one the pack holds is marked `old` where its evidence is
// (`toldStanding`), by the one rule its Knowledge tab and `show_thinking`
// go by (`freshnessOf`, on the week noted with it: onboarding
// brain-intake.ts `intakeOf`), with what to do about it said once, in that
// pack alone. Never how old, whose or how many, and nothing for a pack
// that holds none of them. One the onboarding no longer holds standing
// (falling, or taken out since the Brain found it, as while a withdrawal
// waits on the Brain) is never handed over, nor said to be old: nothing
// it rests on counts any more, so it is withheld before anything is
// packed of what was found, and takes no room nor counts as found.

/** A source as the model reads it cited: `producer:id`. */
const citedAs = ({ producer, id }: SourceRef): string => `${producer}:${id}`;

/** The producers whose sources rest on what a team told (`heardOf`). */
const toldProducers = ["claim", "drawing"] as const;

/** Their sources' keys' prefixes, as the Brain is told it checks them. */
const toldPrefixes = toldProducers.map((producer) => `${producer}:`);

/** `key` (`producer:id`) as a team's claim or drawing, or none for any other source. */
const toldOf = (
  key: string
): { producer: (typeof toldProducers)[number]; id: string } | undefined => {
  const producer = toldProducers.find((each) => key.startsWith(`${each}:`));
  return producer === undefined
    ? undefined
    : { producer, id: key.slice(producer.length + 1) };
};

/**
 * What one search of the Brain for a chat (the recall before a question,
 * or `searchBrain`) reads of the team's claims and drawings it finds, and
 * from it, at `now` (ms): which it withholds (`withhold`, `Withhold`:
 * those the onboarding no longer holds standing, in one read of its store
 * for them alone, and none for a search that found none; again for a
 * pass of the recall before a question before it is handed over;
 * `standingOf` for a profile, packed apart), and which of
 * them, as a pack hands them over, rest on old evidence (`old`, as cited:
 * `citedAs`), by the week that same read gave. Each was read already as
 * the person may read it; only whether it stands, and its week, come
 * back. One standing with no week known is not old, as its Knowledge tab
 * says nothing of it.
 */
export const toldStanding = (env: Env, now: number) => {
  const heard = new Map<string, string | null>();
  const of = async (
    sources: readonly string[]
  ): Promise<ReadonlySet<string>> => {
    const told = sources.flatMap((key) => {
      const source = toldOf(key);
      return source === undefined ? [] : [source];
    });
    if (told.length === 0) {
      return new Set<string>();
    }
    const standing = await onboardingStore(env).heardOf(told);
    for (const [cited, week] of standing) {
      heard.set(cited, week);
    }
    return new Set(told.map(citedAs).filter((cited) => !standing.has(cited)));
  };
  const withhold: Withhold = { prefixes: toldPrefixes, of };
  const old = (pack: RecalledPack): ReadonlySet<string> =>
    new Set(
      [
        ...pack.items.map(({ source }) => source),
        ...pack.memories.flatMap(({ source }) =>
          source === null ? [] : [source.source]
        ),
      ]
        .map(citedAs)
        .filter((cited) => {
          const week = heard.get(cited);
          return (
            week !== undefined &&
            week !== null &&
            freshnessOf([week], now) === "old"
          );
        })
    );
  /** Of `memories` (a person's profile, packed apart), those that stand. */
  const standingOf = async (
    memories: readonly RecalledMemory[]
  ): Promise<RecalledMemory[]> => {
    const withheld = await of(
      memories.flatMap(({ source }) =>
        source === null ? [] : [citedAs(source.source)]
      )
    );
    return memories.filter(
      ({ source }) => source === null || !withheld.has(citedAs(source.source))
    );
  };
  return { withhold, standingOf, old };
};

/** What a pack holding `old` evidence says of it, once. */
const oldNote = `Each item marked old was ${oldEvidenceNote}.`;

/** The method the audit log records the recall as, a call of the agent's. */
export const turnRecallMethod = "brain.recall";

/**
 * `text` as the Brain takes a question: trimmed, cut to the most it takes
 * (`recallQuestionMaxLength`), and well-formed, as half a pair, cut there
 * or typed, is a string the Brain refuses.
 */
export const asQuestion = (text: string): string =>
  text.trim().slice(0, recallQuestionMaxLength).toWellFormed();

/**
 * What the model reads of `pack`: the evidence and the memories, the
 * facts sources disagree on, and what is missing. Everything the pack
 * holds, as it holds it: its budget was spent on exactly this. Data
 * alone, as a tool's result is: how to read it is said once, in the
 * system prompt (agent.ts `preamble`), not in every result, where the
 * person reads it in the chat's step and every search pays for it again;
 * but for what rests on old evidence (`old`, the sources `toldStanding`
 * gives), said only in a pack that holds some, as a flag on each and a
 * note, like `confirmed`, outside the budget's count of the text.
 */
export const forModel = (pack: RecalledPack, old: ReadonlySet<string>) => ({
  notFound: pack.notFound,
  truncated: pack.truncated,
  ...(old.size === 0 ? {} : { oldNote }),
  evidence: pack.items.map(
    ({ source, version, position, text, addedAt, found, readAt }) => ({
      source: citedAs(source),
      version,
      place: position,
      added: new Date(addedAt).toISOString(),
      kind: source.producer,
      match: found === "stop words" ? "words" : found,
      // When what an agent read through a connection was last read there.
      ...(readAt === undefined ? {} : { read: new Date(readAt).toISOString() }),
      ...(old.has(citedAs(source)) ? { old: true } : {}),
      text,
    })
  ),
  memories: pack.memories.map((memory) => ({
    memory: memory.memory,
    type: memory.type,
    statement: memory.statement,
    quote: memory.quote,
    passage:
      memory.context === null
        ? null
        : { place: memory.context.position, text: memory.context.text },
    source: memory.source === null ? null : citedAs(memory.source.source),
    version: memory.source?.version ?? null,
    ...(memory.source !== null && old.has(citedAs(memory.source.source))
      ? { old: true }
      : {}),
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
});

/**
 * What {@link forModel} answers, as \`searchBrain\` declares it: the
 * answer check (agent-capabilities.ts \`answered\`) holds every search to it.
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
        added: str({
          description: "When the Brain received this version (ISO 8601).",
        }),
        kind: str({ description: "The source producer." }),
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
      "What the brain holds for it, in the shape the recall before a question has (brain-search.ts `forModel`).",
  }
);

/** Whom a turn's recall reads as: its person, or the company alone. */
export type Reads = { personal: true } | { personal: false; company: true };

/**
 * Whom a recall reads as in its person's own chat: as them where the
 * answer reaches them alone (`personal`: a turn they started), as the
 * company in one nobody started.
 */
export const ownReadsAs = (personal: boolean): Reads =>
  personal ? { personal: true } : { personal: false, company: true };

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
      !(await brainReadsFit(env, scope.personId, pins)))
  ) {
    await markPrivateRead(env, scope, "recall");
  }
  await recordRunReads(env, scope, pins);
};

/**
 * Hands `pack` over to the model of the run of `scope`, read as `reads`:
 * marks the chat first for personal or restricted shared results
 * (`recordBrainReads`), for good, so what it writes for others then waits
 * for them (private-reads.ts); pins every version and memory it holds
 * with the run, so a later request withholds it once it may no longer be
 * read (a memory of the person's profile, `profile`, as one that is no
 * use of it: history-access.ts `brainProfileMemoryRead`); and records the
 * call in the audit log (`brain.recall`, how many versions and memories,
 * the run and what it read as: never who nor what they say). All before
 * the model gets any of it: a run revoked or ended meanwhile records
 * nothing, and a log that doesn't take the event fails the hand-over. The
 * call, as the chat's line of it shows it.
 */
export const handOver = async (
  env: Env,
  scope: AgentScope,
  reads: Reads,
  {
    pack,
    fromOwn,
    profile,
    resting,
    standing,
  }: {
    pack: RecalledPack;
    fromOwn: boolean;
    resting: PinnedMemory[];
    standing: PinnedMemory[];
    profile: ReadonlySet<string>;
  }
) => {
  const versions = [
    ...new Set(
      pack.items.map((item) =>
        reads.personal ? brainVersionRead(item) : brainCompanyVersionRead(item)
      )
    ),
  ];
  const memories = pack.memories.map((memory) => {
    const pin = recalledMemoryPin(memory);
    if (profile.has(memoryKeyOf(memory))) {
      return brainProfileMemoryRead(pin);
    }
    return reads.personal ? brainMemoryRead(pin) : brainCompanyMemoryRead(pin);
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
      ...resting.map(brainRestingMemoryRead),
      ...standing.map(brainStandingMemoryRead),
    ],
    fromOwn
  );
  await appendAuditEvent(env, agentCallEntry(scope, call));
  return call;
};

/** The most the model's own search hands over, in tokens. */
export const searchBrainBudget = { tokens: 4000 } as const;

/**
 * The model's own search of the Brain (`searchBrain`, agent-tools.ts), in
 * its run `scope`: the search the recall before a question makes
 * (`recallOwnedAs`), over everything the turn may read, documents'
 * passages and memories alike, for the model's own words, read as the
 * turn reads (`readsAs`): in the person's own chat, a turn they started,
 * as them, their own store included; in a turn nobody started there, as
 * the company alone. A chat others share has no search (agent-apis.ts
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
  const reads = ownReadsAs(scope.ownChat === true);
  try {
    // Before anything is packed: a read that fails hands nothing.
    const told = toldStanding(env, Date.now());
    const { pack, fromOwn, resting, standing } = await recallOwnedAs(
      env,
      scope.personId,
      { question: asQuestion(question), budget: searchBrainBudget, ...reads },
      "search",
      told.withhold
    );
    const call = await handOver(env, scope, reads, {
      pack,
      fromOwn,
      resting,
      standing,
      profile: new Set(),
    });
    await recordToolCall(env, scope, call);
    return forModel(pack, told.old(pack));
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
