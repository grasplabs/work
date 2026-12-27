import type { ConnectionOwner } from "@grasp-os/shared/connections";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import type { Permission } from "@grasp-os/shared/permissions";
import type { MemberRole } from "@grasp-os/shared/subject-members";
import { teammateIdSchema } from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { appFor } from "../../apps/apps.ts";
import {
  appBrainReadsAreCompanyWide,
  readableWorkflows,
} from "../../apps/provenance.ts";
import { memberOf } from "../../auth/identity.ts";
import { activeMember } from "../../auth/membership-sql.ts";
import {
  coversBrainReads,
  erasedForGoodAs,
  ledgerPinOf,
  personalSourceAccess,
  pinnedPlacementKey,
  pinnedVersionRefSchema,
  readableMemoriesAs,
  readableVersionsAs,
  skillVersionRefOf,
  pinnedMemorySchema,
} from "../../brain/index.ts";
import type {
  HistoryRead,
  HistoryVerdicts,
  Pin as EvidencePin,
  PinnedVersionRef,
  SkillAt,
} from "../../brain/index.ts";
import { recordAccess } from "../../brain/record-access.ts";
import { connectionOfSource } from "../../brain/source-connections.ts";
import { sharedFor } from "../../connections/audiences.ts";
import { connectionAccessOf } from "../../connections/owners.ts";
import { personErasures, teammates } from "../../db/core/schema.ts";
import { refusedOr } from "../../http/refused.ts";
import { grantedPermissions } from "../../permissions/permissions.ts";
import {
  readsWithoutGrant,
  ungrantedReadOf,
} from "../../permissions/ungranted-reads.ts";
import { requireTeammate, draftVisibility } from "../../teammates/access.ts";
import { audienceOf } from "../audiences.ts";
import { connectionGrants } from "./connections.ts";
import type { OutsideRead } from "./run-result.ts";
import { chatAuthority, chatContext, connectionReadOf } from "./scope.ts";
import type { AgentScope } from "./scope.ts";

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

// A pin records the authority used at read time. Never widen a team's
// version to a personal read or use a company pin in a chat with guests.
// The original placement and basis survive moves and erasure. A standing
// memory must still support its correction on that exact shared card.
const pinPrefix = "brain-pin:";
const versionPinSchema = z.strictObject({
  kind: z.literal("version"),
  reach: z.enum(["person", "teams", "company"]),
  role: z.literal("cited"),
  ref: pinnedVersionRefSchema,
});
const memoryPinSchema = z.strictObject({
  kind: z.literal("memory"),
  reach: z.literal("person"),
  role: z.enum(["cited", "resting", "standing"]),
  ref: pinnedMemorySchema,
});
const pinSchema = z
  .union([
    versionPinSchema,
    memoryPinSchema,
    memoryPinSchema.extend({
      reach: z.literal("company"),
      role: z.literal("cited"),
    }),
    z.strictObject({ kind: z.literal("person"), userId: z.string().min(1) }),
    // What a teammate's reviewer read of one of its drafts
    // (chat/teammate-tools.ts), with whom it is about: people by ID, an
    // outside address by its keyed hash alone. And the workflow whose data
    // is in it, if one's is, which its reader may read.
    z.strictObject({
      kind: z.literal("draft"),
      teammateId: teammateIdSchema,
      draftId: z.string().min(1).max(64),
      people: z.array(z.string().min(1)),
      address: z.string().nullable(),
      workflow: z.string().min(1).optional(),
    }),
  ])
  .refine(
    (pin) =>
      pin.kind !== "memory" ||
      pin.ref.store === "shared" ||
      (pin.reach === "person" && pin.role !== "standing")
  );

export type Pin = z.infer<typeof pinSchema>;

// Zod emits fields in schema order, including nested source and speaker
// fields. Compare the complete encoding before trusting a stored pin.
export const encodeBrainPin = (pin: Pin): string =>
  pinPrefix +
  JSON.stringify(
    pinSchema.parse(
      // A passage can carry extra search fields. Persist only its citation.
      pin.kind === "version"
        ? { ...pin, ref: { source: pin.ref.source, version: pin.ref.version } }
        : pin
    )
  );

export const parseBrainPin = (source: string): Pin | undefined => {
  if (!source.startsWith(pinPrefix)) {
    return undefined;
  }
  try {
    const value: unknown = JSON.parse(source.slice(pinPrefix.length));
    const pin = pinSchema.safeParse(value);
    return pin.success && pinPrefix + JSON.stringify(pin.data) === source
      ? pin.data
      : undefined;
  } catch {
    return undefined;
  }
};

export const brainVersionRead = (
  ref: PinnedVersionRef,
  reach: "person" | "teams" | "company"
): string =>
  encodeBrainPin({
    kind: "version",
    reach,
    role: "cited",
    ref,
  });

/** What a teammate's draft rests on (`readCompanyEvidence`), read as the company may. */
export const companyEvidenceRead = (pin: EvidencePin): string =>
  pin.kind === "memory"
    ? encodeBrainPin({
        kind: "memory",
        reach: "company",
        role: "cited",
        ref: ledgerPinOf(pin),
      })
    : brainVersionRead(pin.source, "company");

export const skillReads = (skill: SkillAt): string[] =>
  skill.scope === "grasp"
    ? []
    : [
        brainVersionRead(
          skillVersionRefOf(skill),
          skill.scope === "team" ? "teams" : skill.scope
        ),
      ];

const isCompanyPin = (source: string): boolean => {
  const pin = parseBrainPin(source);
  return pin !== undefined && "reach" in pin && pin.reach === "company";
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

interface BrainPins {
  versions: (Extract<Pin, { kind: "version" }> & { source: string })[];
  memories: (Extract<Pin, { kind: "memory" }> & { source: string })[];
  people: { source: string; userId: string }[];
  drafts: DraftPin[];
}

type DraftPin = Extract<Pin, { kind: "draft" }> & { source: string };

/** What decides who may still be told of a draft a chat read: whom it is about, and the workflow whose data is in it. */
export type DraftAbout = Pick<DraftPin, "address" | "people" | "workflow">;

const brainPinsOf = (sources: readonly string[]): BrainPins => {
  const pins: BrainPins = {
    versions: [],
    memories: [],
    people: [],
    drafts: [],
  };
  for (const source of sources) {
    const pin = parseBrainPin(source);
    if (!pin) {
      continue;
    }
    switch (pin.kind) {
      case "person": {
        pins.people.push({ source, userId: pin.userId });
        break;
      }
      case "memory": {
        pins.memories.push({ source, ...pin });
        break;
      }
      case "version": {
        pins.versions.push({ source, ...pin });
        break;
      }
      case "draft": {
        pins.drafts.push({ source, ...pin });
        break;
      }
      default: {
        throw new Error("Unknown pin");
      }
    }
  }
  return pins;
};

/** A person named by a run must still be a member. Erasure closes their pin for good. */
const pinnedPeople = async (
  env: Env,
  pins: BrainPins["people"],
  erased = false
): Promise<string[]> => {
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

/** Of `pins`, the drafts erased for good: someone they are about, or their teammate, is. */
const erasedDrafts = async (
  env: Env,
  personId: string,
  pins: readonly DraftPin[]
): Promise<string[]> => {
  if (pins.length === 0) {
    return [];
  }
  const teammateIds = JSON.stringify([
    ...new Set(pins.map(({ teammateId }) => teammateId)),
  ]);
  const [{ hidden }, gone] = await Promise.all([
    draftVisibility(
      env,
      personId,
      pins.flatMap(({ source, teammateId, people, address }) => {
        const draft = { id: source, teammateId, participant: null };
        return [
          { ...draft, author: null, contact_hash: address },
          ...people.map((author) => ({
            ...draft,
            author,
            contact_hash: null,
          })),
        ];
      }),
      []
    ),
    drizzle(env.DB).all<{ id: string }>(
      sql`SELECT ${teammates.id} AS id FROM ${teammates}
        WHERE ${teammates.id} IN (SELECT value FROM json_each(${teammateIds}))
          AND ${teammates.state} = 'erased'`
    ),
  ]);
  const erased = new Set<string>(gone.map(({ id }) => id));
  return pins.flatMap(({ source, teammateId }) =>
    hidden.has(source) || erased.has(teammateId) ? [source] : []
  );
};

/**
 * Of `pins`, the drafts whose teammate `personId` checks now, and that
 * nobody erased: of those with a workflow's data in them, the ones where
 * they may read it.
 */
const readableDrafts = async (
  env: Env,
  personId: string,
  pins: readonly DraftPin[]
): Promise<string[]> => {
  const workflows = pins.flatMap(({ workflow }) => workflow ?? []);
  const [checked, erased, asked] = await Promise.all([
    Promise.all(
      [...new Set(pins.map(({ teammateId }) => teammateId))].map(
        async (teammateId) =>
          await refusedOr(async () => {
            await requireTeammate(env, personId, { teammateId }, "review");
            return [teammateId];
          }, [])
      )
    ),
    erasedDrafts(env, personId, pins),
    workflows.length === 0
      ? new Map<string, unknown>()
      : readableWorkflows(env, workflows, personId),
  ]);
  const teammateIds = new Set(checked.flat());
  const gone = new Set(erased);
  return pins.flatMap(({ source, teammateId, workflow }) =>
    teammateIds.has(teammateId) &&
    !gone.has(source) &&
    (workflow === undefined || asked.has(workflow))
      ? [source]
      : []
  );
};

// The host batches each scope in groups of 500 and shares reader and
// epoch lookups through history. Never reuse a verdict across reaches or
// between an ordinary placement and a standing check.
const readableBrainPins = async (
  history: HistoryRead,
  env: Env,
  personId: string,
  pins: BrainPins,
  cut: Promise<AudienceCut | undefined> | undefined
) => {
  const versions = Map.groupBy(pins.versions, (pin) => pin.reach);
  const memories = Map.groupBy(pins.memories, (pin) =>
    pin.role === "standing" ? `standing:${pin.ref.basis.about}` : pin.reach
  );
  const results = await Promise.all([
    pinnedPeople(env, pins.people),
    ...[...versions].map(async ([reach, group]) => {
      if (reach === "company" && (await cut) !== undefined) {
        return [];
      }
      const read = await readableVersionsAs(
        env,
        personId,
        group.map((pin) => pin.ref),
        { reach, history }
      );
      return read.map((ref) => brainVersionRead(ref, reach));
    }),
    ...[...memories.values()].map(async (group) => {
      const [first] = group;
      if (!first || (first.reach === "company" && (await cut) !== undefined)) {
        return [];
      }
      const read = await readableMemoriesAs(
        env,
        personId,
        group.map(({ ref: { store, memory, basis } }) => ({
          store,
          memory,
          placement: { about: basis.about, object: basis.object },
        })),
        {
          reach: first.reach,
          history,
          ...(first.role === "standing" && { about: first.ref.basis.about }),
        }
      );
      const placed = new Set(
        read.map((found) => pinnedPlacementKey(found, found))
      );
      return group.flatMap(({ source, ref }) =>
        placed.has(pinnedPlacementKey(ref, ref.basis)) ? [source] : []
      );
    }),
  ]);
  return results.flat();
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
    // permission of its own (apps.ts).
    return { granted: true, role: "builder" };
  }
  // The action the call itself needed (`actionFor` in apps.ts).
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
  | "drafts"
  | "connections"
  | "apps"
  | "unknown";

/** The kind of read `source` is: `unknown` for any no check names. */
const withheldKindOf = (source: string): WithheldKind => {
  const pin = parseBrainPin(source);
  if (pin) {
    switch (pin.kind) {
      case "person": {
        return "people";
      }
      case "memory": {
        return "memories";
      }
      case "version": {
        return "passages";
      }
      case "draft": {
        return "drafts";
      }
      default: {
        return "unknown";
      }
    }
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
 * names. Unrecognized or malformed pins count as `unknown`.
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
  const owners = await connectionAccessOf(env, [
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
 * Of the reads with no grant in `sources` (permissions/ungranted-reads.ts),
 * those the person still reads so: a connection not disconnected that is still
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
    connectionAccessOf(env, [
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

export interface HistoryCache {
  last?: HistoryVerdicts;
}

const emptyVerdicts = (): HistoryVerdicts => ({
  versions: new Map(),
  memories: new Map(),
});

/**
 * Of `sourceIds`, those the chat's agent may read for its person now: a
 * connection call a grant the agent holds in this chat now covers, on a
 * connection still readable (`stillReadable`) that the person may use
 * themselves; an App read the agent's grants and the person's role in the
 * App allow now; a read with no grant, while the person still reads its
 * connection so and it is still readable; a
 * version of the Brain, while the person may read it (their teams and
 * the company, for what code's recall handed over); a memory of the
 * Brain, while the person (or, as the company read it, the company) may
 * read it and its writer has not retired it, replaced or expired or not;
 * a teammate's draft, while the person checks that teammate's drafts,
 * nobody it is about is erased, and they may read what the workflow whose
 * data is in it, if one's is, may have read;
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
  sourceIds: readonly string[],
  cache?: HistoryCache
): Promise<{ readable: Set<string>; audience?: AudienceCut }> => {
  if (sourceIds.length === 0) {
    return { readable: new Set() };
  }
  const history: HistoryRead = {
    readers: new Map(),
    epochs: new Map(),
    revocable: [
      ...personalSourceAccess(env).prefixes,
      ...recordAccess(env).prefixes,
    ],
    previous: cache && (cache.last ?? emptyVerdicts()),
    next: emptyVerdicts(),
  };
  // Read once for both kinds of company pin, so they agree.
  const pins = brainPinsOf(sourceIds);
  const company =
    pins.versions.some((pin) => pin.reach === "company") ||
    pins.memories.some((pin) => pin.reach === "company");
  const cut = company ? audienceCut(env, scope) : undefined;
  const [apps, connections, ungrantedReads, brain, drafts] = await Promise.all([
    readableApps(env, scope, sourceIds),
    readableConnections(env, scope, sourceIds),
    readableUngrantedReads(env, scope, sourceIds),
    readableBrainPins(history, env, scope.personId, pins, cut),
    readableDrafts(env, scope.personId, pins.drafts),
  ]);
  if (cache) {
    cache.last = history.next;
  }
  const audience = await cut;
  const readable = new Set([
    ...sourceIds.filter((id) => id === webRead),
    ...apps,
    ...connections,
    ...ungrantedReads,
    ...brain,
    ...drafts,
  ]);
  return audience === undefined ? { readable } : { readable, audience };
};

/**
 * Whether every shared Brain read and App read in `sources` is readable by
 * the whole company (no team-only shared Brain items, no Apps with team-only
 * Brain grants or unresolved provenance, no teammate's draft, which its
 * reviewers alone read, and no unknown/malformed pins).
 * Own-store personal Brain reads are tracked separately via `fromOwn` for
 * `markPrivateRead` and by query-value filtering (`readMatches`) for web
 * search, so this guard holds ungrounded web searches specifically when
 * shared team Brain knowledge could be exfiltrated via untrusted input.
 */
export const brainReadsAreCompanyWide = async (
  env: Env,
  personId: string,
  sources: readonly string[]
): Promise<boolean> => {
  const apps = new Set<AppId>();
  const versions = [];
  const memories = [];
  for (const source of sources) {
    if (source === webRead) {
      continue;
    }
    const read = parseBrainPin(source);
    if (read?.kind === "version") {
      versions.push({ ...read.ref, personal: read.reach === "person" });
    } else if (read?.kind === "memory") {
      const pin = read.ref;
      if (pin.store === "shared") {
        memories.push({
          memory: pin.memory,
          ...(read.role === "standing" ? { about: pin.basis.about } : {}),
          placement: { about: pin.basis.about, object: pin.basis.object },
        });
      }
    } else if (read?.kind === "draft") {
      return false;
    } else {
      const app = appReadOf(source);
      if (app !== undefined) {
        const parsed = appIdSchema.safeParse(app.appId);
        if (!parsed.success) {
          return false;
        }
        // Build reads return source files/versions, not Brain answers.
        if (app.read !== "build") {
          apps.add(parsed.data);
        }
      } else if (withheldKindOf(source) === "unknown") {
        return false;
      }
    }
  }
  const [brainOk, appsOk] = await Promise.all([
    coversBrainReads(env, personId, [], versions, memories),
    apps.size === 0 ? true : appBrainReadsAreCompanyWide(env, [...apps]),
  ]);
  return brainOk && appsOk;
};

// A resting or standing memory is a dependency, not text shown to the model.
const handedBrainSource = (
  source: string
): PinnedVersionRef["source"] | null | undefined => {
  const pin = parseBrainPin(source);
  if (!pin || !("role" in pin) || pin.role !== "cited") {
    return undefined;
  }
  return pin.kind === "version" ? pin.ref.source : pin.ref.basis.source;
};

// Uploads and channel posts can carry third-party instructions without
// a connection to attribute in a tool result's readFrom, and so can the
// request a teammate's draft answers.
export const untrustedBrainTextForWeb = (source: string): boolean => {
  if (parseBrainPin(source)?.kind === "draft") {
    return true;
  }
  const producer = handedBrainSource(source)?.producer;
  return producer === "upload" || producer === "channel";
};

/**
 * The outside system a run's source names, if it hands over what a
 * connection gave: a connection call's read, granted (`connectionRead`)
 * or not (`ungrantedRead`); or, without the run calling it, what the
 * Brain kept of it (`connectionOfSource`), a version recalled or a memory
 * handed over drawn from one; or a teammate's draft, which answers what
 * someone outside may have written. What a run's result names as read from
 * outside (run-result.ts `describeRun`'s `readFrom`), from the run's own
 * record, never from anything it read: with no connection for a source
 * kept from one under a key that names none. A memory a read rests on
 * but didn't hand over (resting or standing) hands over nothing.
 */
export const outsideReadOf = (source: string): OutsideRead | undefined => {
  if (source === webRead) {
    return { kind: "web" };
  }
  if (parseBrainPin(source)?.kind === "draft") {
    return { kind: "teammate" };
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
 * Of the Brain's pins in `sourceIds`, those whose content an erasure
 * took for good (`erasedForGoodAs`), at whatever reach the read pinned them: a
 * version whose source was erased, a memory an erasure deleted; the
 * people a run was told of whose erasure was asked for; and a teammate's
 * draft about someone erased, or of a teammate that is (`erasedDrafts`).
 * What a chat of `personId`'s shows of a run resting on one is replaced
 * (conversation.ts `withholdErased`); one only no longer readable (narrowed,
 * retired, the person out of a team or no longer a teammate's reviewer)
 * never is, as the person saw it while they could. Any other source, or a pin that names nothing, is not
 * erased here: its run is withheld from the model all the same
 * (`readableSources`). Throws what the Brain throws.
 */
export const erasedSources = async (
  env: Env,
  personId: string,
  sourceIds: readonly string[]
): Promise<Set<string>> => {
  const { versions, memories, people, drafts } = brainPinsOf(sourceIds);
  const [named, written] = await Promise.all([
    pinnedPeople(env, people, true),
    erasedDrafts(env, personId, drafts),
  ]);
  if (versions.length === 0 && memories.length === 0) {
    return new Set([...named, ...written]);
  }
  const erased = await erasedForGoodAs(env, personId, {
    sources: versions.map(({ ref: pin }) => pin.source),
    memories: memories.map(({ ref: pin }) => pin),
  });
  const keys = new Set(erased.sources.map((ref) => sourceKey(ref)));
  const places = new Set(
    erased.memories.map((place) => pinnedPlacementKey(place, place))
  );
  return new Set([
    ...versions.flatMap(({ source, ref: pin }) =>
      keys.has(sourceKey(pin.source)) ? [source] : []
    ),
    ...memories.flatMap(({ source, ref: pin }) =>
      places.has(pinnedPlacementKey(pin, pin.basis)) ? [source] : []
    ),
    ...named,
    ...written,
  ]);
};
