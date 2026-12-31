import { actorOf } from "@grasp-os/shared/audit";
import { calendarInputHash, signCapability } from "@grasp-os/shared/capability";
import { connectErrors } from "@grasp-os/shared/connect";
import type { ConnectionOwner } from "@grasp-os/shared/connections";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { teammateActorSchema } from "@grasp-os/shared/ids";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { teammateErrors } from "@grasp-os/shared/teammates";
import type {
  Input,
  Key,
  TeammatesApi,
  Slot,
} from "@grasp-os/shared/teammates";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  auditedBatch,
  outboxedEventWhere,
  storedEvent,
} from "../audit/outbox.ts";
import { requireOfferedUse } from "../connections/offered.ts";
import { connectionOwnersOf } from "../connections/owners.ts";
import { personOf } from "../connections/person.ts";
import { classesOn } from "../connections/tool-classes.ts";
import { permissions, teammates } from "../db/core/schema.ts";
import { insertWhere } from "../db/insert-where.ts";
import {
  readBusyTimes,
  freeSlotsOf,
  offerStands,
  offerWindow,
} from "../home/calls.ts";
import {
  checkAddresses,
  mayActSql,
  eventFor,
  requireTeammate,
  permitted,
  personEdges,
  profileOf,
  refuse,
  touchEdges,
} from "./access.ts";
import { pageOf } from "./input.ts";

const actions = {
  google: "calendar.calendars.primary.events.list",
  microsoft: "me.calendarView.list",
};
const actionFor = (account: ConnectionOwner | undefined, person: string) => {
  if (
    !account ||
    account.ownerUserId !== person ||
    account.source !== "native" ||
    account.status !== "active"
  ) {
    return null;
  }
  const { provider } = account;
  return provider === "google" || provider === "microsoft"
    ? actions[provider]
    : null;
};
const sharesTeam = (owner: string, member: string | SQL) =>
  sql`(${owner}=${member} or exists(select 1 from team_members a join team_members b on b.team_id=a.team_id where a.user_id=${owner} and b.user_id=${member}))`;
const allowed = (owner: string, member: string | SQL) =>
  sql`(${mayActSql(member)} and ${sharesTeam(owner, member)})`;
const holder = sql`p.requested_by`;
const grants = async (env: Env, key: Key, owner: string) =>
  await drizzle(env.DB).all<{
    id: string;
    connectionId: string;
    user: string;
    name: string;
    status: "requested" | "active";
    actions: string;
    valid: number;
  }>(
    sql`select p.id,p.object_id connectionId,p.requested_by user,u.name,p.status,p.actions,(${allowed(owner, holder)} and p.personal and p.chat_id is null and p.resource is null and p.teams is null and p.object_type='connection' and (p.status='requested' or p.granted_by=p.requested_by)) valid from permissions p left join users u on u.id=p.requested_by where p.subject_type='teammate' and p.subject_id=${key.teammateId} and p.status!='revoked' order by p.id`
  );
const ownerOf = async (env: Env, user: string, key: Key) => {
  const teammate = await requireTeammate(env, user, key);
  if (teammate.starter !== "demos" || teammate.owner_id === null) {
    return refuse("forbidden");
  }
  return teammate.owner_id;
};
const compare = (a: string, b: string) => a.localeCompare(b);
export const calendarOptions = async (
  env: Env,
  by: Identity,
  key: Input<"calendarOptions">
): ReturnType<TeammatesApi["calendarOptions"]> => {
  const user = by.userId;
  const owner = await ownerOf(env, user, key);
  const page = pageOf(key);
  const listed = await env.CONNECT.listConnections(await personOf(env, by));
  const accounts = await connectionOwnersOf(
    env,
    listed
      .filter((item) => item.ownerUserId === user && item.source === "native")
      .map((item) => item.id)
  );
  const rows = await grants(env, key, owner);
  const options: Awaited<ReturnType<TeammatesApi["calendarOptions"]>>["items"] =
    [];
  if (
    (await drizzle(env.DB).get<{ ok: number }>(
      sql`select 1 ok where ${allowed(owner, user)}`
    )) !== undefined
  ) {
    for (const account of accounts) {
      if (actionFor(account, user) !== null) {
        options.push({
          connectionId: account.id,
          label:
            account.accountEmail ?? account.accountName ?? account.provider,
          status: "available",
        });
      }
    }
  }
  for (const row of rows) {
    if (row.user !== user && (user !== owner || !row.valid)) {
      continue;
    }
    const own = options.find((item) => item.connectionId === row.connectionId);
    if (own) {
      own.status = row.status;
    } else {
      options.push({
        connectionId: row.connectionId,
        label: row.name,
        status: row.status,
      });
    }
  }
  const sorted = options
    .toSorted(
      (a, b) =>
        compare(a.label, b.label) || compare(a.connectionId, b.connectionId)
    )
    .filter(
      (item) =>
        compare(item.label, String(page.at ?? "")) > 0 ||
        (item.label === page.at && compare(item.connectionId, page.id) > 0)
    );
  await requireTeammate(env, user, key);
  return page.finish(sorted, (item) => [item.label, item.connectionId]);
};

type Change = Input<"calendar">;
const operation = (input: Change) => {
  if ("share" in input) {
    return { kind: "share", id: input.share } as const;
  }
  if ("include" in input) {
    return { kind: "include", id: input.include } as const;
  }
  if ("remove" in input) {
    return { kind: "remove", id: input.remove } as const;
  }
  return { kind: "revoke", id: input.revoke } as const;
};
const bindingFor = async (id: string) => {
  const hash = await sha256Hex(JSON.stringify([id]));
  return `TM_CAL_${hash.slice(0, 48).toUpperCase()}`;
};
const consent = async (env: Env, by: Identity, key: Change) => {
  const user = by.userId;
  const owner = await ownerOf(env, user, key);
  const { kind, id } = operation(key);
  const selected = kind === "include" || kind === "remove";
  if (selected && owner !== user) {
    return refuse("forbidden");
  }
  const shared = await grants(env, key, owner);
  const prior = shared.find((row) => row.connectionId === id);
  const member = selected ? prior?.user : user;
  if (member === undefined || (prior && member !== prior.user)) {
    return refuse("forbidden");
  }
  const ending = kind === "remove" || kind === "revoke";
  if (
    (kind === "share") === !!prior ||
    (!ending && prior?.status === "active")
  ) {
    return refuse("conflict");
  }
  const [account] = ending ? [] : await connectionOwnersOf(env, [id]);
  const action = actionFor(account, member);
  if (
    !ending &&
    (action === null ||
      (prior && (!prior.valid || prior.actions !== JSON.stringify([action]))))
  ) {
    return refuse("forbidden");
  }
  return { owner, kind, id, prior, member, ending, action };
};
export const changeCalendar = async (env: Env, by: Identity, key: Change) => {
  const { owner, id, prior, member, ending, action } = await consent(
    env,
    by,
    key
  );
  const user = by.userId;
  const db = drizzle(env.DB);
  const now = new Date();
  const edges = ending ? [] : await personEdges(env, member);
  if (!ending) {
    await requireOfferedUse(env, id);
    await checkAddresses(env, key.teammateId, edges);
  }
  const binding = await bindingFor(id);
  const guard = sql`exists(select 1 from teammates where id=${key.teammateId} and generation=${key.generation} and owner_id=${owner} and state!='erased' and ${mayActSql(user)} and ${mayActSql(owner)} and ${ending ? sql`1` : sql`${permitted(key.teammateId, edges)} and ${sharesTeam(owner, member)}`})`;
  const write = prior
    ? db
        .update(permissions)
        .set(
          ending
            ? { status: "revoked", revokedBy: user, revokedAt: now }
            : { status: "active", grantedBy: member, grantedAt: now }
        )
        .where(
          sql`id=${prior.id} and binding=${binding} and status=${prior.status} and requested_by=${member} and ${guard}`
        )
    : insertWhere(
        db,
        permissions,
        {
          id: crypto.randomUUID(),
          subjectType: "teammate",
          subjectId: key.teammateId,
          objectType: "connection",
          objectId: id,
          actions: JSON.stringify([action]),
          binding,
          status: "requested",
          requestedBy: member,
          requestedAt: now,
          resource: null,
          requestedVia: null,
          grantedAt: null,
          grantedBy: null,
          revokedAt: null,
          revokedBy: null,
          chatId: null,
          workspaceId: null,
          reason: null,
          teams: null,
          personal: true,
        },
        guard
      ).onConflictDoNothing();
  const generation = key.generation + 1;
  const event = eventFor(
    actorOf(by),
    { teammateId: key.teammateId, generation },
    "changed",
    { field: "calendar" }
  );
  const results = await auditedBatch(env, db, [
    write,
    outboxedEventWhere(db, event, sql`changes()>0`),
    db
      .update(teammates)
      .set({ generation, updatedAt: now.getTime() })
      .where(sql`id=${key.teammateId} and ${storedEvent(event.id)}`)
      .returning({ id: teammates.id }),
    ...touchEdges(env, key.teammateId, edges, storedEvent(event.id)),
  ]);
  if (!results[2].length) {
    return refuse("conflict");
  }
  return profileOf(
    await requireTeammate(env, user, { teammateId: key.teammateId }),
    user
  );
};

type Grant = Awaited<ReturnType<typeof grants>>[number];
const activeGrants = async (env: Env, key: Key, owner: string) => {
  const shared = await grants(env, key, owner);
  const rows = shared.filter((row) => row.status === "active");
  if (
    !rows.some((row) => row.user === owner) ||
    rows.some((row) => !row.valid)
  ) {
    return [];
  }
  const accounts = await connectionOwnersOf(
    env,
    rows.map((row) => row.connectionId)
  );
  for (const row of rows) {
    const action = actionFor(
      accounts.find((account) => account.id === row.connectionId),
      row.user
    );
    if (action === null || row.actions !== JSON.stringify([action])) {
      return [];
    }
  }
  return rows;
};
export const stillCovered = async (
  env: Env,
  key: Key,
  owner: string | null,
  ids: string[]
) => {
  if (owner === null || !ids.length) {
    return false;
  }
  const [rows, on] = await Promise.all([
    activeGrants(env, key, owner),
    classesOn(env),
  ]);
  return (
    ids.length === rows.length &&
    ids.every((id) => rows.some((row) => row.id === id)) &&
    on.includes("read-own")
  );
};
const bound = z.union([z.iso.datetime(), z.iso.date()]);
const pageSchema = z.strictObject({
  complete: z.boolean(),
  next: z.string().min(1).nullable(),
  busy: z.array(z.strictObject({ start: bound, end: bound })),
});
type Actor = z.infer<typeof teammateActorSchema>;
const readBusy = async (
  env: Env,
  actor: Actor,
  grant: Grant,
  zone: string,
  window: { from: Date; until: Date },
  check: () => Promise<void>
) => {
  const connectionId = connectionIdSchema.parse(grant.connectionId);
  const [granted] = z
    .tuple([z.enum([actions.google, actions.microsoft])])
    .parse(JSON.parse(grant.actions));
  const provider = granted === actions.google ? "google" : "microsoft";
  return await readBusyTimes(provider, window, zone, async (action, input) => {
    const call = { connectionId, action, input };
    const context = {
      type: "teammate",
      actor,
      inputHash: await calendarInputHash(call),
    } as const;
    const on = await classesOn(env);
    if (!on.includes("read-own")) {
      return refuse("forbidden");
    }
    // As for every call core signs (bindings/bindings.ts `capabilityFor`): none
    // of a connector an admin turned off.
    await requireOfferedUse(env, connectionId);
    const capability = await signCapability(
      env.CAPABILITY_SIGNING_KEY,
      {
        subject: { type: "teammate", teammateId: actor.teammateId },
        mode: "teammate",
        onBehalfOf: grant.user,
      },
      {
        connectionId,
        action,
        origin: { context, permissionId: grant.id },
        context,
        readOnly: true,
        classesOn: on,
      }
    );
    await check();
    const result = await env.CONNECT.call({ ...call, capability });
    const { busy, next, complete } = pageSchema.parse(
      JSON.parse(result.output)
    );
    return complete === (next === null)
      ? { busy, next }
      : refuse("unavailable");
  });
};
/**
 * When the calendars shared with a teammate are taken. Each page is asked for
 * only while all of them still are, and nothing read is answered unless they
 * are after the last one, so none is checked again as it arrives.
 */
const busyTimes = async (
  env: Env,
  actor: Actor,
  zone: string,
  window: { from: Date; until: Date },
  check: () => Promise<void>
) => {
  const rows = await activeGrants(env, actor, actor.ownerId);
  const ids = rows.map((row) => row.id);
  const verify = async () => {
    if (!(await stillCovered(env, actor, actor.ownerId, ids))) {
      refuse("changed");
    }
    await check();
  };
  const all = await Promise.all(
    rows.map(
      async (row) => await readBusy(env, actor, row, zone, window, verify)
    )
  );
  await verify();
  return { busy: all.flat(), ids };
};
export const availableTimes = async (
  env: Env,
  actor: Actor,
  zone: string,
  check: () => Promise<void>
) => {
  const from = new Date();
  const until = new Date(from.getTime() + offerWindow.ahead);
  const { busy, ids } = await busyTimes(
    env,
    actor,
    zone,
    { from, until },
    check
  );
  // The day before the last is the last one looked at to its end.
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return {
    slots: freeSlotsOf(busy, from, zone).map((slot) => ({ ...slot, zone })),
    timesUntil: day.format(until.getTime() - 24 * 60 * 60 * 1000),
    ids,
  };
};
/**
 * Connect failures on a calendar read that may pass on a later try. A 500, 502,
 * 504 or egress timeout from Google or Microsoft arrives as
 * `connect.action_failed`; an unexplained 401/403 under the same code settles
 * as `teammate.unavailable` after the retry window rather than dropping an
 * approved reply on one failed request.
 */
const calendarMayPass: ReadonlySet<string> = new Set([
  "connect.server_unavailable",
  "connect.rate_limited",
  "connect.server_changed",
  "connect.class_changed",
  "connect.action_failed",
]);

/** Refuses unless every one of the times a reply offers can still be offered. */
export const requireFree = async (
  env: Env,
  actor: Actor,
  slots: Slot[],
  check: () => Promise<void>
) => {
  const [first] = slots;
  if (first === undefined) {
    return;
  }
  const stands = await offerStands(slots, new Date(), async (window) => {
    try {
      const { busy } = await busyTimes(env, actor, first.zone, window, check);
      return busy;
    } catch (error) {
      const code = teammateErrors.codeOf(error);
      if (code !== undefined && code !== "teammate.unavailable") {
        throw error;
      }
      const connect = connectErrors.codeOf(error);
      if (connect !== undefined && !calendarMayPass.has(connect)) {
        refuse("forbidden");
      }
      log.warn("teammate.calendar_unread", errorFields(error));
      return null;
    }
  });
  if (stands !== "free") {
    refuse(stands === "taken" ? "changed" : "unavailable");
  }
};
