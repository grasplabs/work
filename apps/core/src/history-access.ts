import { agentErrors } from "@grasp-os/shared/agent";
import type { ConnectionOwner } from "@grasp-os/shared/connect";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import type { Permission } from "@grasp-os/shared/permissions";
import type { MemberRole } from "@grasp-os/shared/subject-members";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { connectionGrants } from "./agent-connections.ts";
import { chatAuthority, chatContext, connectionReadOf } from "./agent-scope.ts";
import type { AgentScope } from "./agent-scope.ts";
import { appBrainReadsFit } from "./app-provenance.ts";
import { appFor } from "./apps.ts";
import { memberOf } from "./auth/identity.ts";
import { activeMember } from "./auth/membership-sql.ts";
import {
  coversBrainReads,
  erasedForGoodAs,
  memoryKeyOf,
  pinnedVersionRefSchema,
  readableMemoriesAs,
  readableVersionsAs,
  skillVersionRefOf,
  speakerSchema,
  versionRefSchema,
} from "./brain.ts";
import type {
  MemoryBasis,
  PinnedVersionRef,
  RecalledMemory,
  SkillAt,
  StoredMemoryPlace,
} from "./brain.ts";
import { audienceOf } from "./chat-audiences.ts";
import type { OutsideRead } from "./code-mode.ts";
import { connectionOwnersOf } from "./connection-owners.ts";
import { personErasures } from "./db/core/schema.ts";
import { grantedPermissions } from "./permissions.ts";
import { refusedOr } from "./refused.ts";
import { connectionOfSource } from "./source-connections.ts";
import {
  readsWithoutGrant,
  sharedFor,
  ungrantedReadOf,
} from "./ungranted-reads.ts";

// What a chat's earlier code results may still send to the model (GRA-690).
// A result rests on what its run read, each recorded with the run: each
// connection call, with the action and resource its grant allowed
// (`recordSources`), an App's answer or files (`recordRunReads`), and what
// it read of the Brain (below). Before every model request the chat asks
// which of those its agent may still read for its person, as a read made
// now would be decided, and withholds the results of every run that read
// one it may not (`withheld` in chat-agent.ts, then `withhold`): a person
// who left a team or an App, an agent whose grant was revoked (the one a
// connection call was made under, whatever other grant on that connection
// stays), an App deleted. A source no check here names is never
// readable: its run is withheld.

/** Public pages remain readable. Only this pin belongs to the run. */
export const webRead = "web";

// What a chat's recall before a question read of the new Brain
// (turn-recall.ts) is pinned too: each version it handed over, by its
// source as its producer names it and its number. A version never changes
// and an erased source's key is never added again, so a pin means the same
// text for as long as it is kept; it is withheld once the person may no
// longer read that version (`readableVersionsAs`).

const brainVersionPrefix = "brain-version:";

/** The source a version the new Brain handed a run is recorded as. */
export const brainVersionRead = ({
  source,
  version,
}: PinnedVersionRef): string =>
  `${brainVersionPrefix}${JSON.stringify([source.producer, source.id, version])}`;

/**
 * A producer's source or a skill at the version the chat read.
 */
const brainVersionSchema = z
  .tuple([z.unknown(), z.unknown(), z.unknown()])
  .transform(([producer, id, version]) => ({
    source: { producer, id },
    version,
  }))
  .pipe(pinnedVersionRefSchema);

/** The version a `brainVersionRead` source names, if it is one. */
const brainVersionOf = (source: string): PinnedVersionRef | undefined => {
  if (!source.startsWith(brainVersionPrefix)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source.slice(brainVersionPrefix.length));
  } catch {
    return undefined;
  }
  // One the Brain couldn't name (a kind no producer has now) is withheld
  // alone, as no version it may read; never failing the whole check.
  const pin = brainVersionSchema.safeParse(parsed);
  return pin.success ? pin.data : undefined;
};

/**
 * Of the new Brain's versions in `sources`, those the person may still
 * read, in one read of the Brain per 500 (`readableVersionsAs`).
 */
const readableBrainVersions = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sources: readonly string[]
): Promise<string[]> => {
  const pins = sources.flatMap((source) => {
    const pin = brainVersionOf(source);
    return pin === undefined ? [] : [{ source, pin }];
  });
  if (pins.length === 0) {
    return [];
  }
  const versions = await readableVersionsAs(
    env,
    scope.personId,
    pins.map(({ pin }) => pin)
  );
  const readable = new Set(versions.map((ref) => brainVersionRead(ref)));
  return pins.flatMap(({ source }) => (readable.has(source) ? [source] : []));
};

// What a chat's code recalled (`tools.brainRecall`, agent-brain.ts) is
// pinned the same way under a prefix of its own: code reads as the
// person's teams and the company, never what only they may read
// (brain-recall.ts), so it is checked as they read it, and withheld once
// those may no longer read it, even if the person alone still may.

const brainTeamVersionPrefix = "brain-team-version:";

/** The source a version code's recall handed a run is recorded as. */
export const brainTeamVersionRead = (ref: PinnedVersionRef): string =>
  `${brainTeamVersionPrefix}${brainVersionRead(ref).slice(brainVersionPrefix.length)}`;

// What a chat's recall before a question read as the company alone
// (turn-recall.ts: anywhere but the person's own chat, in Grasp or their
// direct message, in a turn they started) is pinned under a prefix of its own too, and checked as
// the company reads it: withheld once everyone in the company may no
// longer read it, even if the person still may, and every one of them
// once anyone Grasp can't name as a member is in a chat others share.

const brainCompanyVersionPrefix = "brain-company-version:";

/** The source a version a recall as the company handed a run is recorded as. */
export const brainCompanyVersionRead = (ref: PinnedVersionRef): string =>
  `${brainCompanyVersionPrefix}${brainVersionRead(ref).slice(brainVersionPrefix.length)}`;

/** A selected card or a whole skill, checked at its scope on every replay. */
export const skillReads = (skill: SkillAt): string[] => {
  if (skill.scope === "grasp") {
    return [];
  }
  const ref = skillVersionRefOf(skill);
  if (skill.scope === "company") {
    return [brainCompanyVersionRead(ref)];
  }
  return [
    skill.scope === "team" ? brainTeamVersionRead(ref) : brainVersionRead(ref),
  ];
};

// The memories' prefixes (below), beside the versions': what a recall as
// the company pinned is either kind.
export const brainMemoryPrefix = "brain-memory:";
const brainCompanyMemoryPrefix = "brain-company-memory:";
/**
 * A memory of the person's profile (turn-recall.ts `profileOf`): read
 * again as a memory the person recalled is, but never counted as their
 * use of it (workspace.ts `memory_uses`), which only what a search found
 * is.
 */
const brainProfileMemoryPrefix = "brain-profile-memory:";
/**
 * A memory what a chat's code read of the Brain's entities rests on but
 * didn't hand over (agent-brain.ts): the one that gave an entity its
 * name, made it seen, a contested fact's rival, what a confirmation was
 * made over, the one past the page. Read again as a memory the person
 * recalled is, but never their use of it (`memory_uses`): they never saw
 * it (GRA-1982).
 */
const brainRestingMemoryPrefix = "brain-resting-memory:";
/**
 * A shared memory a correction on the person's own card corrected, which
 * a recall that linked that card to the shared one rests on but didn't
 * hand over (recall.ts `linkPins`): the card stands for it only while
 * that memory is about the entity it was corrected on
 * (memory-listing.ts `standingMemoriesOf`), so it is read again about
 * that entity (`readableMemoriesAt`), retired or not, as there. Otherwise
 * read again as a resting memory is.
 */
const brainStandingMemoryPrefix = "brain-standing-memory:";

/** Whether `source` is a pin of a recall as the company. */
const isCompanyPin = (source: string): boolean =>
  source.startsWith(brainCompanyVersionPrefix) ||
  source.startsWith(brainCompanyMemoryPrefix);

/**
 * Of the versions in `sources` pinned under `prefix`, those `reach` may
 * still read (`readableVersionsAs`), in one read of the Brain per 500.
 */
const readableAt = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sources: readonly string[],
  prefix: string,
  reach: "teams" | "company"
): Promise<string[]> => {
  const pins = sources.flatMap((source) => {
    const pin = source.startsWith(prefix)
      ? brainVersionOf(`${brainVersionPrefix}${source.slice(prefix.length)}`)
      : undefined;
    return pin === undefined ? [] : [{ source, pin }];
  });
  if (pins.length === 0) {
    return [];
  }
  const versions = await readableVersionsAs(
    env,
    scope.personId,
    pins.map(({ pin }) => pin),
    { reach }
  );
  const readable = new Set(
    versions.map(
      (ref) =>
        `${prefix}${brainVersionRead(ref).slice(brainVersionPrefix.length)}`
    )
  );
  return pins.flatMap(({ source }) => (readable.has(source) ? [source] : []));
};

/**
 * Why what a recall as the company handed over may not be sent in a chat
 * others share, the history's own cause (GRA-1882): anyone Grasp can't
 * name as a member is in it (`outsiders`), as last kept from the
 * platform's roster (`chat_audiences`); or no roster is kept for it
 * (`unkept`), as its first turn refuses a roster it couldn't read.
 */
export type AudienceCut = "outsiders" | "unkept";

/**
 * Why the chat may not receive company content, or `undefined` while it
 * may, or when rechecking sources without company pins. The row can be gone while
 * the chat keeps its pins (core's database restored to before it, a turn
 * a restart cut short set up again without the turn's own check). A chat
 * nobody else shares keeps none, and reads as the company may.
 */
export const audienceCut = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sources?: readonly string[]
): Promise<AudienceCut | undefined> => {
  if (sources !== undefined && !sources.some(isCompanyPin)) {
    return undefined;
  }
  const audience = await audienceOf(env, chatContext(scope));
  if (audience === undefined) {
    return scope.shared === true ? "unkept" : undefined;
  }
  return audience.outsiders ? "outsiders" : undefined;
};

/**
 * Of the versions a recall as the company handed over in `sources`, those
 * everyone in the company may still read: none while the chat's audience
 * cuts them (`cut`), so a guest joining withholds what earlier turns
 * recalled from the next request on (GRA-1820).
 */
const readableBrainCompanyVersions = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sources: readonly string[],
  cut: Promise<AudienceCut | undefined>
): Promise<string[]> => {
  if (!sources.some((source) => source.startsWith(brainCompanyVersionPrefix))) {
    return [];
  }
  return (await cut) === undefined
    ? await readableAt(
        env,
        scope,
        sources,
        brainCompanyVersionPrefix,
        "company"
      )
    : [];
};

// Each memory a chat's recall before a question handed over is pinned too,
// by the store it is in and that store's id for it, under the prefix of
// the reach the recall read at, as its versions are: `brain-memory:` for
// the person's own chat, `brain-company-memory:` for a recall as the
// company. An id is never used again, so a pin means the same memory for
// as long as it is kept, and it is asked of that store alone, at that
// reach. It is withheld, as a passage is, once that reach may no longer
// read it (erased, its source narrowed, the person out of the team, or,
// as the company, anyone unnamed in the chat), or its writer retired it
// (`readableMemoriesAs`), or it is on another entity than the pin says
// (below). A newer
// memory that replaced it withholds nothing: the next recall brings that.

// A pin carries what its memory rests on as the recall read it
// (`MemoryBasis`): the source it was drawn from, its writer, and when the
// store learned it; whose word it is, and the entity it is about and the
// one it relates to, which a person's erasure takes it by (GRA-1981). None
// of the facts change. The reader can see different entities as the
// evidence changes, so a person's erasure takes
// every memory on a card of theirs by its id too, wherever a pin or a copy
// of the store puts it. That is what an erasure of it is told by
// (`erasedSources`): the erasure ledger names those, and outlives a lost
// storage, which a memory's row doesn't. What the run was told rests on
// those entities too (whose fact it is, who it relates to, what names a
// card): a pin whose memory is about or relates to another entity now is
// withheld from the model, each pin by its own, though the memory stays
// readable, and never told erased for it, as the move erased nothing.
// Every producer pins what a memory rests on (`recalledMemoryPin`,
// brain-host access.ts `memoryPin`); a pin without it is no pin.

/** A pinned memory, with what it rests on as it was handed over. */
export interface MemoryPin extends StoredMemoryPlace {
  basis: MemoryBasis;
}

/** The pin of `memory` as a recall handed it over, with what it rests on. */
export const recalledMemoryPin = (memory: RecalledMemory): MemoryPin => ({
  store: memory.store,
  memory: memory.memory,
  basis: {
    source: memory.source?.source ?? null,
    writer: memory.writer,
    learnedAt: memory.learnedAt.getTime(),
    speaker: memory.speaker,
    about: memory.about,
    object: memory.object,
  },
});

/** The source a memory the new Brain handed a run is recorded as. */
export const brainMemoryRead = ({ store, memory, basis }: MemoryPin): string =>
  `${brainMemoryPrefix}${JSON.stringify([
    store,
    memory,
    [
      basis.source === null ? null : [basis.source.producer, basis.source.id],
      basis.writer,
      basis.learnedAt,
      basis.speaker,
      basis.about,
      basis.object,
    ],
  ])}`;

/** The source a memory of the person's profile handed a run is recorded as. */
export const brainProfileMemoryRead = (pin: MemoryPin): string =>
  `${brainProfileMemoryPrefix}${brainMemoryRead(pin).slice(brainMemoryPrefix.length)}`;

/** The source a memory code's read rests on but didn't hand over is recorded as, in its person's own chat. */
export const brainRestingMemoryRead = (pin: MemoryPin): string =>
  `${brainRestingMemoryPrefix}${brainMemoryRead(pin).slice(brainMemoryPrefix.length)}`;

/** The source a shared memory a linked correction stands on is recorded as, in its person's own chat (`brainStandingMemoryPrefix`). */
export const brainStandingMemoryRead = (pin: MemoryPin): string =>
  `${brainStandingMemoryPrefix}${brainMemoryRead(pin).slice(brainMemoryPrefix.length)}`;

/** The source a memory a recall as the company handed a run is recorded as. */
export const brainCompanyMemoryRead = (pin: MemoryPin): string =>
  `${brainCompanyMemoryPrefix}${brainMemoryRead(pin).slice(brainMemoryPrefix.length)}`;

/** A memory's place in a pin: its store, and its id, a UUID as the Brain's are. */
export const brainMemorySchema = z.tuple([z.enum(["own", "shared"]), z.uuid()]);

/** What a memory rests on, as a pin holds it (`brainMemoryRead`). */
const memoryBasisSchema = z
  .tuple([
    z.tuple([z.unknown(), z.unknown()]).nullable(),
    z.string().min(1).nullable(),
    z.int().nonnegative(),
    speakerSchema,
    z.uuid(),
    z.uuid().nullable(),
  ])
  .transform(([source, writer, learnedAt, speaker, about, object], context) => {
    const rest = { writer, learnedAt, speaker, about, object };
    if (source === null) {
      return { source: null, ...rest };
    }
    const ref = versionRefSchema.shape.source.safeParse({
      producer: source[0],
      id: source[1],
    });
    if (!ref.success) {
      context.addIssue({ code: "custom", message: "Not a source" });
      return z.NEVER;
    }
    return { source: ref.data, ...rest };
  });

/** A memory's pin: its place, and what it rests on. */
const memoryPinSchema = z.tuple([
  z.enum(["own", "shared"]),
  z.uuid(),
  memoryBasisSchema,
]);

/** The memory `source`, pinned under `prefix`, names, if it is one. */
export const brainMemoryOf = (
  source: string,
  prefix: string
): MemoryPin | undefined => {
  if (!source.startsWith(prefix)) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source.slice(prefix.length));
  } catch {
    return undefined;
  }
  const pin = memoryPinSchema.safeParse(parsed);
  if (!pin.success) {
    return undefined;
  }
  const [store, memory, basis] = pin.data;
  return { store, memory, basis };
};

const pinnedPlacementKey = (
  ref: StoredMemoryPlace,
  placement: Pick<MemoryBasis, "about" | "object">
) => JSON.stringify([memoryKeyOf(ref), placement.about, placement.object]);

/**
 * Of the memories in `sources` pinned under `prefix`, those `reach` may
 * still read (`readableMemoriesAs`) about and relating to the entities
 * the pin names, each pin by its own, in one read of each store per 500;
 * with `about`, asked about the entity each pin names
 * (`brainStandingMemoryPrefix`), a read per entity. A pin that names no
 * memory's place is read by no one: its run is withheld.
 */
const readableMemoriesAt = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sources: readonly string[],
  prefix: string,
  reach: "person" | "company",
  { about = false }: { about?: boolean } = {}
): Promise<string[]> => {
  const pins = sources.flatMap((source) => {
    const pin = brainMemoryOf(source, prefix);
    return pin === undefined ? [] : [{ source, pin }];
  });
  if (pins.length === 0) {
    return [];
  }
  const byEntity = Map.groupBy(pins, ({ pin }) =>
    about ? pin.basis.about : undefined
  );
  const read = await Promise.all(
    [...byEntity].map(
      async ([entity, those]) =>
        await readableMemoriesAs(
          env,
          scope.personId,
          those.map(({ pin: { store, memory, basis } }) => ({
            store,
            memory,
            placement: { about: basis.about, object: basis.object },
          })),
          { reach, ...(entity === undefined ? {} : { about: entity }) }
        )
    )
  );
  // Standing pins are already grouped by their pinned subject. Check
  // both endpoints, including two pins of one memory on different cards.
  const placed = new Set(
    read.flat().map((found) => pinnedPlacementKey(found, found))
  );
  return pins.flatMap(({ source, pin }) =>
    placed.has(pinnedPlacementKey(pin, pin.basis)) ? [source] : []
  );
};

/**
 * Of the memories the person's own chat pinned in `sources`, recalled or
 * of their profile, those they may still read.
 */
const readableBrainMemories = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sources: readonly string[]
): Promise<string[]> => {
  const read = await Promise.all([
    ...[
      brainMemoryPrefix,
      brainProfileMemoryPrefix,
      brainRestingMemoryPrefix,
    ].map(
      async (prefix) =>
        await readableMemoriesAt(env, scope, sources, prefix, "person")
    ),
    readableMemoriesAt(
      env,
      scope,
      sources,
      brainStandingMemoryPrefix,
      "person",
      {
        about: true,
      }
    ),
  ]);
  return read.flat();
};

/**
 * Of the memories a recall as the company handed over in `sources`, those
 * everyone in the company may still read: none while the chat's audience
 * cuts them (`cut`).
 */
const readableBrainCompanyMemories = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sources: readonly string[],
  cut: Promise<AudienceCut | undefined>
): Promise<string[]> => {
  if (!sources.some((source) => source.startsWith(brainCompanyMemoryPrefix))) {
    return [];
  }
  return (await cut) === undefined
    ? await readableMemoriesAt(
        env,
        scope,
        sources,
        brainCompanyMemoryPrefix,
        "company"
      )
    : [];
};

// Who a chat's code was told knows about a topic (`tools.brainWhoKnows`,
// brain-recall.ts `whoKnowsFor`): each person named is pinned by their
// member id beside the version cited for them, and withheld once they are
// no longer an active member of the organization, removed or erased, as
// a document's pin is once it may no longer be read; an erased person's
// pin is erased for good too (`erasedSources`).

const brainPersonPrefix = "brain-person:";

/** The source a person a run was told of is recorded as. */
export const brainPersonRead = (userId: string): string =>
  `${brainPersonPrefix}${userId}`;

/** The person a `brainPersonRead` source names, if it is one. */
const brainPersonOf = (source: string): string | undefined => {
  const userId = source.startsWith(brainPersonPrefix)
    ? source.slice(brainPersonPrefix.length)
    : "";
  return userId === "" ? undefined : userId;
};

/**
 * Of the people pinned in `sources`, those still active members now (or,
 * with `erased`, those an erasure of theirs was asked for), in one
 * statement.
 */
const pinnedPeople = async (
  env: Env,
  sources: readonly string[],
  erased = false
): Promise<string[]> => {
  const pins = sources.flatMap((source) => {
    const userId = brainPersonOf(source);
    return userId === undefined ? [] : [{ source, userId }];
  });
  if (pins.length === 0) {
    return [];
  }
  const ids = JSON.stringify(pins.map(({ userId }) => userId));
  const rows = await drizzle(env.DB).all<{ id: string }>(
    erased
      ? sql`SELECT value AS id FROM json_each(${ids})
          WHERE EXISTS (SELECT 1 FROM ${personErasures} WHERE ${personErasures.userId} = value)`
      : sql`SELECT value AS id FROM json_each(${ids}) WHERE ${activeMember(env, sql`value`)}`
  );
  const kept = new Set(rows.map(({ id }) => id));
  return pins.flatMap(({ source, userId }) =>
    kept.has(userId) ? [source] : []
  );
};

/** How a run read an App, each checked as a read made now would be. */
const appReads = {
  /**
   * One of its queries answered: the agent's `read` grant on it, the
   * person's role, as the call needed.
   */
  query: "app-query",
  /** A mutation or action answered: the agent's `write` grant, the person's role. */
  write: "app-write",
  /** Its files or versions: the person builds it, as the `apps` API reads them. */
  build: "app-build",
} as const;

type AppRead = keyof typeof appReads;

/** The source a run read of App `appId` is recorded as. */
export const appRead = (read: AppRead, appId: string): string =>
  `${appReads[read]}:${appId}`;

const appReadOf = (
  source: string
): { read: AppRead; appId: string } | undefined => {
  for (const read of ["query", "write", "build"] as const) {
    const prefix = `${appReads[read]}:`;
    if (source.startsWith(prefix)) {
      return { read, appId: source.slice(prefix.length) };
    }
  }
  return undefined;
};

/** What each App read needs of the agent's grants, and of the person's role. */
const appReadNeeds = (
  read: AppRead,
  appId: string,
  permissions: readonly Permission[]
): { granted: boolean; role: MemberRole } => {
  if (read === "build") {
    // The person's own Apps, which the agent reads as them with no
    // permission of its own (agent-apps.ts).
    return { granted: true, role: "builder" };
  }
  // The action the call itself needed (`actionFor` in agent-apps.ts).
  const action = read === "query" ? "read" : "write";
  return {
    granted: permissions.some(
      ({ object, actions }) =>
        object.type === "app" &&
        object.appId === appId &&
        actions.includes(action)
    ),
    role: "user",
  };
};

/** Each kind of read a source is, as the withheld event counts them. */
type WithheldKind =
  | "people"
  | "memories"
  | "passages"
  | "connections"
  | "apps"
  | "unknown";

/** The kind of read `source` is: `unknown` for any no check names. */
const withheldKindOf = (source: string): WithheldKind => {
  if (source.startsWith(brainPersonPrefix)) {
    return "people";
  }
  if (
    source.startsWith(brainMemoryPrefix) ||
    source.startsWith(brainProfileMemoryPrefix) ||
    source.startsWith(brainRestingMemoryPrefix) ||
    source.startsWith(brainStandingMemoryPrefix) ||
    source.startsWith(brainCompanyMemoryPrefix)
  ) {
    return "memories";
  }
  if (
    [
      brainVersionPrefix,
      brainTeamVersionPrefix,
      brainCompanyVersionPrefix,
    ].some((prefix) => source.startsWith(prefix))
  ) {
    return "passages";
  }
  if (
    connectionReadOf(source) !== undefined ||
    ungrantedReadOf(source) !== undefined
  ) {
    return "connections";
  }
  return appReadOf(source) === undefined ? "unknown" : "apps";
};

/**
 * What the audit says of the reads a history check newly withheld
 * (`chat.history_withheld`, one event a check, GRA-1882): how many runs
 * it newly withheld (`runs`: none an earlier event withheld, so the
 * events of a chat add up), how many sources, and how many of each kind,
 * never which; and, when it cut what a recall as the company handed over
 * for the chat's audience, why (`audience`, `AudienceCut`). A source
 * names what was read (a memory, a version of a producer's source, a
 * document with its text): every other cause (a narrowed source, a
 * revoked grant, a person out of a team) is audited where it happened,
 * and this records its effect on the chat, which the event's target
 * names. A pin is counted under the kind its prefix names, parsed or
 * not; one with none as `unknown`.
 */
export const withheldDetail = ({
  runs,
  sources,
  audience,
}: {
  runs: number;
  sources: readonly string[];
  audience: AudienceCut | undefined;
}): Record<string, number | string> => {
  const distinct = [...new Set(sources)];
  const detail: Record<string, number | string> = {
    runs,
    sources: distinct.length,
  };
  for (const source of distinct) {
    const kind = withheldKindOf(source);
    detail[kind] = Number(detail[kind] ?? 0) + 1;
  }
  if (audience !== undefined && distinct.some(isCompanyPin)) {
    detail.audience = audience;
  }
  return detail;
};

/**
 * Whether `grant` allows `read` now: the same connection and action, for
 * the same resource or the whole connection. A grant for one resource
 * never covers a read made under one for the whole connection.
 */
const covers = (
  grant: Awaited<ReturnType<typeof connectionGrants>>[number],
  read: { connectionId: string; action: string; resource: string | null }
): boolean => {
  const resource = grant.connection.resource ?? null;
  return (
    grant.connection.connectionId === read.connectionId &&
    grant.actions.includes(read.action) &&
    (resource === null || resource === read.resource)
  );
};

/**
 * Whether what was read through `owner` is still readable: a disconnected
 * one is gone, whoever owned it. A shared one waiting for someone to sign
 * in again shows nobody what was read through it until then, as the Brain
 * shows nobody what it kept of it (GRA-2227); a person's own one waiting
 * so changes nobody's access.
 */
const stillReadable = ({
  status,
  ownerUserId,
}: Pick<ConnectionOwner, "status" | "ownerUserId">): boolean =>
  status === "active" || (status === "needs_reauth" && ownerUserId !== null);

/**
 * Of the connection reads in `sources`, those the agent may make for its
 * person now: a grant it holds in this chat now covers the read
 * (`covers`), and the connection is not disconnected and is one the
 * person may use themselves.
 */
const readableConnections = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sources: readonly string[]
): Promise<string[]> => {
  const reads = sources.flatMap((source) => {
    const read = connectionReadOf(source);
    return read === undefined ? [] : [{ source, ...read }];
  });
  if (reads.length === 0) {
    return [];
  }
  const granted = await connectionGrants(env, scope);
  const covered = reads.filter((read) =>
    granted.some((grant) => covers(grant, read))
  );
  if (covered.length === 0) {
    return [];
  }
  // One the person may use themselves: shared, or their own personal one
  // (as `ConnectionsApi.list` decides it).
  const owners = await connectionOwnersOf(env, [
    ...new Set(covered.map(({ connectionId }) => connectionId)),
  ]);
  const usable = new Set(
    owners.flatMap((owner) =>
      stillReadable(owner) &&
      (owner.ownerUserId === null || owner.ownerUserId === scope.personId)
        ? [owner.id]
        : []
    )
  );
  return covered.flatMap(({ source, connectionId }) =>
    usable.has(connectionId) ? [source] : []
  );
};

/**
 * Of the reads with no grant in `sources` (ungranted-reads.ts), those the
 * person still reads so: a connection not disconnected that is still
 * their own, or shared with an audience that holds them now, as
 * `readableConnections` holds a granted one.
 */
const readableUngrantedReads = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sources: readonly string[]
): Promise<string[]> => {
  const reads = sources.flatMap((source) => {
    const connectionId = ungrantedReadOf(source);
    return connectionId === undefined ? [] : [{ source, connectionId }];
  });
  if (reads.length === 0) {
    return [];
  }
  const [owners, shared] = await Promise.all([
    connectionOwnersOf(env, [
      ...new Set(reads.map(({ connectionId }) => connectionId)),
    ]),
    sharedFor(env, scope.personId),
  ]);
  const readable = new Set(
    owners.flatMap((owner) =>
      stillReadable(owner) && readsWithoutGrant(owner, scope.personId, shared)
        ? [owner.id]
        : []
    )
  );
  return reads.flatMap(({ source, connectionId }) =>
    readable.has(connectionId) ? [source] : []
  );
};

/** Of the App reads in `sources`, those the agent may make for its person now. */
const readableApps = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sources: readonly string[]
): Promise<string[]> => {
  const reads = sources.flatMap((source) => {
    const read = appReadOf(source);
    return read === undefined ? [] : [{ source, ...read }];
  });
  if (reads.length === 0) {
    return [];
  }
  const [permissions, person] = await Promise.all([
    grantedPermissions(env, chatAuthority(scope)),
    memberOf(env, scope.personId),
  ]);
  if (person === undefined) {
    return [];
  }
  const readable = await Promise.all(
    reads.map(async ({ source, read, appId }) => {
      const { granted, role } = appReadNeeds(read, appId, permissions);
      if (!granted) {
        return [];
      }
      // Refused as a read would be: no such App, no role, or a shared App
      // whose sources the person can't read. A failure throws.
      return await refusedOr(async () => {
        await appFor(env, person, appId, role);
        return [source];
      }, []);
    })
  );
  return readable.flat();
};

/**
 * Of `sourceIds`, those the chat's agent may read for its person now: a
 * connection call a grant the agent holds in this chat now covers, on a
 * connection still readable (`stillReadable`) that the person may use
 * themselves; an App read the agent's grants and the person's role in the
 * App allow now; a read with no grant, while the person still reads its
 * connection so and it is still readable; a
 * version of the Brain, while the person may read it (their teams and
 * the company, for what code's recall handed over); a memory of the new
 * Brain, while the person (or, as the company read it, the company) may
 * read it and its writer has not retired it, replaced or expired or not;
 * a person a run was told of, while they are an active member, and
 * a public web read, always.
 * Anything else, an unknown source or a bare connection included, is
 * not. With why the chat's audience cuts what a recall as the company
 * handed over, when it holds any (`audience`). Throws what the reads
 * throw (a person who left, a database away): the caller refuses then
 * (`agent.history_unchecked`).
 */
export const readableSources = async (
  env: Env,
  scope: Omit<AgentScope, "runId">,
  sourceIds: readonly string[]
): Promise<{ readable: Set<string>; audience?: AudienceCut }> => {
  if (sourceIds.length === 0) {
    return { readable: new Set() };
  }
  // Read once for both kinds of company pin, so they agree.
  const cut = audienceCut(env, scope, sourceIds);
  const [
    apps,
    connections,
    ungrantedReads,
    versions,
    teamVersions,
    companyVersions,
    memories,
    companyMemories,
    people,
  ] = await Promise.all([
    readableApps(env, scope, sourceIds),
    readableConnections(env, scope, sourceIds),
    readableUngrantedReads(env, scope, sourceIds),
    readableBrainVersions(env, scope, sourceIds),
    readableAt(env, scope, sourceIds, brainTeamVersionPrefix, "teams"),
    readableBrainCompanyVersions(env, scope, sourceIds, cut),
    readableBrainMemories(env, scope, sourceIds),
    readableBrainCompanyMemories(env, scope, sourceIds, cut),
    pinnedPeople(env, sourceIds),
  ]);
  const audience = await cut;
  const readable = new Set([
    ...sourceIds.filter((id) => id === webRead),
    ...apps,
    ...connections,
    ...ungrantedReads,
    ...versions,
    ...teamVersions,
    ...companyVersions,
    ...memories,
    ...companyMemories,
    ...people,
  ]);
  return audience === undefined ? { readable } : { readable, audience };
};

/** The version a pin of the new Brain names, at whatever reach it was read. */
const versionPinOf = (source: string): PinnedVersionRef | undefined => {
  const prefix = [
    brainVersionPrefix,
    brainTeamVersionPrefix,
    brainCompanyVersionPrefix,
  ].find((each) => source.startsWith(each));
  return prefix === undefined
    ? undefined
    : brainVersionOf(`${brainVersionPrefix}${source.slice(prefix.length)}`);
};

/** The memory a pin of the new Brain names, at whatever reach it was read. */
const memoryPinOf = (source: string): MemoryPin | undefined =>
  brainMemoryOf(source, brainMemoryPrefix) ??
  brainMemoryOf(source, brainProfileMemoryPrefix) ??
  brainMemoryOf(source, brainRestingMemoryPrefix) ??
  brainMemoryOf(source, brainStandingMemoryPrefix) ??
  brainMemoryOf(source, brainCompanyMemoryPrefix);

/**
 * Threat model: code can copy a passage, an entity name based on a
 * memory, or a previous turn's summary into any argument. The private
 * mark requests review. A confirmation cannot widen a source's audience.
 * Check every dependency again at the destination, including withheld
 * runs and the permanent Brain grants behind an App answer. Only count
 * teams the destination itself enforces on future readers.
 */
export const brainReadsFit = async (
  env: Env,
  personId: string,
  sources: readonly string[],
  teams: readonly string[] = []
): Promise<boolean> => {
  const versions = [];
  const memories = [];
  const apps = new Set<AppId>();
  for (const source of sources) {
    // A public page requires confirmation for writes but has no Brain audience.
    if (source === webRead) {
      continue;
    }
    const kind = withheldKindOf(source);
    if (kind === "passages") {
      const pin = versionPinOf(source);
      if (!pin) {
        return false;
      }
      versions.push({
        ...pin,
        personal: source.startsWith(brainVersionPrefix),
      });
    } else if (kind === "memories") {
      const pin = memoryPinOf(source);
      if (!pin) {
        return false;
      }
      if (pin.store === "shared") {
        // One a linked correction stands on, as its replay asks it: about
        // the entity it was corrected on, retired or not.
        memories.push({
          memory: pin.memory,
          ...(source.startsWith(brainStandingMemoryPrefix)
            ? { about: pin.basis.about }
            : {}),
          placement: { about: pin.basis.about, object: pin.basis.object },
        });
      }
    } else if (kind === "apps") {
      const pin = appReadOf(source);
      if (pin && pin.read !== "build") {
        const app = appIdSchema.safeParse(pin.appId);
        if (!app.success) {
          return false;
        }
        apps.add(app.data);
      }
    } else if (kind === "unknown") {
      return false;
    }
  }
  if (apps.size > 0 && !(await appBrainReadsFit(env, [...apps], teams))) {
    return false;
  }
  return await coversBrainReads(env, personId, teams, versions, memories);
};

export const requireBrainAccess = async (
  env: Env,
  personId: string,
  sources: readonly string[],
  teams: readonly string[]
): Promise<void> => {
  if (!(await brainReadsFit(env, personId, sources, teams))) {
    throw agentErrors.create("agent.brain_destination_denied");
  }
};

// A resting or standing memory is a dependency, not text shown to the model.
const handedBrainSource = (source: string) =>
  versionPinOf(source)?.source ??
  (source.startsWith(brainRestingMemoryPrefix) ||
  source.startsWith(brainStandingMemoryPrefix)
    ? undefined
    : memoryPinOf(source)?.basis.source);

// Uploads and channel posts can carry third-party instructions without
// a connection to attribute in a tool result's readFrom.
export const untrustedBrainTextForWeb = (source: string): boolean => {
  const producer = handedBrainSource(source)?.producer;
  return producer === "upload" || producer === "channel";
};

/**
 * The outside system a run's source names, if it hands over what a
 * connection gave: a connection call's read, granted (`connectionRead`)
 * or not (`ungrantedRead`); or, without the run calling it, what the
 * Brain kept of it (`connectionOfSource`), a version recalled or a memory
 * handed over drawn from one. What a run's result names as read from
 * outside (code-mode.ts `describeRun`'s `readFrom`), from the run's own
 * record, never from anything it read: with no connection for a source
 * kept from one under a key that names none. A memory a read rests on
 * but didn't hand over (`brainRestingMemoryRead`,
 * `brainStandingMemoryRead`) hands over nothing.
 */
export const outsideReadOf = (source: string): OutsideRead | undefined => {
  if (source === webRead) {
    return { kind: "web" };
  }
  const granted = connectionReadOf(source);
  if (granted !== undefined) {
    return { connectionId: granted.connectionId, action: granted.action };
  }
  const ungranted = ungrantedReadOf(source);
  if (ungranted !== undefined) {
    return { connectionId: ungranted, action: null };
  }
  const kept = handedBrainSource(source);
  const connectionId =
    kept === undefined || kept === null || kept.producer === "skill"
      ? undefined
      : connectionOfSource(kept);
  return connectionId === undefined
    ? undefined
    : { connectionId, told: "brain" };
};

/** A pinned version's source, as one string. */
const sourceKey = ({ producer, id }: PinnedVersionRef["source"]): string =>
  JSON.stringify([producer, id]);

/**
 * Of the new Brain's pins in `sourceIds`, those whose content an erasure
 * took for good (`erasedForGoodAs`), at whatever reach the read pinned them: a
 * version whose source was erased, a memory an erasure deleted; and the
 * people a run was told of whose erasure was asked for. What a
 * chat of `personId`'s shows of a run resting on one is replaced
 * (agent-conversation.ts `withholdErased`); one only no longer readable (narrowed,
 * retired, the person out of a team) never is, as the person saw it while
 * they could. Any other source, or a pin that names nothing, is not
 * erased here: its run is withheld from the model all the same
 * (`readableSources`). Throws what the Brain throws.
 */
export const erasedSources = async (
  env: Env,
  personId: string,
  sourceIds: readonly string[]
): Promise<Set<string>> => {
  const versions = sourceIds.flatMap((source) => {
    const pin = versionPinOf(source);
    return pin === undefined ? [] : [{ source, pin }];
  });
  const memories = sourceIds.flatMap((source) => {
    const pin = memoryPinOf(source);
    return pin === undefined ? [] : [{ source, pin }];
  });
  const people = await pinnedPeople(env, sourceIds, true);
  if (versions.length === 0 && memories.length === 0) {
    return new Set(people);
  }
  const erased = await erasedForGoodAs(env, personId, {
    sources: versions.map(({ pin }) => pin.source),
    memories: memories.map(({ pin }) => pin),
  });
  const keys = new Set(erased.sources.map((ref) => sourceKey(ref)));
  const places = new Set(erased.memories.map((place) => memoryKeyOf(place)));
  return new Set([
    ...versions.flatMap(({ source, pin }) =>
      keys.has(sourceKey(pin.source)) ? [source] : []
    ),
    ...memories.flatMap(({ source, pin }) =>
      places.has(memoryKeyOf(pin)) ? [source] : []
    ),
    ...people,
  ]);
};
