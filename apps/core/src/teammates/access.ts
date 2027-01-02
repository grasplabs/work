import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { sha256Hex, toHex } from "@grasp-os/shared/encoding";
import type { HomeSoul } from "@grasp-os/shared/home-preferences";
import { blueprintIdSchema } from "@grasp-os/shared/ids";
import type { BlueprintId } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { isRudeName } from "@grasp-os/shared/soul-names";
import {
  cleanTeammateText,
  soulDefinitionSchema,
  teammateErrors,
  teammateIdSchema,
} from "@grasp-os/shared/teammates";
import type {
  Card,
  Input,
  Key,
  Profile,
  Public,
  Setup,
} from "@grasp-os/shared/teammates";
import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { readableWorkflows } from "../apps/provenance.ts";
import {
  auditedBatch,
  outboxedEventWhere,
  storedEvent,
} from "../audit/outbox.ts";
import { emailHashOf, emailKeyVersion } from "../auth/erased-people.ts";
import { erasureBegan, memberMayAct } from "../auth/membership-sql.ts";
import {
  permissions,
  teammateDrafts,
  teammateErasures,
  teammates,
} from "../db/core/schema.ts";
import { insertWhere } from "../db/insert-where.ts";
import type { Check, Pin } from "../home/company-evidence.ts";
import { macBytesOf } from "../platform/derived-keys.ts";
import { teammateObject } from "../platform/durable-objects.ts";
import { outdated } from "../versions/versions.ts";
import { workflowRoleSql } from "../workflows/roles.ts";

export const refuse = (
  code:
    | "credential_found"
    | "mailbox_unavailable"
    | "send_unknown"
    | "excluded"
    | "invalid"
    | "address_refused"
    | "forbidden"
    | "not_found"
    | "copied_by_other"
    | "member_contact"
    | "no_owner"
    | "conflict"
    | "changed"
    | "outside_off"
    | "routine_limit"
    | "routine_changed"
    | "unavailable"
): never => {
  throw teammateErrors.create(`teammate.${code}`);
};
export const requestDigest = async (env: Env, values: unknown[]) =>
  toHex(await macBytesOf(env, "teammate.request", JSON.stringify(values)));
export const mayActSql = (user: string | SQL, admin = false) =>
  sql`(${memberMayAct(user, admin ? ["admin"] : undefined)} AND NOT ${erasureBegan(user)})`;
const allowed = sql`coalesce((select case when json_valid(value) then json_type(value,'$.on') is 'true' and (select count(*) from json_each(org_settings.value))=1 else 0 end from org_settings where kind='member_teammates'),1)`;
const creation = (user: string) =>
  sql`(${mayActSql(user)} AND (${allowed} OR ${mayActSql(user, true)}))`;
/** What `user` may do, refused once they may not act; `known`: there is a `teammate`. */
export const rightsOf = async (env: Env, user: string, teammate = "") => {
  const row = await drizzle(env.DB).get<{
    admin: number;
    allowed: number;
    known: number;
  }>(
    sql`select ${mayActSql(user, true)} as admin,${creation(user)} as allowed,exists(select 1 from teammates where id=${teammate} and state!='erased') as known where ${mayActSql(user)}`
  );
  if (row === undefined) {
    return refuse("forbidden");
  }
  return {
    admin: !!row.admin,
    canCreate: !!row.allowed,
    known: !!row.known,
  };
};
/** Refuses who may not make a teammate of their own now. */
export const requireCreator = async (env: Env, user: string): Promise<void> => {
  const { canCreate } = await rightsOf(env, user);
  if (!canCreate) {
    refuse("forbidden");
  }
};
/**
 * Whether `user` may read the playbook of the teammate `row`: its owner
 * alone, in its settings and as what a chat with it goes by
 * (chat/teammate.ts).
 */
export const readsPlaybook = (
  row: Pick<Row, "owner_id">,
  user: string
): boolean => row.owner_id === user;
/** Whether `user` checks what the teammate `row` writes: its owner or its backup. */
export const reviewsTeammate = (
  row: Pick<Row, "backup_id" | "owner_id">,
  user: string
): boolean => row.owner_id === user || row.backup_id === user;
const working = sql`teammates.state='active' and ${mayActSql(sql`teammates.owner_id`)}`;
/** The teammates `user` checks replies of: working ones, whose owner may act. Each side names it all, so an `or` with it still seeks. */
export const reviewedBy = (user: string) =>
  sql`((teammates.owner_id=${user} and ${working}) or (teammates.backup_id=${user} and ${working}))`;
/** The teammates handed to `user`, who has yet to wake them. */
export const handedTo = (user: string) =>
  sql`(teammates.owner_id=${user} and teammates.state='paused' and teammates.handover_at is not null)`;
/**
 * Whether an erasure for teammate `id` still has to clean its store: either
 * queued for `cleanupTeammates`, or a person's erasure not yet handed off to
 * it (`organization/erasure/person-erasure.ts`).
 */
export const erasing = (id: string | SQL) =>
  sql`(exists (select 1 from teammate_erasures e where e.teammate_id=${id} and e.phase='pending')
    or exists (select 1 from person_erasures p join teammate_erasures e on e.teammate_id=${id} and e.kind='person' and e.lookup=p.user_id and e.phase='touched')
    or exists (select 1 from person_erasures p join teammate_erasures e on e.teammate_id=${id} and e.kind='address' and e.lookup=p.email_hash and e.phase='touched'))`;
/**
 * Refuses `user` new work by the teammate `row`, which is paused, saying
 * who can wake it: themselves (`canWake`), or its owner, by the name its
 * public profile gives (`publicOf`).
 */
const refusePaused = (row: Row & { admin: number }, user: string): never => {
  if (row.owner_id === user || !!row.admin) {
    throw teammateErrors.create("teammate.paused", { canWake: true });
  }
  throw teammateErrors.create(
    "teammate.paused",
    row.owner_name === null ? undefined : { ownerName: row.owner_name }
  );
};
export interface Row {
  id: Key["teammateId"];
  name: string;
  role: string;
  starter: Public["starter"];
  hue: Public["hue"];
  shape: Public["shape"];
  variant: Public["variant"];
  owner_name: string | null;
  backup_name: string | null;
  calendar: number;
  /** What its owner shares now, as JSON (`sharedSchema`). */
  shared: string | null;
  owner_id: string | null;
  backup_id: string | null;
  outside_mail: "review" | "off";
  generation: number;
  state: Public["state"];
  created_at: number;
}
interface LiveRow extends Row {
  admin: number;
  blueprintId: BlueprintId | null;
}
const sharedSchema = z.object({
  id: blueprintIdSchema,
  description: z.string(),
});
export const publicOf = (row: Row): Public => ({
  teammateId: row.id,
  name: cleanTeammateText(row.name),
  role: cleanTeammateText(row.role),
  starter: row.starter,
  hue: row.hue,
  shape: row.shape,
  variant: row.variant,
  ownerName: row.owner_name,
  offersTimes:
    row.starter === "demos" && row.state === "active" && !!row.calendar,
  ownerId: row.owner_id,
  state: row.state,
  // One in an earlier format is still named here: getting it is refused
  // (`version.outdated`) until its owner shares it again.
  shared: sharedSchema.safeParse(JSON.parse(row.shared ?? "null")).data ?? null,
});
/** Whether edition `b` is shared now: its Soul works, and still has the owner who shared it, who may still act. */
const published = sql`${mayActSql(sql`b.marked_by`)}
  and exists(select 1 from teammates t where t.id=b.teammate_id and t.owner_id=b.marked_by and t.state='active')`;
/** What shows a Soul: its name, its look and what it does. */
export const face = sql`teammates.name,teammates.hue,teammates.shape,teammates.variant,teammates.starter`;
export const ownerName = sql`(select name from users where id=teammates.owner_id) owner_name`;
export const profileColumns = sql`${ownerName},(select json_object('id',b.id,'description',json_extract(b.definition,'$.description')) from blueprints b where b.teammate_id=teammates.id and ${published}) shared,(select name from users where id=teammates.backup_id) backup_name,exists(select 1 from permissions p where p.subject_type='teammate' and p.subject_id=teammates.id and p.requested_by=teammates.owner_id and p.status='active') calendar`;
/** Whether a teammate's owner, where it has one, may act: while they are suspended nobody finds it. */
const ownerActs = sql`(owner_id is null or ${mayActSql(sql`teammates.owner_id`)})`;
/**
 * The working teammates `user` owns that may write to people outside: those
 * that write a reply on their own Home (home/soul.ts). Never one they are
 * only the backup of, nor one with no set work yet, nor one for quotes or
 * demos: Home puts no prices or free times under a reply.
 */
export const ownWritersOf = async (env: Env, user: string) =>
  await drizzle(env.DB).all<HomeSoul & Pick<Row, "generation" | "role">>(
    sql`select id "teammateId",name,hue,shape,role,generation from teammates where owner_id=${user} and ${working} and outside_mail='review' and starter='answers' and role!='' order by lower(name),id`
  );
/**
 * Of `user`'s own teammates the working ones (`theirs`), as their page
 * lists them, and those of `ids` colleagues find now (`teammatesNow`). One
 * of a colleague's, whose backup `user` may be, is named with its owner.
 */
export const soulsOf = async (
  env: Env,
  user: string,
  ids: readonly string[]
) => {
  const rows = await drizzle(env.DB).all<
    Pick<Row, "id" | "name" | "role" | "owner_id" | "owner_name"> & {
      theirs: number;
    }
  >(
    sql`select id,name,role,owner_id,${ownerName},${reviewedBy(user)} theirs from teammates where state!='erased' and (${reviewedBy(user)} or (id in (select value from json_each(${JSON.stringify(ids)})) and ${ownerActs})) order by lower(name),id`
  );
  return rows.map(({ id, name, role, owner_id, owner_name, theirs }) => ({
    id,
    name: cleanTeammateText(
      owner_id === user || owner_name === null
        ? name
        : `${name} (${owner_name})`
    ),
    role: cleanTeammateText(role),
    theirs: !!theirs,
  }));
};
/** The teammates colleagues find now, of `ids` alone where given: one whose owner is suspended is found by nobody (`requireTeammate`). */
export const teammatesNow = async (
  env: Env,
  ids?: readonly string[]
): Promise<Public[]> => {
  if (ids?.length === 0) {
    return [];
  }
  const rows = await drizzle(env.DB).all<Row>(
    sql`select *,${profileColumns} from teammates where state!='erased' and ${ownerActs} and ${ids === undefined ? sql`1` : sql`id in (select value from json_each(${JSON.stringify(ids)}))`} order by lower(name),id`
  );
  return rows.map(publicOf);
};
export interface Edge {
  formerAllowed?: boolean;
  kind: "person" | "address";
  lookup: string;
}
export const permitted = (id: string, edges: Edge[], active = true) =>
  sql.join(
    edges.map(({ kind, lookup, formerAllowed }) => {
      const person =
        active && formerAllowed !== true
          ? mayActSql(lookup)
          : sql`NOT ${erasureBegan(lookup)}`;
      return sql`(not exists(select 1 from teammate_erasures where teammate_id=${id} and kind=${kind} and lookup=${lookup} and phase!='touched') and ${kind === "person" ? person : sql`not exists(select 1 from person_erasures where email_hash=${lookup})`})`;
    }),
    sql` and `
  );
// One JSON binding keeps the permission check independent of the number of senders.
const sendersStand = (id: string, addresses: readonly string[] = []) =>
  addresses.length > 0
    ? sql`not exists (select 1 from json_each(${JSON.stringify(addresses)}) as sender
        where exists(select 1 from teammate_erasures where teammate_id=${id} and kind='address' and lookup=sender.value and phase!='touched')
           or exists(select 1 from person_erasures where email_hash=sender.value))`
    : sql`1`;
/** Whom a draft is between: erasing one of them hides it. */
export interface Parties {
  author: string | null;
  participant: string | null;
  contact_hash: string | null;
}
export const edgesOf = (draft: Parties): Edge[] => [
  ...(draft.author === null
    ? []
    : [{ kind: "person" as const, lookup: draft.author, formerAllowed: true }]),
  ...(draft.participant === null
    ? []
    : [{ kind: "person" as const, lookup: draft.participant }]),
  ...(draft.contact_hash === null
    ? []
    : [{ kind: "address" as const, lookup: draft.contact_hash }]),
];
/**
 * The teammate `key` names, for `user` with the right `need` to it.
 * `state`: `any`, or only one that is `working` now, refused while it is
 * paused; with `workingOrOwned`, its owner has it paused too. `parties`:
 * whom a draft of its is between, refused once one of them is erased, and
 * with `acting` once one who takes part in it may no longer act. `gone` are
 * those of `wrote`, whose work is in that draft, who were erased, also while
 * the clean-up still has to take it.
 */
export const requireTeammate = async (
  env: Env,
  user: string,
  key: Pick<Key, "teammateId"> & Partial<Key>,
  need:
    | "owner"
    | "playbook"
    | "review"
    | "manage"
    | "admin"
    | "public" = "public",
  state: "any" | "working" | "workingOrOwned" = "any",
  {
    parties,
    addresses,
    acting,
    wrote = [],
  }: {
    parties?: Parties;
    /** Batch of senders considered for a saved trial, checked with ownership. */
    addresses?: readonly string[];
    acting?: boolean;
    wrote?: (string | null | undefined)[];
  } = {}
) => {
  // While its owner is suspended it does no work, and admins can still find
  // it a new one.
  const managed =
    state === "any" && need !== "owner" && need !== "review"
      ? mayActSql(user, true)
      : sql`0`;
  const edges = parties === undefined ? [] : edgesOf(parties);
  const partiesStand =
    edges.length === 0 ? sql`1` : permitted(key.teammateId, edges, acting);
  const row = await drizzle(env.DB).get<
    LiveRow & { stands: number; gone: string }
  >(
    sql`select *,${profileColumns},${mayActSql(user, true)} as admin,
      (select id from blueprints where teammate_id=teammates.id) blueprintId,
      (${partiesStand} and ${sendersStand(key.teammateId, addresses)}) as stands,
      (select json_group_array(user_id) from person_erasures where user_id in (select value from json_each(${JSON.stringify(wrote)}))) as gone
      from teammates where id=${key.teammateId} and state!='erased' and ${mayActSql(user)} and (owner_id is null or ${mayActSql(sql`teammates.owner_id`)} or ${managed})`
  );
  if (row === undefined) {
    return refuse("not_found");
  }
  const owner = row.owner_id === user;
  const manage = owner || !!row.admin;
  if (
    !{
      owner,
      playbook: readsPlaybook(row, user),
      review: reviewsTeammate(row, user),
      manage,
      admin: !!row.admin,
      public: true,
    }[need]
  ) {
    return refuse("forbidden");
  }
  if (key.generation !== undefined && key.generation !== row.generation) {
    return refuse("conflict");
  }
  if (
    row.state !== "active" &&
    (state === "working" || (state === "workingOrOwned" && !owner))
  ) {
    return refusePaused(row, user);
  }
  if (!row.stands) {
    return refuse("not_found");
  }
  const gone = z.array(z.string()).parse(JSON.parse(row.gone));
  return { ...row, gone: new Set<string | null>(gone) };
};
export const profileOf = (row: LiveRow, user: string): Profile => {
  const owner = row.owner_id === user;
  const calendar = row.calendar ? "active" : "none";
  const rights: Profile["rights"] = [];
  if (row.state === "active") {
    rights.push("assign");
    if (owner) {
      rights.push("markBlueprint");
    }
  }
  if (row.starter === "demos") {
    rights.push("calendar", "calendarOptions");
  }
  if (owner || row.admin) {
    rights.push("update", "delete", "unmarkBlueprint");
  }
  if (readsPlaybook(row, user)) {
    rights.push("playbook");
  }
  if (owner) {
    rights.push("savePlaybook", "learn", "eraseContact", "rehearse");
  }
  if (reviewsTeammate(row, user)) {
    rights.push("draft", "threads", "mailboxes");
  }
  return {
    ...publicOf(row),
    generation: row.generation,
    rights,
    calendar: reviewsTeammate(row, user) ? calendar : null,
    management:
      owner || row.admin
        ? {
            blueprintId: row.blueprintId,
            backupId: row.backup_id,
            backupName: row.backup_name,
            outsideMail: row.outside_mail,
          }
        : null,
  };
};
export const eventFor = (
  actor: AuditActor,
  key: Key,
  action: string,
  fields: Record<string, string | number | boolean> = {}
) =>
  createAuditEvent(
    {
      actor,
      action: `teammate.${action}`,
      target: { type: "teammate", id: key.teammateId },
      detail: { generation: key.generation, ...fields },
    },
    "core"
  );
export const personEdges = async (env: Env, user: string): Promise<Edge[]> => {
  const email = await env.DB.prepare("select email from users where id=?")
    .bind(user)
    .first<string>("email");
  if (email === null) {
    return refuse("forbidden");
  }
  return [
    { kind: "person", lookup: user },
    { kind: "address", lookup: await emailHashOf(env, email) },
  ];
};
/** Names by id, of whoever may still act: a card names no one else. */
export type People = ReadonlyMap<string, string>;
export const personIn = (
  people: People,
  userId: string | null
): Card["requester"] => {
  const name = userId === null ? undefined : people.get(userId);
  return userId === null || name === undefined ? null : { userId, name };
};
/** The workflow `id` as `user` may open it, by its role in it now; null where they can't, or it is gone. */
export const workflowSeenBy = async (
  env: Env,
  user: string,
  id: string
): Promise<NonNullable<Card["workflow"]> | null> => {
  const [found] = await drizzle(env.DB).all<{
    name: string;
    title: string | null;
  }>(
    sql`select name,title from workflow_resources where id=${id} and deleted_at is null and ${workflowRoleSql(env, user, id)}`
  );
  return found === undefined ? null : { id, name: workflowLabel(found) };
};
/**
 * Whether `user` may be shown the drafts `workflows` asked for (null: a person
 * did): of those, the ones whose data they may read, as whoever checks a draft
 * now need not be who the run was let ask. `unchecked`: connect couldn't say
 * of some, which are left out.
 */
export const workflowsShown = async (
  env: Env,
  user: string,
  workflows: readonly (string | null)[]
): Promise<{ shown: string[]; unchecked: boolean }> => {
  const asked = workflows.filter((id) => id !== null);
  if (asked.length === 0) {
    return { shown: [], unchecked: false };
  }
  const unchecked = new Set<string>();
  const readable = await readableWorkflows(env, asked, user, unchecked);
  return { shown: [...readable.keys()], unchecked: unchecked.size > 0 };
};
/** Whether each of `people` may read now what `workflow` found: `unavailable` where connect can't say. */
export const mayAllRead = async (
  env: Env,
  people: readonly string[],
  workflow: string
): Promise<Check> => {
  const each = await Promise.all(
    people.map(async (user) => await workflowsShown(env, user, [workflow]))
  );
  const not = each.filter(({ shown }) => shown.length === 0);
  if (not.length === 0) {
    return "current";
  }
  return not.every(({ unchecked }) => unchecked) ? "unavailable" : "changed";
};
/**
 * Whether what is written now was told nothing of the workflow that `was`
 * looked up. The text told of it is not gone on from then, or it says as true
 * what nobody asked again; and a remark on that text may quote it, while
 * nobody asks any more who may read that.
 */
export const lookupGone = (
  was: { workflow: string } | undefined,
  now: { workflow: string } | null | undefined
): boolean => was !== undefined && was.workflow !== now?.workflow;
/** What a list needs to decide whether `user` may see a draft's `asks`. */
export interface AskCheck {
  mailbox: string | null;
  asks: number;
  pins: readonly Pin[];
  found: string | null;
  readers: readonly string[];
}
/** How many things a draft to check still needs from who checks it, where any. */
export const asksOf = (asks: number | undefined) =>
  asks !== undefined && asks > 0 ? { asks } : {};
/**
 * How many things each draft still needs, only where `user` may read the
 * proof it rests on: none whose writer was erased, whose Brain evidence is
 * withheld/erased/unavailable, or whose lookup workflow they may not read.
 */
export const visibleAsks = async (
  env: Env,
  user: string,
  rows: readonly { id: string; state: string; ask: AskCheck | null }[]
): Promise<Map<string, number>> => {
  const candidates = rows.filter(
    (row): row is { id: string; state: string; ask: AskCheck } =>
      row.state === "review" &&
      row.ask !== null &&
      row.ask.asks > 0 &&
      (row.ask.mailbox === null || row.ask.mailbox === user)
  );
  if (candidates.length === 0) {
    return new Map();
  }
  const readers = [...new Set(candidates.flatMap(({ ask }) => ask.readers))];
  const workflows = [
    ...new Set(
      candidates
        .map(({ ask }) => ask.found)
        .filter((id): id is string => id !== null)
    ),
  ];
  const anyPins = candidates.some(({ ask }) => ask.pins.length > 0);
  const [erased, shownWorkflows, evidence] = await Promise.all([
    readers.length === 0
      ? new Set<string>()
      : drizzle(env.DB)
          .all<{ id: string }>(
            sql`select user_id id from person_erasures where user_id in (select value from json_each(${JSON.stringify(readers)}))`
          )
          .then((found) => new Set(found.map(({ id }) => id))),
    workflowsShown(env, user, workflows),
    anyPins
      ? import("../home/company-evidence.ts").then(
          async ({ verifyCompanyEvidenceOfEach }) =>
            await verifyCompanyEvidenceOfEach(
              env,
              user,
              candidates.map(({ ask }) => ask.pins)
            )
        )
      : candidates.map((): Check => "current"),
  ]);
  const readable = new Set(shownWorkflows.shown);
  const shown = new Map<string, number>();
  for (const [at, { id, ask }] of candidates.entries()) {
    const state = evidence[at];
    if (
      ask.readers.some((reader) => erased.has(reader)) ||
      (ask.found !== null && !readable.has(ask.found)) ||
      (state !== "current" && state !== "changed")
    ) {
      continue;
    }
    shown.set(id, ask.asks);
  }
  return shown;
};
/** Who copied it last, as a card shows it. */
export const copyOf = (
  draft: {
    copied_at: number | null;
    copied_by: string | null;
    copied_edited: number | null;
  },
  people: People
): Card["copied"] => {
  const by = personIn(people, draft.copied_by);
  return by && draft.copied_at !== null
    ? {
        by,
        at: new Date(draft.copied_at).toISOString(),
        edited: draft.copied_edited === 1,
      }
    : null;
};
/**
 * What a list of drafts may show, of any number of teammates, in one
 * query: the drafts an erasure hides, the working teammates `user` checks
 * replies of, and the names of those of `people` who may still act.
 */
export const draftVisibility = async (
  env: Env,
  user: string,
  drafts: (Parties & { id: string; teammateId: string })[],
  people: (string | null)[]
): Promise<{
  hidden: ReadonlySet<string>;
  reviews: ReadonlySet<string>;
  people: People;
}> => {
  // Nothing to show asks nothing: how Home finds most people's list.
  if (drafts.length === 0) {
    return { hidden: new Set(), reviews: new Set(), people: new Map() };
  }
  const edges = JSON.stringify(
    drafts.flatMap((draft) =>
      edgesOf(draft).map(({ kind, lookup }) => [
        draft.id,
        draft.teammateId,
        kind,
        lookup,
      ])
    )
  );
  const teammateIds = JSON.stringify([
    ...new Set(drafts.map(({ teammateId }) => teammateId)),
  ]);
  const asked = JSON.stringify([...new Set(people)]);
  const rows = await drizzle(env.DB).all<{
    what: "draft" | "person" | "teammate";
    id: string;
    name: string;
  }>(
    sql`select 'draft' what,value->>0 id,'' name from json_each(${edges}) where exists(select 1 from teammate_erasures where teammate_id=value->>1 and kind=value->>2 and lookup=value->>3 and phase!='touched') or (value->>2='person' and ${erasureBegan(sql`value->>3`)}) or (value->>2='address' and exists(select 1 from person_erasures where email_hash=value->>3))
    union all select 'teammate',id,'' from teammates where id in (select value from json_each(${teammateIds})) and ${reviewedBy(user)} and ${mayActSql(user)}
    union all select 'person',id,name from users where id in (select value from json_each(${asked})) and ${mayActSql(sql`users.id`)}`
  );
  const named: People = new Map(
    rows.flatMap(({ what, id, name }) =>
      what === "person" ? [[id, name]] : []
    )
  );
  const of = (kind: (typeof rows)[number]["what"]) =>
    rows.filter(({ what }) => what === kind);
  return {
    hidden: new Set(of("draft").map(({ id }) => id)),
    reviews: new Set(of("teammate").map(({ id }) => id)),
    people: named,
  };
};
// An address erased from a teammate stays excluded even if hired later.
// Only explain the refusal to the caller, never return the matching address.
export const excludedAddresses = async (
  env: Env,
  id: string,
  hashes: string[]
) => {
  if (hashes.length === 0) {
    return new Set<string>();
  }
  const { results } = await env.DB.prepare(
    "select lookup from teammate_erasures where teammate_id=? and kind='address' and lookup in (select value from json_each(?)) and phase!='touched'"
  )
    .bind(id, JSON.stringify(hashes))
    .all<{ lookup: string }>();
  return new Set(results.map(({ lookup }) => lookup));
};
export const checkAddresses = async (env: Env, id: string, edges: Edge[]) => {
  const keys = edges
    .filter((edge) => edge.kind === "address")
    .map((edge) => edge.lookup);
  const excluded = await excludedAddresses(env, id, keys);
  if (excluded.size > 0) {
    refuse("excluded");
  }
};
export const touchEdges = (env: Env, id: string, edges: Edge[], guard: SQL) =>
  edges.map(({ kind, lookup }) =>
    insertWhere(
      drizzle(env.DB),
      teammateErasures,
      {
        teammateId: id,
        kind,
        lookup,
        keyVersion: kind === "address" ? emailKeyVersion : null,
        phase: "touched",
        operationId: null,
        nextAt: null,
        attempts: 0,
        completedAt: null,
      },
      guard
    ).onConflictDoNothing()
  );
// The edition ID changes on every publication. Check the same edition at
// the insert, after the new teammate has prepared its own first playbook.
const edition = (id: string) =>
  sql`from blueprints b where b.id=${id} and ${published}`;

interface StoredSoul {
  definition: string;
  definitionHash: string;
}
const readSoul = async ({ definition, definitionHash }: StoredSoul) => {
  if ((await sha256Hex(definition)) !== definitionHash) {
    throw new Error("A stored Soul definition doesn't match its hash");
  }
  try {
    return soulDefinitionSchema.parse(JSON.parse(definition));
  } catch {
    throw outdated();
  }
};

const setupFromBlueprint = async (env: Env, id: string): Promise<Setup> => {
  const stored = await drizzle(env.DB).get<StoredSoul>(
    sql`select b.definition,b.definition_hash definitionHash ${edition(id)}`
  );
  if (stored === undefined) {
    return refuse("not_found");
  }
  const {
    $schema: _format,
    description: _description,
    ...setup
  } = await readSoul(stored);
  return { ...setup, outsideMail: "off" };
};
/** The Soul `input` makes: core writes the playbook of a ready-made one its person picked, and one made by its name and look alone has no set work yet. */
const setupFrom = async (
  env: Env,
  by: Identity,
  input: Input<"create"> | Input<"createFromBlueprint">,
  key: string
): Promise<Setup> => {
  if ("blueprint" in input) {
    return await setupFromBlueprint(env, input.blueprint);
  }
  const { role = "", playbook = "" } = input;
  const asked = { ...input, role, playbook };
  if (input.picked === undefined) {
    return asked;
  }
  const { wholePlaybook } = await import("./playbook.ts");
  return { ...asked, playbook: await wholePlaybook(env, by, asked, key) };
};
/**
 * Makes `by` the teammate `input` says, once by its key: asked again, the
 * same one answers. Refused (`teammate.conflict`) for a key that made
 * another before, unless that one `stands`, whatever this asks.
 */
export const createProfile = async (
  env: Env,
  by: Identity,
  input: Input<"create"> | Input<"createFromBlueprint">,
  stands = false
) => {
  const db = drizzle(env.DB);
  const request = await requestDigest(env, ["create", by.userId, input.key]);
  const hash = await requestDigest(env, ["setup", input]);
  const existing = async () =>
    await db.get<{ id: Key["teammateId"]; create_hash: string }>(
      sql`select id,create_hash from teammates where create_key=${request}`
    );
  let row = await existing();
  if (row === undefined) {
    const owner =
      "blueprint" in input ? by.userId : (input.ownerId ?? by.userId);
    // Before the teammate's object is made: a refusal leaves nothing behind.
    // The insert below asks again, as part of the write.
    const { admin, canCreate } = await rightsOf(env, by.userId);
    if (owner === by.userId ? !canCreate : !admin) {
      return refuse("forbidden");
    }
    // A retry can still find its own teammate after the edition was withdrawn.
    const { backup, available, detail } =
      "blueprint" in input
        ? {
            backup: null,
            available: sql`exists(select 1 ${edition(input.blueprint)})`,
            detail: { blueprint: input.blueprint },
          }
        : {
            backup: input.backupId ?? null,
            available: sql`1`,
            detail: null,
          };
    if (backup !== null && (backup === owner || owner !== by.userId)) {
      return refuse("forbidden");
    }
    const setup = await setupFrom(env, by, input, request);
    const id = teammateIdSchema.parse(`tm_${crypto.randomUUID()}`);
    const edges = [
      ...(await personEdges(env, owner)),
      ...(backup === null ? [] : await personEdges(env, backup)),
    ];
    const until = Date.now() + 600_000;
    const event = eventFor(
      actorOf(by),
      { teammateId: id, generation: 1 },
      "created",
      {
        starter: setup.starter,
        ...detail,
        ...(owner === by.userId ? {} : { ownerId: owner }),
        ...(backup === null ? {} : { backupId: backup }),
      }
    );
    await teammateObject(env, id).prepare(id, setup.playbook, until);
    const now = Date.now();
    await auditedBatch(env, db, [
      insertWhere(
        db,
        teammates,
        {
          id,
          createKey: request,
          createHash: hash,
          state: "active",
          generation: 1,
          ownerId: owner,
          backupId: backup,
          name: setup.name,
          role: setup.role,
          hue: setup.hue,
          shape: setup.shape,
          variant: setup.variant,
          starter: setup.starter,
          outsideMail: setup.outsideMail,
          erasureFloor: 0,
          handoverAt: null,
          createdAt: now,
          updatedAt: now,
        },
        sql`${available} and ${owner === by.userId ? creation(by.userId) : mayActSql(by.userId, true)} and ${permitted(id, edges)} and unixepoch()*1000<${until}`
      ).onConflictDoNothing({ target: teammates.createKey }),
      outboxedEventWhere(db, event, sql`changes()>0`),
      ...touchEdges(env, id, edges, storedEvent(event.id)),
    ]);
    row = await existing();
    if (row === undefined) {
      const present = await db.get(sql`select 1 where ${available}`);
      return refuse(present === undefined ? "not_found" : "forbidden");
    }
  }
  if (!stands && row.create_hash !== hash) {
    return refuse("conflict");
  }
  return profileOf(
    await requireTeammate(env, by.userId, { teammateId: row.id }, "manage"),
    by.userId
  );
};
const changeDetail = (
  input: Input<"update">
): { field: string } & Record<string, string> => {
  if ("ownerId" in input) {
    return { field: "owner", ownerId: input.ownerId };
  }
  if ("backupId" in input) {
    return input.backupId === null
      ? { field: "backup" }
      : { field: "backup", backupId: input.backupId };
  }
  return { field: "state" in input ? "state" : "profile" };
};
const managementRight = (field: string) => {
  if (field === "owner") {
    return "admin" as const;
  }
  return field === "backup" ? ("owner" as const) : ("manage" as const);
};
const revokeCalendars = (
  db: ReturnType<typeof drizzle>,
  id: string,
  event: string,
  by: string
) =>
  db
    .update(permissions)
    .set({ status: "revoked", revokedAt: new Date(), revokedBy: by })
    .where(
      sql`subject_type='teammate' and subject_id=${id} and status!='revoked' and ${storedEvent(event)}`
    );
const handoverAt = (transfer: boolean, state: Row["state"]) => {
  if (transfer) {
    return Date.now();
  }
  return state === "active" ? null : undefined;
};
/**
 * Whether what is being written has to begin again. One that may no longer
 * go outside finds that out by itself (`#write`, teammate.ts).
 */
const interruptedBy = (row: Row, { ownerId, role, state }: Profile) =>
  row.owner_id !== ownerId || row.role !== role || row.state !== state;
/**
 * The edges of whom a change names, and of the owner it puts to work again:
 * someone suspended since they were named never keeps the others from pausing
 * a teammate or turning its mail off.
 */
const newEdges = async (
  env: Env,
  row: Row,
  to: { ownerId: string | null; backupId: string | null; state: Row["state"] }
): Promise<Edge[]> => {
  const starts = to.state === "active" && row.state !== "active";
  const named = [
    to.ownerId === row.owner_id && !starts ? null : to.ownerId,
    to.backupId === row.backup_id ? null : to.backupId,
  ].filter((user) => user !== null);
  const edges = await Promise.all(
    named.map(async (user) => await personEdges(env, user))
  );
  return edges.flat();
};
/**
 * Whether a Soul may be called and do this. The name it has already never
 * keeps anybody from turning its mail off; and one with no set work yet takes
 * a name and a look without it, where one that has work keeps some.
 */
const isFit = (
  was: { name: string; role: string },
  { name, role }: { name: string; role: string }
): boolean =>
  (name === was.name || !isRudeName(name)) && (role !== "" || was.role === "");

export const changeProfile = async (
  env: Env,
  by: Identity,
  input: Input<"update">
) => {
  const user = by.userId;
  const detail = changeDetail(input);
  const { field } = detail;
  const transfer = field === "owner";
  const row = await requireTeammate(env, user, input, managementRight(field));
  const ownerId = "ownerId" in input ? input.ownerId : row.owner_id;
  const previousBackup = transfer ? null : row.backup_id;
  const backupId = "backupId" in input ? input.backupId : previousBackup;
  const previousState = transfer ? "paused" : row.state;
  const state = "state" in input ? input.state : previousState;
  if (ownerId === null && state === "active") {
    return refuse("no_owner");
  }
  if (backupId !== null && backupId === ownerId) {
    return refuse("invalid");
  }
  const { name, role, hue, shape, variant, outsideMail } =
    "profile" in input
      ? input.profile
      : { ...row, outsideMail: row.outside_mail };
  if (!isFit(row, { name, role })) {
    return refuse("invalid");
  }
  if (
    (transfer && ownerId === row.owner_id) ||
    [
      name === row.name,
      role === row.role,
      hue === row.hue,
      shape === row.shape,
      variant === row.variant,
      outsideMail === row.outside_mail,
      state === row.state,
      ownerId === row.owner_id,
      backupId === row.backup_id,
    ].every(Boolean)
  ) {
    return { profile: profileOf(row, user), interrupt: false };
  }
  const edges = await newEdges(env, row, { ownerId, backupId, state });
  await checkAddresses(env, row.id, edges);
  const event = eventFor(
    actorOf(by),
    { ...input, generation: input.generation + 1 },
    "changed",
    detail
  );
  const db = drizzle(env.DB);
  const [result] = await auditedBatch(env, db, [
    db
      .update(teammates)
      .set({
        ownerId,
        backupId,
        handoverAt: handoverAt(transfer, state),
        state,
        name,
        role,
        hue,
        shape,
        variant,
        outsideMail,
        generation: input.generation + 1,
        updatedAt: Date.now(),
      })
      .where(
        sql`id=${row.id} and generation=${input.generation} and state!='erased' and ${mayActSql(user, transfer || user !== row.owner_id)} and ${edges.length ? permitted(row.id, edges) : sql`1`}`
      )
      .returning({ id: teammates.id }),
    outboxedEventWhere(db, event, sql`changes()>0`),
    ...(transfer ? [revokeCalendars(db, row.id, event.id, user)] : []),
    ...touchEdges(env, row.id, edges, storedEvent(event.id)),
  ]);
  if (!result.length) {
    return refuse("conflict");
  }
  const profile = profileOf(
    await requireTeammate(env, user, { teammateId: row.id }),
    user
  );
  return { profile, interrupt: interruptedBy(row, profile) };
};
/**
 * Gives the Soul in `row`, which has no set work yet, the work its owner `by`
 * said it is to do: as `actor`, who did so for them. Nothing is given
 * (`teammate.unavailable`) where that no longer stands as it is written, as
 * once they may not act: that is no word on what work it has.
 */
export const giveWork = async (
  env: Env,
  by: Identity,
  actor: AuditActor,
  row: Pick<Row, "generation" | "id">,
  work: Pick<Setup, "role" | "starter">
): Promise<void> => {
  const generation = row.generation + 1;
  const event = eventFor(actor, { teammateId: row.id, generation }, "changed", {
    field: "work",
  });
  const db = drizzle(env.DB);
  const [given] = await auditedBatch(env, db, [
    db
      .update(teammates)
      .set({ ...work, generation, updatedAt: Date.now() })
      .where(
        sql`id=${row.id} and generation=${row.generation} and role='' and owner_id=${by.userId} and state!='erased' and ${mayActSql(by.userId)}`
      )
      .returning({ id: teammates.id }),
    outboxedEventWhere(db, event, sql`changes()>0`),
  ]);
  if (given.length === 0) {
    refuse("unavailable");
  }
};
export const eraseProfile = async (
  env: Env,
  by: Identity,
  key: Key,
  address?: string
) => {
  const row = await requireTeammate(
    env,
    by.userId,
    key,
    address === undefined ? "manage" : "owner"
  );
  const kind = address === undefined ? "teammate" : "address";
  const lookup =
    address === undefined ? row.id : await emailHashOf(env, address);
  const operationId = crypto.randomUUID();
  const now = Date.now();
  const db = drizzle(env.DB);
  const event = eventFor(
    actorOf(by),
    { ...key, generation: key.generation + (address === undefined ? 1 : 0) },
    address === undefined ? "erased" : "contact.erased",
    address === undefined ? {} : { operationId }
  );
  const guard = sql`id=${row.id} and generation=${key.generation} and state!='erased' and ${mayActSql(by.userId, by.userId !== row.owner_id)}`;
  const enqueue = (condition: SQL) =>
    insertWhere(
      db,
      teammateErasures,
      {
        teammateId: row.id,
        kind,
        lookup,
        keyVersion: address === undefined ? null : emailKeyVersion,
        phase: "pending",
        operationId,
        nextAt: now,
        attempts: 0,
        completedAt: null,
      },
      condition
    ).onConflictDoUpdate({
      target: [
        teammateErasures.teammateId,
        teammateErasures.kind,
        teammateErasures.lookup,
      ],
      set: { phase: "pending", operationId, nextAt: now },
      setWhere: sql`phase='touched'`,
    });
  if (address === undefined) {
    await auditedBatch(env, db, [
      db
        .update(teammates)
        .set({
          ownerId: null,
          backupId: null,
          state: "erased",
          handoverAt: null,
          generation: key.generation + 1,
          name: null,
          hue: null,
          shape: null,
          variant: null,
          role: null,
          starter: null,
          outsideMail: null,
          createHash: "erased",
          updatedAt: now,
        })
        .where(guard),
      outboxedEventWhere(db, event, sql`changes()>0`),
      enqueue(storedEvent(event.id)),
      revokeCalendars(db, row.id, event.id, by.userId),
      db
        .delete(teammateDrafts)
        .where(sql` teammate_id=${row.id} and ${storedEvent(event.id)}`),
    ]);
  } else {
    if (
      await env.DB.prepare("select id from users where lower(email)=?")
        .bind(address)
        .first()
    ) {
      return refuse("member_contact");
    }
    await auditedBatch(env, db, [
      enqueue(
        sql`exists(select 1 from teammates where ${guard}) and not exists(select 1 from users where lower(email)=${address})`
      ),
      outboxedEventWhere(db, event, sql`changes()>0`),
    ]);
    await requireTeammate(env, by.userId, key, "owner");
  }
  const [receipt] = await db
    .select({ id: teammateErasures.operationId })
    .from(teammateErasures)
    .where(sql`teammate_id=${row.id} and kind=${kind} and lookup=${lookup}`);
  if (
    receipt === undefined ||
    receipt.id === null ||
    (address === undefined && receipt.id !== operationId)
  ) {
    return refuse("conflict");
  }
  return { id: receipt.id };
};
