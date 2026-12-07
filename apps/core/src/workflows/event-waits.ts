import { auditEventSchema } from "@grasp-os/shared/audit";
import type { AuditDetailValue, AuditEvent } from "@grasp-os/shared/audit";
import type { EventListener } from "@grasp-os/shared/connect";
import { eventListenerSchema } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import type { EventIngressKind } from "@grasp-os/shared/workflow-resources";
import type { ConnectorEvent } from "@grasp-os/shared/workflows";
import { and, asc, eq, gt, isNull, lte, ne, not, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import {
  auditedBatch,
  outboxedEventWhere,
  storedEvent,
  uuidFromHash,
} from "../audit-outbox.ts";
import {
  auditOutbox,
  eventSources,
  eventWaitRefusals,
  eventWaits,
  keptEventKeys,
  keptEventTakes,
  keptEvents,
  permissions,
  personErasures,
  stoppedConnections,
  workflowBindingApprovals,
} from "../db/core/schema.ts";
import { inList, queriesPerInvocationMax, statementsWithin } from "../db/d1.ts";
import { workspace } from "../durable-objects.ts";
import { personalWorkspaceId } from "../personal-workspace.ts";
import { resolveCatalogKeys } from "../workflow-catalog.ts";
import { isMatchKey, matchHashOf } from "./event-matches.ts";
import type { MatchKey } from "./event-matches.ts";
import {
  connectionInUseSql,
  connectionPrefix,
  consented,
  consentedFor,
  holdOverSql,
  keptPerStatement,
  notStoppedSql,
  openSql,
  payloadsDeleted,
  takesGoingSql,
  unusedSql,
} from "./kept-events.ts";
import { callingRunOf } from "./resource-authority.ts";
import type { CallingRun, FrozenCatalogBinding } from "./resource-authority.ts";
import { admitRunEvent, notStartedYet } from "./run-events.ts";

// Event waits on outside events (GRA-1560, GRA-1660): a workflow's `wait`
// with `match` (@grasp-os/workflow-schema's format) takes the first event
// of its types from where its event binding's approval names whose data
// has, at the match's field, the value the wait's enter step recorded:
// an event source's events (source-events.ts), or a connection's own
// events, as connect reads them (connector-events.ts), from the
// connection and part of it the workflow's own grant the approval names
// is on. Core matches, never the isolate: the run's code only records a
// value; which event a run takes is decided here, by equality of hashes
// in core's own database, and handed to the run's inbox through
// `admitRunEvent`, as every event is. Every event from where some
// approval names is kept, for a day, so a run that reaches its wait after
// the event came still takes it: each run whose wait matches it takes it
// once, as each run waiting when it came does. Threat model, written
// before the code, and how each is closed:
//
// - One run's event reaching another. An event reaches a run only by a
//   match: the SHA-256 of the field and the value, which the wait's enter
//   step recorded (held to the build's sealed template and to a text,
//   number or boolean, sealed-run.ts) and which core computes again from
//   the event's own data. A wait without a match takes no outside event
//   (publication refuses one on such a type: workflow-resources.ts), so
//   no event goes to whichever run waits first. A run takes only events
//   from the origin its binding's approval names, frozen at its start:
//   the source (`target.source`), or the connection and part its grant
//   is on (`target.permissionId`), through that binding, as a type its
//   contract takes from there (`ingress: "webhook"` or `"connector"`),
//   its data checked against that type's contract. An event source's
//   events never reach a connection's waits, nor a connection's a
//   source's: their origins differ, so a sender with a webhook source
//   can't pass its events off as a connection's. A matched event carries
//   its match as an engine attribute (`graspmatch`), and the run's wait
//   takes only an event with that attribute, so a match for one wait is
//   never taken by another wait of the same run on the same binding.
//   Every run waiting on the same match gets the event: each is a run
//   that asked for it.
// - A personal connection's events reaching someone else's run. Only its
//   owner's runs wait on them: a wait through a grant on a personal
//   connection is refused for any run acting for another person
//   (`workflow.event_denied`, the owner as connect said it when the
//   binding was approved, which never changes), so no other run's wait
//   is ever registered there, live or kept. What it reports is its
//   owner's (their mail): D1 keeps only what the checks need (its ID,
//   type, read action, the run that sent it if any, its owner, the hashes
//   of its values and its data), and its payload is in the owner's own
//   Workspace object (`keptPayloadIn`), read only once a wait of theirs
//   took it in D1, where the grant is checked (`payloadOf`); one gone
//   there (past its day, erased, or lost to a failure after D1 kept it)
//   hands nothing, never a copy from D1. Its hashes, and its waits'
//   match hashes, are keyed (HMAC) by a key only the owner's object holds
//   (`keyedIn`, `Workspace.keyedHashes`), asked once a delivery and once
//   a wait, so no one reading D1 can confirm a guess of a value (an
//   address, a subject) by hashing it; hand-offs carry the run's own
//   plain match, as its wait checks it. A shared connection's events
//   reach every waiting run its grant names: the admin's grant is the
//   gate, as for connector triggers and calls (GRA-2333 adds the
//   connection's audience to every workflow path).
// - An admin reading a person's mailbox. A personal connection's events
//   wake a wait only where its owner approved the binding themself
//   (`owner_consented_by` on the approval, `consented`): only an admin
//   approves, so an owner who isn't one can't yet (their own consent on
//   another admin's approval is GRA-2473). What is read and kept: from
//   that approval on, connect polls the connection for the types the
//   approval keeps the read actions of (`waitListeners`), every minute,
//   whether or not a run exists, and core keeps each event for its day,
//   its payload in the owner's own object, so a reply that comes between
//   a run's send and its wait is there for it. Who can cause it: the
//   owner alone, by approving. Who can end it: anyone whose act ends the
//   approval or the consent (revoking or replacing the approval, another
//   admin's replacing it carrying no consent; revoking the grant it
//   names; the disconnect; the owner's erasure), and what was kept goes
//   in the same batch as that act, `keptPerStatement` of it, the rest by
//   the next sweep (kept-events.ts `unusedKeptDeleted`, payloads right
//   after, of exactly the events deleted); none of those left is handed
//   meanwhile, as each take reads the run's approval and its consent in
//   its own statement (`takingSql`). Otherwise each event goes at its
//   day. The consent is to the version the owner reviewed as they
//   approved (`reviewed_version`), the owner's decision: a later version
//   may do something else with the mail. A run takes a personal event
//   only where it is of that version (`consentedFor`, read in the take's
//   statement), and a later version's wait is refused as its run reaches
//   it (`workflow.event_unconsented`) until the owner approves again,
//   reviewing it. The consent is of use, so listened for and kept, while
//   the reviewed version is the live one or a run of it is still under
//   way, which keeps what it was given consent for (kept-events.ts
//   `consented`), until the owner approves a later version: that approval
//   replaces the earlier one, so those runs take no more (their waits are
//   refused, `approval_revoked`, and run to their timeout). Publishing a
//   later version ends that use in its batch when no such run is left,
//   and the sweep once the last one ends. What the owner sees: their later
//   version's runs fail at that wait, its run page saying to approve;
//   nothing tells them as the version is published (GRA-2473, GRA-2474).
//   No audit event says how many of a personal connection's events were
//   kept or deleted, nor whether any were (A1): the acts that delete them
//   record only themselves. The workflow's builders and admins see its
//   runs, so the fields of the owner's mail a run received.
//   An approval by another admin reads nothing and keeps nothing, and a wait
//   through it is refused as its run reaches it, with a plain message
//   (`workflow.event_unconsented`). The owner's runs alone take the
//   events, as above. A workflow deleted leaves its kept events to the
//   sweep (`unusedSql`).
// - A connection heard without a grant. A run takes a connection's event
//   only while the grant its approval names is active, the workflow's
//   own, on that connection and part, allowing the read action whose data
//   the event carries, as connector triggers hear one. The grant is read
//   in the very statement that takes the event for the wait (`takes`,
//   `claimKept`), so one revoked as the event is routed takes nothing:
//   the refusal is audited, and the event stays kept for another run.
//   Connect listens only where such a grant is (`waitListeners`), and
//   checks a connector's own signatures itself, as it reads an event:
//   core takes connection events only from connect's outbox, over the
//   service binding, never from a request.
// - A kept event taken by the wrong run, by two, or by one run alone that
//   others needed. A kept event is taken by each run whose wait matches
//   it exactly (its data's value, origin and type), the same fan-out as an
//   event handed live: one run never takes from another what it needed
//   (two workflows waiting on one order, a loop on a broad match). Each
//   run takes it at most once (`kept_event_takes`, by event and run), and
//   each wait takes at most one event (by run and step), whether handed
//   live or taken kept, recorded in one conditional insert. Taking it is a
//   step the engine journals (host.ts, `listen`), so a replay of a wait
//   takes nothing again, and a try of its step again after a failure
//   finds the one it took, never another. One its run can't take (its
//   contract refuses the data, its approval went, its inbox is full) is
//   let go for that run's next wait, the refusal audited, and the wait
//   goes on to the next kept event of its match, never the same one
//   again (`event_wait_refusals`), at most `claimTries`. A kept event
//   whose payload isn't there (gone, or not yet written by the delivery
//   that keeps it) is passed over by that claim alone, without counting
//   and recording no refusal, so a later claim, or the delivery handing
//   it live, still hands it. A take handed
//   is marked so (`handed_at`), and never let go after, so a later wait
//   never takes it again. A wait is answered by one event because its
//   run's object says so, not D1: every event handed to a wait is
//   admitted under the wait's own key (`fenceOf`: its step and match),
//   and the run's object accepts one event a key, in the transaction that
//   checks it, the same event again as a duplicate and any other as a
//   conflict (`answered`), which puts nothing in its inbox. The takes in
//   D1 only save hand-offs that would come to nothing and route kept
//   events: a take holds its wait from the insert that makes it, and only
//   its holder (`holder`, a delivery's own, a wait's claim's per wait)
//   hands it or lets it go, while its hold lasts (`held_until`,
//   `takeHoldMs`); one that meets it held tries again later. Once sent to
//   the run (`sent_at`), which may then have it, no other event's
//   hand-off deletes it, and only the same event is handed to the wait
//   again, as its run answers it. One a hand-off left behind before
//   sending it, core cut off, holds the wait until its hold is over; then
//   the next hand-off of it takes it over only while what the run's
//   binding requires still holds, read in the statement that does, and
//   another event's deletes it. A kept event deleted leaves a take held,
//   handed or whose wait is still there; the sweep deletes it a day on
//   (`sweepEventWaits`). A
//   wait refused for a reason that can't change (`waitRefusals`, its run
//   ended) goes in the batch that audits its refusal, so no delivery
//   tries it again; one refused for the event's own reason keeps waiting,
//   and that event is never offered to it again. A connection's event is
//   handed to at most `waitsPerDelivery` waits a delivery, within its
//   share of D1's queries (`deliveryQueries`), and to at most
//   `waitsPerDeliveryAgain` once a run took it, tried to or refused it.
//   Waits that can never take it are passed over in the query that finds
//   them: those handed it or refusing it, a wait holding another event
//   (handed it, or taking it), and a run's other wait once one
//   of its waits took it. The rest go the untried first, then the least
//   recently tried (`event_waits.tried_at`, marked when a hand-off comes
//   to nothing it could keep, its run unreadable or not admitting the
//   event, which grants nothing), so the waits whose hand-off keeps
//   failing never hold back those behind them; past the bound the
//   delivery fails, kept or not, so connect delivers it again (`retry`).
//   The bound that remains, plainly: a wait registered already and past
//   the bound is offered the event only as connect delivers it again,
//   reaching at most `waitsPerDelivery` plus 47 times
//   `waitsPerDeliveryAgain` waits over connect's 48 attempts at it
//   (connect's events.ts `maxDeliveryAttempts`), besides waits refused
//   for good, each removed as it is tried. Once connect drops it (its
//   48th attempt failed, or, put off by the minute, a day after connect
//   first read it: `keptWindowMs`), it is never offered to such a wait
//   later, kept or not: a wait claims a kept event only as it registers.
//   That wait times out, and the only trace is connect's
//   `connection.events.dropped`. A source's event is handed to
//   every wait in its delivery, a request of its own, as before
//   connections' events came.
// - A delivery and a wait passing each other. A delivery keeps its event
//   before it looks for waits, and a wait registers before it looks for
//   kept events, so whichever comes second finds the other; both handing
//   it is the same event in the run's inbox, under the same key.
// - A wait taking an event after it ended. Each wait's row is deleted as
//   it ends, and past its deadline matches nothing; an event for a run
//   that ended takes nothing (`admitRunEvent` refuses it, audited), and
//   that run's rows go.
// - Replays and retries. A delivery's ID is its source and `webhook-id`
//   (source-events.ts), or its connection and the event's own ID
//   (connector-events.ts): each run gets it under a key of that ID and
//   its match, so the same delivery again is the same event in its inbox;
//   a kept event's ID is the same ID, so it is kept once, and a wait that
//   took it live and a claim are the same event.
// - A run woken by its own mail. A message a run sent carries its stamp
//   (mail-stamps.ts): that run is never handed it, however its wait
//   matches, live or kept (the kept event names the run, `stamped_run`,
//   read in the claim's statement), so mail it sent before its wait, or
//   between two waits, never answers it.
// - The source deleted, or a grant or approval revoked, while events are
//   kept. Deleting a source makes its kept events taken by nothing at
//   once (a claim reads the source live), and the clock deletes them, in
//   bounded batches (`sweepEventWaits`). A wait asks for its binding's
//   authority before it is reached (sealed-run.ts, `eventWait`), every
//   claim reads a connection's grant and the run's approval (and its
//   owner's consent) in its statement, and every admission reads the
//   approval again, so a revoked one takes nothing kept; the
//   event stays kept for another run, until it expires. With no active
//   approval naming its connection and part left, nothing more is kept,
//   nor a type no approval's contract takes (a trigger's other types).
// - A wait nothing will wake. Connect is told of at most
//   `eventListenersMax` listeners (connector-events.ts `listenersOf`); a
//   wait whose listener is past that, as its run reaches it, is refused
//   (`workflow.event_unheard`), so its run says why it won't wake rather
//   than time out. The host journals a wait's entering, so it is asked
//   once: a listener cut later leaves its wait to its deadline, and
//   telling the run's owner as it is cut is GRA-2474's.
// - A connection disconnected, or its owner erased, while its events are
//   kept: connect records the disconnect in the write that stops the
//   connection, and core deletes its kept events (payloads in owners'
//   objects first) before that record leaves connect's outbox
//   (capture-erasures.ts), in bounded batches until none is left, marking
//   it stopped for good (`stopped_connections`, as connect never
//   reactivates a disconnected connection) in the same batch: a delivery
//   read before the disconnect that lands after keeps nothing, and no
//   wait takes one (`notStoppedSql`). An erasure deletes a personal
//   connection's by its owner in bounded batches, completing its
//   `connect` area only once none is left, and their payloads with their
//   Workspace object's own erasure (person-erasure.ts), the key with
//   them. None is kept once their erasure began: the erasure's record in
//   D1 is read before and after their key is asked for (`keyedIn`), and
//   their object refuses the key once its own erasure began. A payload
//   kept in their object as a disconnect, an erasure or the end of its
//   use came is deleted again (`keptPayloadIn`): no payload outlives its
//   row's use.
// - Floods. Only a signed delivery, or an event connect read through a
//   grant, reaches here. An origin keeps at most `keptPerSource` events at
//   once, counted in the statement that keeps one; past it an event isn't
//   kept (runs waiting then still get it), logged and audited once a day
//   for it. An event is kept only when some active approval names its
//   origin, so an origin nobody waits on keeps nothing. Each event is
//   indexed by at most `maxLeaves` values. A minute's delivery of
//   connections' events starts the triggers of as many as connect hands
//   at once (`eventsPerMinute`), whatever waits cost, as before waits
//   came; it routes to waits only those with a use, while its share of
//   D1's queries lasts, each charged the queries its routing made, and
//   puts the rest off to connect's second queue (connector-events.ts
//   `pumpConnectorEvents`), served each connection's oldest first, so a
//   flood on one connection holds back another's put-off events by one
//   place a take each. A put-off event never counts toward the room
//   connect reads into (connect's events.ts `outboxHeld`), so a flood of
//   events with waits never stops reading anywhere; it is bounded by its
//   day instead: core puts off at most the 100 events a minute connect
//   hands it, so at most 144,000 rows over a day, each up to an event's
//   64 Ki characters of payload (`maxEventPayloadLength`): about 0.3 GB at
//   a mail event's usual 2 KB, and at that bound, a flood of the largest
//   events, about 9.4 GB of ASCII in connect's D1, near its 10 GB. Each run's inbox bounds what
//   one sender fills of it (`source:<id>`, `connection:<id>`), as for any
//   sender.
// - The secret rotated, revoked or the source deleted mid-delivery. An
//   event is kept, and taken for any run, only while the secret it was
//   checked with is still the source's (`also`), read in the statement
//   that keeps it and in each that takes it, as a trigger's start is; one
//   that no longer holds is refused whole (`stale`, 401), handing nothing
//   more.
// - A retry carrying another event. A delivery's ID is kept with its type
//   and data as they first came (canonical JSON; a personal connection's
//   as its keyed hash, with its type and owner); one sent again under the
//   same ID with another type or data is refused whole (`conflict`),
//   handing nothing and adding nothing to what the kept one is matched
//   by, whose keys come only from its own data.
// - Privacy. A kept event holds an outside system's data, which may name
//   people: it is kept at most `keptWindowMs` (a day), for every run that
//   may yet wait for it, then deleted on the clock with its data, keys and
//   takes (`sweepEventWaits`, audited by origin and count), in bounded
//   batches until none is left past its day or its source, within a time
//   budget a run; every row not yet deleted counts toward its origin's
//   cap, so a backlog never lets one keep more. Each row is read again in
//   the statement that deletes it, and its payload goes from its owner's
//   object only once the row went: an approval that lands as the sweep
//   reads keeps both. A payload in an owner's object goes at its day by
//   the object's own alarm, whether or not the sweep came or its object
//   could be asked, and one whose row went is never handed. A personal connection's counts
//   are never audited, as they would tell of its mail, and a refusal on
//   one is audited once a wait step and reason, naming no event; its
//   owner learning that their events go unkept is GRA-2474's. A shared
//   connection's or
//   a source's names no person core could find it by, so erasing one
//   relies on that day; a personal connection's names its owner
//   (person-erasure-inventory.ts). Its keys are hashes. Nothing of it is
//   logged or audited but its delivery's hash, its origin and its type.

/** How long an event is kept for a wait reached after it came: a day. */
export const keptWindowMs = 24 * 60 * 60 * 1000;

/**
 * The most events one origin (an event source, or a connection's part)
 * keeps at once: a busy shop's or payment provider's day, each at most 64 KiB (a few KiB as such senders write
 * them).
 */
export const keptPerSource = 5000;

/** The most values of an event's data it may be matched by. */
const maxLeaves = 256;

/** How deep into an event's data its values are indexed. */
const maxLeafDepth = 8;

/** An event a source took (source-events.ts): its type and data. */
export interface SourceEvent {
  readonly source: string;
  /**
   * Its key: the hash of the source and its `webhook-id`, the same for
   * every retry of it.
   */
  readonly same: string;
  readonly type: string;
  readonly data: Json;
}

/** A connection's event, as a run's grant must allow it. */
interface FromConnection {
  readonly id: string;
  readonly resource: string | null;
  /** The read action whose data it carries. */
  readonly action: string;
  /**
   * A personal connection's owner, whose runs alone wait on it
   * (`originOfBinding`), whose own key keys what D1 keeps of it
   * (`keyedIn`), and whose erasure deletes it when kept.
   */
  readonly owner: string | null;
}

/** An outside event, as it is routed to waiting runs. */
interface Outside {
  /** Where from (`sourceOriginOf`, `connectionOriginOf`). */
  readonly origin: string;
  /** Its delivery's ID, the same for every delivery of it. */
  readonly same: string;
  readonly type: string;
  readonly data: Json;
  /** A connection's event: where from, as a grant must allow it. */
  readonly connection?: FromConnection;
  /** The run whose own mail it is, which is never handed it. */
  readonly stampedBy?: string;
}

/** Where an event source's events are from, as waits and kept events name it. */
const sourceOriginOf = (source: string): string => `source:${source}`;

/** Where a connection's events of part `resource` (or its own) are from. */
const connectionOriginOf = (
  connection: string,
  resource: string | null
): string => `${connectionPrefix}${JSON.stringify([connection, resource])}`;

/** The connection and part `origin` names, if it names a connection. */
const connectionOf = (
  origin: string
): { connection: string; resource: string | null } | undefined => {
  if (!origin.startsWith(connectionPrefix)) {
    return undefined;
  }
  const [connection, resource] = z
    .tuple([z.string(), z.string().nullable()])
    .parse(JSON.parse(origin.slice(connectionPrefix.length)));
  return { connection, resource };
};

/** The URI an event source's events say they are from. */
export const sourceUriOf = (source: string): string =>
  `urn:grasp:event-source:${source}`;

/** The URI and the inbox sender of an event from `origin`. */
const senderOf = (origin: string): { uri: string; sender: string } => {
  const connection = connectionOf(origin)?.connection;
  if (connection !== undefined) {
    return {
      uri: `urn:grasp:connection:${connection}`,
      sender: `connection:${connection}`,
    };
  }
  const source = origin.slice("source:".length);
  return { uri: sourceUriOf(source), sender: `source:${source}` };
};

/**
 * How the audit log names what `origin` is: an event source's under
 * `workflow.webhook.*`, a connection's under `workflow.event.*`.
 */
const auditedAs = (
  origin: string
): {
  prefix: string;
  target: { type: string; id: string };
  detail: Record<string, string>;
} => {
  const named = connectionOf(origin);
  if (named !== undefined) {
    const { connection, resource } = named;
    return {
      prefix: "workflow.event",
      target: { type: "connection", id: connection },
      // The part, when the grant is on one: what is full, or waited on.
      detail: resource === null ? { connection } : { connection, resource },
    };
  }
  const source = origin.slice("source:".length);
  return {
    prefix: "workflow.webhook",
    target: { type: "event_source", id: source },
    detail: { source },
  };
};

/** `key` as a JSON Pointer's reference token (RFC 6901). */
const tokenOf = (key: string): string =>
  key.replaceAll("~", "~0").replaceAll("/", "~1");

/**
 * The values `data` may be matched by, each with its JSON Pointer: every
 * text, number or boolean (`isMatchKey`) at most `maxLeafDepth` deep, the
 * first `maxLeaves` in document order.
 */
const leavesOf = (data: Json): [string, MatchKey][] => {
  const leaves: [string, MatchKey][] = [];
  const visit = (node: Json, pointer: string, depth: number): void => {
    if (leaves.length >= maxLeaves) {
      return;
    }
    if (isMatchKey(node)) {
      if (pointer !== "") {
        leaves.push([pointer, node]);
      }
      return;
    }
    if (depth >= maxLeafDepth || node === null || typeof node !== "object") {
      return;
    }
    const entries: [string, Json][] = Array.isArray(node)
      ? node.map((item: Json, index) => [String(index), item])
      : Object.entries(node).flatMap(([key, item]): [string, Json][] =>
          item === undefined ? [] : [[key, item]]
        );
    for (const [key, item] of entries) {
      visit(item, `${pointer}/${tokenOf(key)}`, depth + 1);
    }
  };
  visit(data, "", 0);
  return leaves;
};

/** The match hashes of `data`'s values (`leavesOf`), each once. */
const hashesOf = async (data: Json): Promise<string[]> => [
  ...new Set(
    await Promise.all(
      leavesOf(data).map(async ([field, key]) => await matchHashOf(field, key))
    )
  ),
];

/** Where the outside types a contract takes come from, and which they are. */
export interface OutsideTypes {
  readonly ingress: Extract<EventIngressKind, "webhook" | "connector">;
  readonly types: readonly string[];
}

/**
 * The types the contract a binding pinned (by its fingerprint) takes from
 * a webhook source or from a connection, and which of the two (a contract
 * takes them from one alone); none when it takes neither.
 */
export const outsideTypesOf = async (
  env: Env,
  binding: { contractId: string; fingerprint: string }
): Promise<OutsideTypes | undefined> => {
  const contracts = await resolveCatalogKeys(env, [binding.contractId]);
  const contract = contracts.get(binding.contractId);
  if (contract?.fingerprint !== binding.fingerprint) {
    return undefined;
  }
  for (const ingress of ["webhook", "connector"] as const) {
    const types = Object.entries(contract.contract.events ?? {}).flatMap(
      ([type, event]) => (event.ingress === ingress ? [type] : [])
    );
    if (types.length > 0) {
      return { ingress, types };
    }
  }
  return undefined;
};

/**
 * What an approval of an event binding on a connection's grant keeps of
 * what connect said as it was approved (`workflow_binding_approvals.
 * event_listen`): the personal connection's owner (null for a shared
 * one), and the read action of each of the contract's types.
 */
export const eventListenSchema = z.strictObject({
  owner: z.string().nullable(),
  actions: z.record(z.string(), z.string()),
});
export type EventListen = z.infer<typeof eventListenSchema>;

/**
 * The audit event of `action` on `target` for `key`, with `detail`: the
 * same delivery or day again is the same event, recorded once
 * (`onceIn`).
 */
const onceEventOf = async (
  action: string,
  key: string,
  target: { type: string; id: string },
  detail: Readonly<Record<string, AuditDetailValue>>
): Promise<AuditEvent> =>
  auditEventSchema.parse({
    id: uuidFromHash(
      await sha256Hex(`${action}:${target.type}:${target.id}:${key}`)
    ),
    at: new Date().toISOString(),
    source: "core",
    actor: { type: "system" },
    action,
    target,
    detail,
  });

/** `event` (`onceEventOf`) as a statement of a batch, unless recorded. */
const onceIn = (db: DrizzleD1Database, event: AuditEvent) =>
  outboxedEventWhere(db, event, not(storedEvent(event.id)));

/**
 * Audits `action` once for `key` on `target` (the same delivery or day
 * again records nothing more), with `detail`.
 */
const auditedOnce = async (
  env: Env,
  action: string,
  key: string,
  target: { type: string; id: string },
  detail: Readonly<Record<string, AuditDetailValue>>
): Promise<void> => {
  const db = drizzle(env.DB);
  const event = await onceEventOf(action, key, target, detail);
  await auditedBatch(env, db, [onceIn(db, event)]);
};

/** Why a waiting run didn't take an event of its match. */
type Refusal =
  | "run_ended"
  | "source_mismatch"
  | "grant_revoked"
  | "approval_revoked"
  | "consent_withdrawn"
  | "connection_stopped"
  | "event_denied"
  | "event_invalid"
  | "event_refused";

/** The refusals for good of `admitRunEvent`, by code. */
const refusals: Readonly<Record<string, Refusal>> = {
  "workflow.run_ended": "run_ended",
  "workflow.run_unavailable": "run_ended",
  // A run an earlier release started (resource-authority.ts
  // `frozenBindingsOf`): nothing of it takes an event again.
  "workflow.format_unsupported": "run_ended",
  "workflow.event_denied": "event_denied",
  "workflow.event_invalid": "event_invalid",
  "workflow.event_conflict": "event_invalid",
  "workflow.event_refused": "event_refused",
};

/** The refusal a code of `admitRunEvent`'s is, if it is one for good. */
const refusalOf = (error: unknown): Refusal | undefined => {
  const code = workflowResourceErrors.codeOf(error) ?? "";
  const reason = z
    .object({ details: z.object({ reason: z.string() }) })
    .safeParse(error).data?.details.reason;
  // A run whose start isn't confirmed yet may take it later.
  return reason === notStartedYet ? undefined : refusals[code];
};

/** A run's wait, as an event is handed to it. */
interface Waiting {
  readonly workflowId: string;
  readonly runId: string;
  readonly step: string;
  readonly binding: string;
  readonly matchHash: string;
}

/** An event, as a wait takes it: a delivery's or a kept one's. */
interface Taken {
  /** Its delivery's ID. */
  readonly same: string;
  readonly origin: string;
  readonly type: string;
  readonly data: Json;
  /** A personal connection's owner; null for anything else's. */
  readonly owner: string | null;
}

/** Whether `condition` (SQL) holds now. */
const holds = async (env: Env, condition: SQL): Promise<boolean> => {
  const { held } = await drizzle(env.DB).get<{ held: number }>(
    sql`SELECT ${condition} AS held`
  );
  return held === 1;
};

/**
 * That a kept event from `origin` may still be taken, as SQL: an event
 * source's while the source is live; a connection's always, each run's
 * grant read as it takes it.
 */
const originLiveSql = (origin: string | SQL): SQL =>
  sql`(substr(${origin}, 1, 7) <> 'source:' OR EXISTS (SELECT 1 FROM ${eventSources}
    WHERE ${eventSources.id} = substr(${origin}, 8) AND ${eventSources.deletedAt} IS NULL))`;

/**
 * That workflow `workflowId`'s grant `permissionId` is active, on a
 * connection, allowing `action`, as SQL: what a run takes a connection's
 * event through. Its connection and part are the wait's origin, read off
 * the grant as the wait was reached, and a grant's object never changes.
 */
const grantSql = (
  workflowId: string,
  permissionId: string,
  action: string | SQL
): SQL =>
  sql`EXISTS (SELECT 1 FROM ${permissions} AS held
    WHERE held.id = ${permissionId} AND held.status = 'active'
      AND held.subject_type = 'workflow' AND held.subject_id = ${workflowId}
      AND held.object_type = 'connection'
      AND EXISTS (SELECT 1 FROM json_each(held.actions) WHERE value = ${action}))`;

/**
 * `takingSql`'s parts, each as SQL, by which a take it denied names why
 * (`deniedFor`); a source's binding's all hold (`1`).
 */
const takingParts = (
  run: CallingRun,
  alias: string,
  origin: string,
  action: string | SQL | undefined
): { grant: SQL; approval: SQL; consent: SQL; live: SQL } | Refusal => {
  const binding = run.bindings.get(alias);
  const target =
    binding?.kind === "event" && binding.target.kind === "event"
      ? binding.target
      : undefined;
  if (target?.source !== undefined) {
    return sourceOriginOf(target.source) === origin
      ? { grant: sql`1`, approval: sql`1`, consent: sql`1`, live: sql`1` }
      : "source_mismatch";
  }
  if (
    target?.permissionId === undefined ||
    action === undefined ||
    connectionOf(origin) === undefined
  ) {
    // Its approval names another origin, or none: never this one's.
    return "source_mismatch";
  }
  const connection = connectionOf(origin)?.connection ?? "";
  const approval = (also: string): SQL =>
    sql`EXISTS (SELECT 1 FROM ${workflowBindingApprovals} AS approval
      WHERE approval.id = ${binding?.approval ?? ""} AND approval.status = 'active'
        AND ${sql.raw(also)})`;
  return {
    grant: grantSql(run.workflowId, target.permissionId, action),
    approval: approval("1"),
    consent: approval(consentedFor("approval", run.version)),
    live: notStoppedSql(connection),
  };
};

/**
 * What `run` requires, through binding `alias`, to take an event from
 * `origin` carrying `action` (a connection's), as SQL read in the
 * statement that takes it, live or kept: its grant; its approval still
 * active and, on a personal connection, its owner's consent to it
 * (`consented`), so an event an act that ended the use left for the
 * sweep (kept-events.ts `unusedKeptDeleted`) is handed to no run; and its
 * connection not stopped by a disconnect (`notStoppedSql`), so an event
 * delivered after the disconnect's deletion is handed to no run either;
 * or why it never takes it.
 */
const takingSql = (
  run: CallingRun,
  alias: string,
  origin: string,
  action: string | SQL | undefined
): SQL | Refusal => {
  const parts = takingParts(run, alias, origin, action);
  return typeof parts === "string"
    ? parts
    : sql`${parts.grant} AND ${parts.approval} AND ${parts.consent} AND ${parts.live}`;
};

/**
 * Why a take `takingSql` required was denied, read in one statement: its
 * connection stopped by a disconnect, its approval revoked or replaced,
 * its owner's consent gone, or the run's grant revoked; `stale` when
 * `also` (the secret it was checked with) no longer holds; `retry` when
 * all hold again, as a grant given back meanwhile, so the event is
 * delivered again and tried as it is then.
 */
const deniedFor = async (
  env: Env,
  parts: { grant: SQL; approval: SQL; consent: SQL; live: SQL },
  also: SQL | undefined
): Promise<Refusal | "stale" | "retry"> => {
  const now = await drizzle(env.DB).get<{
    also: number;
    grant: number;
    approval: number;
    consent: number;
    live: number;
  }>(
    sql`SELECT ${also ?? sql`1`} AS also, ${parts.grant} AS "grant",
      ${parts.approval} AS approval, ${parts.consent} AS consent,
      ${parts.live} AS live`
  );
  if (now.also !== 1) {
    return "stale";
  }
  if (now.live !== 1) {
    return "connection_stopped";
  }
  if (now.approval !== 1) {
    return "approval_revoked";
  }
  if (now.consent !== 1) {
    return "consent_withdrawn";
  }
  return now.grant === 1 ? "retry" : "grant_revoked";
};

/**
 * The refusals that hold for every event a wait could take, not only the
 * one refused: its run's binding takes nothing from where it waits any
 * more (it names another origin; its grant is revoked, which is final, or
 * its connection stopped; its approval is revoked, its workflow deleted,
 * or its person lost the workflow), so the wait is removed rather than
 * refuse every event after. `event_denied` covers a person losing their
 * role in the workflow too, which an admin may give back: the wait goes
 * all the same, and the run waits out its timeout, as it would with
 * nothing to take. `event_invalid` (the event's data doesn't fit) and
 * `event_refused` (the run can't take it now: its inbox full, the event
 * too large, the run too old) are the event's own: the wait stays for
 * the next one, and never gets this one again (`event_wait_refusals`).
 */
const waitRefusals: ReadonlySet<Refusal> = new Set([
  "source_mismatch",
  "grant_revoked",
  "approval_revoked",
  "consent_withdrawn",
  "connection_stopped",
  "event_denied",
]);

/**
 * Audits that `wait`'s run refused `event` for `refusal`, once per
 * delivery and run, and in the same batch: a run that ended has its
 * waits deleted; a wait refused for good (`waitRefusals`) is deleted;
 * otherwise the wait never gets this event again (`event_wait_refusals`,
 * read where waits are found for it and where kept ones are claimed), so
 * however many waits refuse an event, those behind them get it on its
 * first delivery. A personal connection's is audited once per wait and
 * reason, naming neither the event nor when it came, as its kept counts
 * aren't: an admin reading the audit log learns nothing of its owner's
 * mail.
 */
const refused = async (
  env: Env,
  wait: Waiting,
  event: Taken,
  refusal: Refusal
): Promise<Refusal> => {
  const { prefix, detail } = auditedAs(event.origin);
  const audit =
    event.owner === null
      ? await onceEventOf(
          `${prefix}.wait_refused`,
          event.same,
          { type: "workflow_run", id: wait.runId },
          {
            workflow: wait.workflowId,
            binding: wait.binding,
            ...detail,
            event: event.type,
            delivery: event.same,
            reason: refusal,
          }
        )
      : await onceEventOf(
          `${prefix}.wait_refused`,
          `${wait.step}:${refusal}`,
          { type: "workflow_run", id: wait.runId },
          { workflow: wait.workflowId, binding: wait.binding, reason: refusal }
        );
  const db = drizzle(env.DB);
  const record = onceIn(db, audit);
  if (refusal === "run_ended") {
    await auditedBatch(env, db, [
      record,
      db.delete(eventWaits).where(eq(eventWaits.runId, wait.runId)),
    ]);
  } else if (waitRefusals.has(refusal)) {
    await auditedBatch(env, db, [
      record,
      db
        .delete(eventWaits)
        .where(
          and(eq(eventWaits.runId, wait.runId), eq(eventWaits.step, wait.step))
        ),
    ]);
  } else {
    await auditedBatch(env, db, [
      record,
      db
        .insert(eventWaitRefusals)
        .values({
          eventId: event.same,
          runId: wait.runId,
          step: wait.step,
          refusedAt: new Date(),
        })
        .onConflictDoNothing(),
    ]);
  }
  return refusal;
};

/** That `wait` (SQL on its run and step) hasn't refused event `eventId`. */
const notRefusedSql = (eventId: string | SQL, runId: SQL, step: SQL): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${eventWaitRefusals}
    WHERE ${eventWaitRefusals.eventId} = ${eventId}
      AND ${eventWaitRefusals.runId} = ${runId}
      AND ${eventWaitRefusals.step} = ${step})`;

/**
 * Lets `runId` take event `eventId` at a later wait, as it couldn't now,
 * once `holder`'s hand-off of it came to nothing (its run's object
 * answered it doesn't hold it, or it was never sent): only while `holder`
 * holds it and it wasn't handed (`handed_at`), read in the statement that
 * lets go, so no hand-off lets go of a take another holds or handed.
 */
const letGo = async (
  env: Env,
  eventId: string,
  runId: string,
  holder: string
): Promise<void> => {
  await drizzle(env.DB)
    .delete(keptEventTakes)
    .where(
      and(
        eq(keptEventTakes.eventId, eventId),
        eq(keptEventTakes.runId, runId),
        eq(keptEventTakes.holder, holder),
        isNull(keptEventTakes.handedAt)
      )
    );
};

/**
 * The key `wait`'s run's inbox admits the event it is handed under
 * (`handed`): the wait's, its step and match, never the event's. The
 * run's object accepts one event a key, in the transaction that checks
 * it (workerflow's `sendEvent`): the same event again is a duplicate, any
 * other a conflict. So a wait is answered by one event however its
 * takes in D1 race, and those only save hand-offs that would come to
 * nothing and route kept events.
 */
const fenceOf = async (wait: Waiting): Promise<string> =>
  `wait:${await sha256Hex(canonicalJson([wait.step, wait.matchHash]))}`;

/**
 * Hands `event`, taken for `wait` already and held by `holder`, to its
 * run (`run`, as it calls now), through its binding, under the wait's key
 * (`fenceOf`), carrying the match (as the run recorded it, never keyed):
 * what came of it. Its take is marked sent first, while `holder` still
 * holds it, so from then on no other event's hand-off deletes it
 * (`takes`, `claimKept`), then handed once the run took it. `answered`
 * when the run took another event at this wait. A refusal for good is
 * audited, once per delivery and run. On an answer, `answered` or a
 * refusal, the take is let go: the run's object says it doesn't hold the
 * event under the wait's key (a refusal of its own, or one of
 * `admitRunEvent`'s, which answers the event the run took under that key
 * whenever it took one, `unlessAccepted`). On no answer (`retry`) it
 * stays sent: the run may have it, and only the same event is handed to
 * the wait again.
 */
const handed = async (
  env: Env,
  run: CallingRun,
  wait: Waiting,
  event: Taken,
  holder: string
): Promise<"taken" | "answered" | Refusal | "retry"> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  const mine = and(
    eq(keptEventTakes.eventId, event.same),
    eq(keptEventTakes.runId, wait.runId),
    eq(keptEventTakes.holder, holder),
    isNull(keptEventTakes.handedAt)
  );
  const sent = await db
    .update(keptEventTakes)
    .set({ sentAt: sql`coalesce(${keptEventTakes.sentAt}, ${now})` })
    .where(and(mine, gt(keptEventTakes.heldUntil, new Date(now))))
    .returning({ eventId: keptEventTakes.eventId });
  if (sent.length === 0) {
    // Its hold is over: the hand-off that took it over hands it.
    return "retry";
  }
  const { uri, sender } = senderOf(event.origin);
  try {
    await admitRunEvent(env, {
      workflowId: wait.workflowId,
      runId: wait.runId,
      binding: wait.binding,
      type: event.type,
      data: event.data,
      key: await fenceOf(wait),
      source: uri,
      sender,
      match: wait.matchHash,
    });
  } catch (error) {
    if (workflowResourceErrors.codeOf(error) === "workflow.event_conflict") {
      // The wait's key holds another event: its answer.
      await letGo(env, event.same, wait.runId, holder);
      return "answered";
    }
    const refusal = refusalOf(error);
    if (refusal === undefined) {
      log.error("workflow.event_wait_failed", {
        run: wait.runId,
        ...errorFields(error),
      });
      return "retry";
    }
    await letGo(env, event.same, wait.runId, holder);
    return await refused(env, wait, event, refusal);
  }
  // Handed: its take is never let go for a later wait (`letGo`). Should
  // marking it fail, it stays sent, and the same event handed again marks
  // it (the run answers it as the duplicate it is).
  try {
    await db
      .update(keptEventTakes)
      .set({ handedAt: new Date() })
      .where(
        and(
          eq(keptEventTakes.eventId, event.same),
          eq(keptEventTakes.runId, wait.runId)
        )
      );
  } catch (error) {
    log.error("workflow.event_wait_failed", {
      run: wait.runId,
      ...errorFields(error),
    });
    return "retry";
  }
  return "taken";
};

/**
 * The HMAC of each of `values` under `owner`'s own key, made and kept in
 * their Workspace object alone (`Workspace.keyedHashes`): what D1 keeps
 * of a personal connection's events and waits in place of their match
 * hashes and their data's hash, so nobody who reads D1 can confirm a
 * guess of what the owner's mail holds. Shared connections' and event
 * sources' are the company's, kept as they are. Undefined once the
 * owner's erasure began (D1's record of it, read before and after): no
 * key of theirs is made or kept after, and nothing of theirs is matched.
 */
const keyedIn = async (
  env: Env,
  owner: string,
  values: readonly string[]
): Promise<string[] | undefined> => {
  const erased = sql`EXISTS (SELECT 1 FROM ${personErasures}
    WHERE ${personErasures.userId} = ${owner})`;
  if (await holds(env, erased)) {
    return undefined;
  }
  const theirs = workspace(env, personalWorkspaceId(owner));
  const keyed = await theirs.keyedHashes(values);
  if (await holds(env, erased)) {
    // Their erasure began as the key was asked for: it may have made one
    // in their emptied object, which goes again.
    await theirs.forgetEventKey();
    return undefined;
  }
  return keyed;
};

/**
 * What keeping an event of `type` from `connection` requires, as SQL: a
 * use (kept-events.ts `connectionInUseSql`, which is also what a kept
 * one's use is).
 */
const connectionUsedSql = (
  { id, resource, action }: FromConnection,
  type: string
): SQL => connectionInUseSql({ connection: id, resource, action, type });

/**
 * Keeps `data`, the payload of personal event `id` D1 keeps for `owner`
 * (`kept`), in their own Workspace object until `expiresAt`, then reads
 * D1 again: should the event be gone there meanwhile, or `used` (what
 * keeping it requires: an approval its owner consented to, its connection
 * not stopped) no longer hold, or their erasure have begun, the payload
 * is deleted again. Whatever ends it marks that in D1 before it deletes
 * payloads (a disconnect's stop, an approval's or grant's revocation, the
 * erasure's record, the event's own deletion), so whichever came last,
 * the payload isn't left there; and it goes at its time all the same
 * (`Workspace.expireEventPayloads`).
 */
const keptPayloadIn = async (
  env: Env,
  owner: string,
  id: string,
  data: string,
  expiresAt: Date,
  used: SQL
): Promise<void> => {
  const theirs = workspace(env, personalWorkspaceId(owner));
  await theirs.keepEventPayload(id, data, expiresAt.getTime());
  const stands = await holds(
    env,
    sql`EXISTS (SELECT 1 FROM ${keptEvents} WHERE ${keptEvents.id} = ${id})
      AND ${used}
      AND NOT EXISTS (SELECT 1 FROM ${personErasures}
        WHERE ${personErasures.userId} = ${owner})`
  );
  if (!stands) {
    await theirs.deleteEventPayloads([id]);
  }
};

/**
 * Keeps `event` (`hashes`, its values' match hashes) for waits reached
 * later: only while `also` holds (the secret it was checked with still
 * its source's), some active approval names its origin (a connection's:
 * one whose contract takes its type), and the origin holds fewer than
 * `keptPerSource` (expired ones not yet deleted included), all in the
 * statement that keeps it. It keeps the run whose own mail it is, which
 * never takes it (`claimKept`), and a personal connection's owner, whose
 * erasure deletes it (person-erasure.ts). The same delivery again
 * is kept once, and its keys are added only while what is kept under its
 * ID is this very event: `conflict` when it is another type or data,
 * otherwise whether it is kept now.
 *
 * A personal connection's is kept here without its data, its keys and
 * `dataHash` keyed by its owner's key (`keyedIn`), only while its owner's
 * erasure hasn't begun, and its payload then in the owner's own Workspace
 * object (`keptPayloadIn`): this first, so the object never holds what D1
 * doesn't, and a failure between leaves an event whose payload is gone
 * (`payloadOf`). The same delivery again keeps its payload if the first
 * didn't.
 */
const kept = async (
  env: Env,
  event: Outside,
  hashes: readonly string[],
  dataHash: string | null,
  also: SQL | undefined
): Promise<"kept" | "unkept" | "conflict"> => {
  const data = canonicalJson(event.data);
  const owner = event.connection?.owner ?? null;
  // What D1 keeps as its data: none of a personal connection's.
  const stored = owner === null ? data : null;
  const db = drizzle(env.DB);
  const now = Date.now();
  const used =
    event.connection === undefined
      ? sql`EXISTS (SELECT 1 FROM ${workflowBindingApprovals}
          WHERE ${workflowBindingApprovals.status} = 'active'
            AND ${workflowBindingApprovals.kind} = 'event'
            AND json_extract(${workflowBindingApprovals.target}, '$.source') = ${event.origin.slice("source:".length)})`
      : connectionUsedSql(event.connection, event.type);
  const room = sql`(SELECT COUNT(*) FROM ${keptEvents}
    WHERE ${keptEvents.origin} = ${event.origin}) < ${keptPerSource}`;
  const same = sql`EXISTS (SELECT 1 FROM ${keptEvents}
    WHERE ${keptEvents.id} = ${event.same}
      AND ${keptEvents.eventType} = ${event.type}
      AND ${keptEvents.data} IS ${stored}
      AND ${keptEvents.dataHash} IS ${dataHash})`;
  const present =
    owner === null
      ? sql`1`
      : sql`NOT EXISTS (SELECT 1 FROM ${personErasures}
          WHERE ${personErasures.userId} = ${owner})`;
  await db.batch([
    db
      .insert(keptEvents)
      .select(
        sql`SELECT ${event.same}, ${event.origin}, ${event.type},
          ${stored}, ${now}, ${now + keptWindowMs}, ${event.connection?.action ?? null},
          ${event.stampedBy ?? null}, ${owner}, ${dataHash}
          WHERE ${also ?? sql`1`} AND ${used} AND ${room} AND ${present}`
      )
      .onConflictDoNothing(),
    db
      .insert(keptEventKeys)
      .select(
        sql`SELECT ${event.same}, value FROM json_each(${JSON.stringify(hashes)})
          WHERE ${same}`
      )
      .onConflictDoNothing(),
  ]);
  const row = await db
    .select({
      type: keptEvents.eventType,
      data: keptEvents.data,
      ownerId: keptEvents.ownerId,
      dataHash: keptEvents.dataHash,
      expiresAt: keptEvents.expiresAt,
    })
    .from(keptEvents)
    .where(eq(keptEvents.id, event.same))
    .get();
  if (row === undefined) {
    return "unkept";
  }
  if (
    row.type !== event.type ||
    row.data !== stored ||
    row.ownerId !== owner ||
    row.dataHash !== dataHash
  ) {
    return "conflict";
  }
  if (owner !== null) {
    await keptPayloadIn(env, owner, event.same, data, row.expiresAt, used);
  }
  return "kept";
};

/** A kept event a wait took, as `claimKept` answers it. */
type Claimed = typeof keptEvents.$inferSelect;

/**
 * The data of kept event `event`, as a wait that took it hands it: a
 * shared connection's or an event source's from D1, a personal
 * connection's from its owner's own Workspace object alone
 * (`keptPayloadIn`), undefined when it is gone there (past its time,
 * erased, or never kept for a failure after D1 kept it).
 */
const payloadOf = async (
  env: Env,
  event: Claimed
): Promise<string | undefined> =>
  event.ownerId === null
    ? (event.data ?? undefined)
    : await workspace(env, personalWorkspaceId(event.ownerId)).keptEventPayload(
        event.id
      );

/**
 * Audits, once a day for `origin`, that it keeps as many events as it
 * may, if it does: an event that came then wasn't kept.
 */
const auditedIfFull = async (env: Env, origin: string): Promise<void> => {
  const { count } = await drizzle(env.DB).get<{ count: number }>(
    sql`SELECT COUNT(*) AS count FROM ${keptEvents}
      WHERE ${keptEvents.origin} = ${origin}`
  );
  if (count < keptPerSource) {
    return;
  }
  const { prefix, target, detail } = auditedAs(origin);
  await auditedOnce(
    env,
    `${prefix}.kept_full`,
    `${new Date().toISOString().slice(0, 10)}:${origin}`,
    target,
    { ...detail, kept: count }
  );
};

/**
 * How long a take is held for the hand-off that made it or took it over
 * (`kept_event_takes.holder`, `held_until`): until it is handed, only its
 * holder hands its event or lets it go, and another meeting it held tries
 * again later (`held`), so no hand-off lets go of a take another is still
 * handing. Far past what a hand-off's few calls take; a holder cut off
 * holds the wait that long, then the next to come takes the take over,
 * reading again what taking it requires, or deletes it if it was never
 * sent. A hand-off that outlives it sends nothing (`handed`), and one
 * whose run is slower still is answered by its run's object, which takes
 * one event a wait.
 */
const takeHoldMs = 5 * 60_000;

/** What a take came to: see `takes`. */
type Took = "taken" | "handed" | "held" | "elsewhere" | "denied";

/**
 * What the take that is there is, for `holder`, whose batch held it until
 * `heldUntil` if it took it or took it over: `held` while another holds
 * it, `denied` when it is `holder`'s or nobody's but the batch didn't
 * hold it, what taking it requires gone.
 */
const tookOf = (
  take: {
    handedAt: Date | null;
    holder: string | null;
    heldUntil: Date | null;
  },
  holder: string,
  heldUntil: number
): Exclude<Took, "elsewhere"> => {
  if (take.handedAt !== null) {
    return "handed";
  }
  if (take.holder === holder) {
    return take.heldUntil?.getTime() === heldUntil ? "taken" : "denied";
  }
  return (take.heldUntil?.getTime() ?? 0) > heldUntil - takeHoldMs
    ? "held"
    : "denied";
};

/**
 * Takes event `eventId` (kept or not) for `wait`, held by `holder`, only
 * while `requires` holds, read in each statement that makes or keeps the
 * take, and only if its run took it at no other wait and the wait took
 * no other event: `taken` when `holder` holds this wait's take of it now,
 * `handed` when it was handed to the run already, `held` when another
 * hand-off holds it, `elsewhere` when its run or the wait took another,
 * `denied` when `requires` didn't hold. In the same batch, a take of it
 * at the wait whose hold is over and that was never handed is taken over
 * while `requires` holds; one never sent (`openSql`) is deleted when
 * `requires` doesn't hold, and so is one of another event at the wait:
 * its run can't have it. A take held, sent or handed is never deleted
 * for another event: its run may have it. Read back in the same batch.
 */
const takes = async (
  env: Env,
  eventId: string,
  wait: { runId: string; step: string },
  requires: SQL,
  holder: string
): Promise<Took> => {
  const db = drizzle(env.DB);
  const now = Date.now();
  const heldUntil = now + takeHoldMs;
  const atWait = and(
    eq(keptEventTakes.runId, wait.runId),
    eq(keptEventTakes.step, wait.step)
  );
  const results = await db.batch([
    db
      .delete(keptEventTakes)
      .where(
        and(
          atWait,
          openSql(now),
          or(ne(keptEventTakes.eventId, eventId), sql`NOT (${requires})`)
        )
      ),
    db
      .insert(keptEventTakes)
      .select(
        sql`SELECT ${eventId}, ${wait.runId}, ${wait.step}, ${now}, NULL,
          ${holder}, ${heldUntil}, NULL
          WHERE ${requires}`
      )
      .onConflictDoNothing(),
    db
      .update(keptEventTakes)
      .set({ holder, heldUntil: new Date(heldUntil) })
      .where(
        and(
          atWait,
          eq(keptEventTakes.eventId, eventId),
          isNull(keptEventTakes.handedAt),
          holdOverSql(now),
          requires
        )
      ),
    db
      .select({
        eventId: keptEventTakes.eventId,
        step: keptEventTakes.step,
        handedAt: keptEventTakes.handedAt,
        holder: keptEventTakes.holder,
        heldUntil: keptEventTakes.heldUntil,
      })
      .from(keptEventTakes)
      .where(
        and(
          eq(keptEventTakes.runId, wait.runId),
          or(
            eq(keptEventTakes.eventId, eventId),
            eq(keptEventTakes.step, wait.step)
          )
        )
      ),
  ]);
  // The batch's last statement: the takes read back.
  const { 3: found } = results;
  const own = found.find(
    (take) => take.eventId === eventId && take.step === wait.step
  );
  if (own !== undefined) {
    return tookOf(own, holder, heldUntil);
  }
  return found.length > 0 ? "elsewhere" : "denied";
};

/**
 * Ends `holder`'s hold of `runId`'s take of event `eventId`, its hand-off
 * to be tried again: the take stays, unhanded, and the next hand-off of
 * it to come takes it over; one never sent, another event's may delete
 * (`takes`, `claimKept`).
 */
const heldNoMore = async (
  env: Env,
  eventId: string,
  runId: string,
  holder: string
): Promise<void> => {
  await drizzle(env.DB)
    .update(keptEventTakes)
    .set({ heldUntil: null })
    .where(
      and(
        eq(keptEventTakes.eventId, eventId),
        eq(keptEventTakes.runId, runId),
        eq(keptEventTakes.holder, holder),
        isNull(keptEventTakes.handedAt)
      )
    );
};

/**
 * Marks `wait` as tried now, its hand-off come to `retry` (its run
 * unreadable, or not admitting the event): a delivery tries the waits
 * never tried first, then the least recently tried (`waitingFor`), so the
 * same few failing never hold back those behind them. It grants nothing:
 * a take is made only where the run's binding allows it (`takes`).
 */
const triedNow = async (
  env: Env,
  wait: { runId: string; step: string }
): Promise<void> => {
  await drizzle(env.DB)
    .update(eventWaits)
    .set({ triedAt: new Date() })
    .where(
      and(eq(eventWaits.runId, wait.runId), eq(eventWaits.step, wait.step))
    );
};

/**
 * Takes live `event` for `wait` and hands it to its run: only while
 * `also` holds (when given) and what the run's binding requires of it
 * does (`takingSql`), both read in the statement that takes it (`takes`).
 * Its take, kept or not, stays once handed, so the wait takes one event,
 * and while it is to be tried again (`retry`), held no more; one
 * otherwise not handed is let go. What came of it: `skipped` when its
 * run or the wait took another already, `retry` too while another
 * hand-off of it holds the wait.
 */
const handedLive = async (
  env: Env,
  wait: Waiting,
  event: Outside,
  also: SQL | undefined
): Promise<"taken" | Refusal | "retry" | "stale" | "skipped"> => {
  const taken: Taken = {
    same: event.same,
    origin: event.origin,
    type: event.type,
    data: event.data,
    owner: event.connection?.owner ?? null,
  };
  let run: CallingRun | undefined;
  try {
    run = await callingRunOf(env, wait.workflowId, wait.runId);
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal === undefined) {
      log.error("workflow.event_wait_failed", {
        run: wait.runId,
        ...errorFields(error),
      });
      await triedNow(env, wait);
      return "retry";
    }
    return await refused(env, wait, taken, refusal);
  }
  if (run === undefined) {
    return await refused(env, wait, taken, "run_ended");
  }
  // A personal connection's: the run acts for its owner, or its wait was
  // refused before it was registered (`originOfBinding`), and neither
  // changes.
  const parts = takingParts(
    run,
    wait.binding,
    event.origin,
    event.connection?.action
  );
  if (typeof parts === "string") {
    return await refused(env, wait, taken, parts);
  }
  const requires = sql`${parts.grant} AND ${parts.approval} AND ${parts.consent} AND ${parts.live}`;
  // This hand-off's own: only it hands the take it holds or lets it go.
  const holder = crypto.randomUUID();
  const took = await takes(
    env,
    event.same,
    wait,
    also === undefined ? requires : sql`${also} AND ${requires}`,
    holder
  );
  if (took === "elsewhere") {
    return "skipped";
  }
  if (took === "handed") {
    // A delivery of it before handed it to this wait.
    return "taken";
  }
  if (took === "held") {
    // Another hand-off of it holds the wait: it hands it, or lets it go
    // and this one is tried again.
    await triedNow(env, wait);
    return "retry";
  }
  if (took === "denied") {
    // Its secret changed under it, or what the run's binding requires
    // went: named for what went.
    const why = await deniedFor(env, parts, also);
    if (why === "retry") {
      await triedNow(env, wait);
    }
    return why === "stale" || why === "retry"
      ? why
      : await refused(env, wait, taken, why);
  }
  const outcome = await handed(env, run, wait, taken, holder);
  // One to try again stays, unhanded and held no more, so the same
  // delivery again takes it over (`takes`) after the waits it never
  // tried (`routeEvent`); once sent, no other event's takes it.
  if (outcome === "retry") {
    await heldNoMore(env, event.same, wait.runId, holder);
    await triedNow(env, wait);
  }
  // The run took another event at this wait: none of this one's.
  return outcome === "answered" ? "skipped" : outcome;
};

/** What routing an event to waiting runs came to. */
type Routed = "taken" | "kept" | "unkept" | "retry" | "stale" | "conflict";

// What routing connections' events to waiting runs costs core's D1, out
// of the queries one invocation may make (`queriesPerInvocationMax`,
// 1,000): the minute's delivery (connector-events.ts
// `pumpConnectorEvents`) has a tenth, 100, as each task of the clock's
// does (brain-run-sources.ts `pagesPerTick`), for routing alone, and
// charges each event the queries its routing actually made; starting
// triggers is not counted, as before waits came. What bounds one
// event's routing, each part at its most (measured through the real path
// with a counting D1: connector-event-waits.test.ts, "what a delivery
// costs", which checks each equals its worst case):
//
// - a routed event besides its hand-offs: `routedQueries` (7): the use
//   check, its keys (a personal one's owner's erasure read twice), its
//   keeping and its read back, a full origin's count, and the waits
//   found; and the audit of a full origin, whose drain soon runs in the
//   same invocation (audit-outbox.ts `drainSoon`): `drainQueries` (3);
// - each hand-off to a waiting run: `handOffQueries` (9): the run read,
//   its take and its read back, its admission and its mark, or a
//   refusal's audit and its wait's removal; and its audit's drain;
// - a run's own mail, its stamp read and claimed: `stampQueries` (3);
// - so one delivery hands an event to at most
//   floor((100 - 3 - (7 + 3)) / (9 + 3)) = 7 waits (`waitsPerDelivery`),
//   and an event delivered again, for the waits past that, to half as
//   many, 4 (`waitsPerDeliveryAgain`), so it never takes a whole minute's
//   share again however often it comes back;
// - the minute routes no event once it spent its share: at most 99 + one
//   routing's most, under two shares. What is left is put off to the
//   next minute in connect's second queue, which never holds a trigger
//   start back (connect's events.ts `takeConnectorEvents`).

/** The minute's share of an invocation's D1 queries, for routing. */
export const deliveryQueries = queriesPerInvocationMax / 10;

/** The most D1 queries an audited write's drain soon makes in its invocation (audit-outbox.ts `drainSoon`): take, note, settle. */
export const drainQueries = 3;

/** The most D1 queries a routed event makes besides its hand-offs and drains (measured). */
export const routedQueries = 7;

/** The most D1 queries one hand-off makes besides its drain (measured). */
export const handOffQueries = 9;

/** The most D1 queries a run's own mail's stamp makes (measured). */
export const stampQueries = 3;

/** The most events whose triggers the minute starts: as many as connect hands at once. */
export const eventsPerMinute = 100;

/** The most waits one connector delivery hands an event to: see above. */
export const waitsPerDelivery = Math.floor(
  (deliveryQueries - stampQueries - routedQueries - drainQueries) /
    (handOffQueries + drainQueries)
);

/** The most waits one delivery hands an event delivered before to: see above. */
export const waitsPerDeliveryAgain = Math.ceil(waitsPerDelivery / 2);

/**
 * The match hashes of `event`'s data (`hashesOf`) as D1 keeps them, with
 * the hash of its data, and each one's plain hash, which the run recorded
 * and is handed: a personal connection's keyed by its owner's key
 * (`keyedIn`), anything else's as they are; none once its owner's erasure
 * began.
 */
const keysOf = async (
  env: Env,
  event: Outside
): Promise<
  | {
      hashes: string[];
      dataHash: string | null;
      plainOf: Map<string, string>;
    }
  | undefined
> => {
  const plain = await hashesOf(event.data);
  const owner = event.connection?.owner ?? null;
  if (owner === null || plain.length === 0) {
    return {
      hashes: plain,
      dataHash: null,
      plainOf: new Map(plain.map((hash) => [hash, hash])),
    };
  }
  const keyed = await keyedIn(env, owner, [
    ...plain,
    await sha256Hex(canonicalJson(event.data)),
  ]);
  if (keyed === undefined) {
    return undefined;
  }
  const hashes = keyed.slice(0, plain.length);
  return {
    hashes,
    dataHash: keyed.at(-1) ?? null,
    plainOf: new Map(hashes.map((hash, at) => [hash, plain[at] ?? hash])),
  };
};

/**
 * Hands live `event` to each of `waits` in turn (`handedLive`), each with
 * the plain match its run recorded (`plainOf`), passing over the run
 * whose own mail it is: what came of each, or `stale` once its secret
 * changed under it. One whose hand-off failed is logged and comes to
 * `retry`; the rest still get it.
 */
const handedToEach = async (
  env: Env,
  waits: readonly (typeof eventWaits.$inferSelect)[],
  event: Outside,
  {
    also,
    plainOf,
  }: {
    also: SQL | undefined;
    plainOf: ReadonlyMap<string, string>;
  }
): Promise<string[] | "stale"> => {
  const outcomes: string[] = [];
  for (const wait of waits) {
    if (wait.runId === event.stampedBy) {
      // The run's own mail: never its answer.
      continue;
    }
    let outcome: Awaited<ReturnType<typeof handedLive>>;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one run after another
      outcome = await handedLive(
        env,
        { ...wait, matchHash: plainOf.get(wait.matchHash) ?? wait.matchHash },
        event,
        also
      );
    } catch (error) {
      // This run's hand-off failed: the others still get it.
      log.error("workflow.event_wait_failed", {
        run: wait.runId,
        ...errorFields(error),
      });
      outcome = "retry";
    }
    if (outcome === "stale") {
      return "stale";
    }
    outcomes.push(outcome);
  }
  return outcomes;
};

/** Logs, and audits once a day, that `event` couldn't be kept (its origin full). */
const unkeptNoted = async (env: Env, event: Outside): Promise<void> => {
  log.warn("workflow.event_unkept", {
    origin: event.origin,
    delivery: event.same,
  });
  if ((event.connection?.owner ?? null) === null) {
    // A personal connection's counts tell nobody else of its mail.
    await auditedIfFull(env, event.origin);
  } else {
    // Its owner alone is to learn that their connection's events go
    // unkept: GRA-2474 tells them. Until then the log says only which
    // origin, as the line above does.
    log.warn("workflow.event_unkept_personal", { origin: event.origin });
  }
};

/**
 * The waits `event` (by its match hashes `hashes`) is to be handed to, in
 * the order it is handed to them, and how many of them this delivery
 * hands it to: see `routeEvent`.
 */
const waitingFor = async (
  env: Env,
  event: Outside,
  hashes: readonly string[],
  bounded: boolean
): Promise<{
  waits: (typeof eventWaits.$inferSelect)[];
  bound: number;
}> => {
  const waits = await drizzle(env.DB)
    .select({
      wait: eventWaits,
      // Routed before: some run took it, tried to, or refused it.
      again: sql<number>`(EXISTS (SELECT 1 FROM ${keptEventTakes}
          WHERE ${keptEventTakes.eventId} = ${event.same})
        OR EXISTS (SELECT 1 FROM ${eventWaitRefusals}
          WHERE ${eventWaitRefusals.eventId} = ${event.same}))`,
    })
    .from(eventWaits)
    .where(
      and(
        eq(eventWaits.origin, event.origin),
        eq(eventWaits.eventType, event.type),
        inList(eventWaits.matchHash, hashes),
        gt(eventWaits.expiresAt, new Date()),
        // The run's own mail: never its answer (`handedToEach`).
        event.stampedBy === undefined
          ? undefined
          : ne(eventWaits.runId, event.stampedBy),
        // A run handed it before, by a delivery of it before, or that took
        // it at another wait.
        sql`NOT EXISTS (SELECT 1 FROM ${keptEventTakes}
          WHERE ${keptEventTakes.eventId} = ${event.same}
            AND ${keptEventTakes.runId} = ${eventWaits.runId}
            AND (${keptEventTakes.handedAt} IS NOT NULL
              OR ${keptEventTakes.step} <> ${eventWaits.step}))`,
        // A wait that holds another event, handed or held by its
        // hand-off (`takes`), so it takes this one never. One whose take
        // nobody holds any more is tried: its take goes (`takes`).
        sql`NOT EXISTS (SELECT 1 FROM ${keptEventTakes}
          WHERE ${keptEventTakes.runId} = ${eventWaits.runId}
            AND ${keptEventTakes.step} = ${eventWaits.step}
            AND ${keptEventTakes.eventId} <> ${event.same}
            AND NOT ${openSql(Date.now())})`,
        // A wait that refused it, for a reason of its own (`refused`).
        notRefusedSql(
          event.same,
          sql`${eventWaits.runId}`,
          sql`${eventWaits.step}`
        )
      )
    )
    // The never tried first (`tried_at` null), then the least recently
    // tried (`triedNow`).
    .orderBy(
      asc(eventWaits.triedAt),
      asc(eventWaits.runId),
      asc(eventWaits.step)
    )
    .limit(bounded ? waitsPerDelivery + 1 : -1);
  if (!bounded) {
    return { waits: waits.map(({ wait }) => wait), bound: waits.length };
  }
  const again = (waits[0]?.again ?? 0) !== 0;
  return {
    waits: waits.map(({ wait }) => wait),
    bound: again ? waitsPerDeliveryAgain : waitsPerDelivery,
  };
};

/**
 * Hands `event` to every run waiting on a match its data has, from its
 * origin and of its type, each by its own match, once a run, each only
 * while `also` holds (the secret it was checked with still its source's)
 * and its own binding still lets it take the event. It is kept first
 * (`kept`), for waits reached later, so a wait registering meanwhile
 * finds it either way. A connector delivery (`bounded`) hands it to at
 * most `waitsPerDelivery` waits, `waitsPerDeliveryAgain` once a run took
 * it, tried to or refused it, those handed it or refusing it passed over,
 * the untried first and then the least recently tried, so the waits whose
 * hand-off keeps failing never hold back those behind them; the rest take
 * it as it is delivered again (`retry`), whether or not it was kept. A source's delivery, a request of its own,
 * hands it to every wait. One whose hand-off failed doesn't stop the
 * rest. What came of it: `stale` when `also` no longer holds and
 * `conflict` when its ID was kept with another event, both handing
 * nothing more; `retry` when a run's wait may take it later (core
 * failing, or runs past the bound), so it is delivered again.
 */
const routeEvent = async (
  env: Env,
  event: Outside,
  also: SQL | undefined,
  bounded: boolean
): Promise<Routed> => {
  if (also !== undefined && !(await holds(env, also))) {
    return "stale";
  }
  if (
    event.connection !== undefined &&
    !(await holds(env, connectionUsedSql(event.connection, event.type)))
  ) {
    // No wait may take it: most of a connection's events, which triggers
    // hear, cost one read here, and a personal connection's owner's key
    // is never asked for.
    return "unkept";
  }
  const keys = await keysOf(env, event);
  if (keys === undefined || keys.hashes.length === 0) {
    // Its owner's erasure began, or nothing in it a match could name.
    return "unkept";
  }
  const { hashes, dataHash, plainOf } = keys;
  const keeping = await kept(env, event, hashes, dataHash, also);
  if (keeping === "conflict") {
    log.warn("workflow.event_conflict", {
      origin: event.origin,
      delivery: event.same,
    });
    return "conflict";
  }
  const keeps = keeping === "kept";
  if (!keeps) {
    await unkeptNoted(env, event);
  }
  const { waits, bound } = await waitingFor(env, event, hashes, bounded);
  const outcomes = await handedToEach(env, waits.slice(0, bound), event, {
    also,
    plainOf,
  });
  if (outcomes === "stale") {
    // Its secret changed under it: it is handed to no run more.
    return "stale";
  }
  if (waits.length > bound) {
    // The rest take it as it is delivered again, those handed it passed
    // over, whether or not it was kept.
    outcomes.push("retry");
  }
  if (outcomes.includes("retry")) {
    return "retry";
  }
  if (outcomes.includes("taken")) {
    return "taken";
  }
  return keeps ? "kept" : "unkept";
};

/**
 * Hands an event a source took (source-events.ts) to every run waiting on
 * a match its data has, from that source and of its type, each only while
 * `also` holds (the secret it was checked with still its source's): see
 * `routeEvent`. Its delivery is a request of its own, with its own
 * queries: it hands the event to every wait, as before connections'
 * events came.
 */
export const routeSourceEvent = async (
  env: Env,
  event: SourceEvent,
  also: SQL
): Promise<Routed> =>
  await routeEvent(
    env,
    {
      origin: sourceOriginOf(event.source),
      same: event.same,
      type: event.type,
      data: event.data,
    },
    also,
    false
  );

/** Part `at` of an event `connectorEventsInUse` asks of, as SQL on its row of `json_each`. */
const askedPart = (at: string): SQL => sql`json_extract(asked.value, ${at})`;

/**
 * Whether each of `events` has a use (`connectionUsedSql`), in one query
 * for all of them: what the minute's delivery routes
 * (connector-events.ts `pumpConnectorEvents`). A filter only: routing
 * reads its use again in its own statements, which decide.
 */
export const connectorEventsInUse = async (
  env: Env,
  events: readonly ConnectorEvent[]
): Promise<boolean[]> => {
  if (events.length === 0) {
    return [];
  }
  const asked = JSON.stringify(
    events.map((event) => [
      event.connection,
      event.resource ?? null,
      event.action,
      event.type,
    ])
  );
  const rows = await drizzle(env.DB).all<{ place: number }>(
    sql`SELECT asked.key AS place FROM json_each(${asked}) AS asked
      WHERE ${connectionInUseSql({
        connection: askedPart("$[0]"),
        resource: askedPart("$[1]"),
        action: askedPart("$[2]"),
        type: askedPart("$[3]"),
      })}`
  );
  const used = new Set(rows.map(({ place }) => place));
  return events.map((_, place) => used.has(place));
};

/**
 * The ID a connection's event is kept and taken under: the hash of its
 * connection, part, type and own ID. A declared event's ID names an
 * occurrence of one record within its event (connectors' docs: its
 * record's ID and version), so two of a connector's events, or two parts
 * of one connection, may answer the same ID for different occurrences:
 * each is its own here, never a conflict.
 */
export const connectorEventIdOf = async (
  event: Pick<ConnectorEvent, "connection" | "resource" | "type" | "id">
): Promise<string> =>
  await sha256Hex(
    JSON.stringify([
      event.connection,
      event.resource ?? null,
      event.type,
      event.id,
    ])
  );

/**
 * Hands an event a connection reported (connector-events.ts), its payload
 * as the data, to every run waiting on a match it has, through a grant on
 * its connection and part allowing its read action, a personal
 * connection's to its owner's runs alone, never to `stampedBy` (the run
 * whose own mail it is), under its ID (`connectorEventIdOf`): see
 * `routeEvent`.
 */
export const routeConnectorEvent = async (
  env: Env,
  event: ConnectorEvent,
  stampedBy: string | undefined
): Promise<Routed> =>
  await routeEvent(
    env,
    {
      origin: connectionOriginOf(event.connection, event.resource ?? null),
      same: await connectorEventIdOf(event),
      type: event.type,
      data: event.payload,
      connection: {
        id: event.connection,
        resource: event.resource ?? null,
        action: event.action,
        owner: event.owner,
      },
      ...(stampedBy === undefined ? {} : { stampedBy }),
    },
    undefined,
    true
  );

/** `waitListeners`' rows, each once, in no order, as SQL text. */
const waitListenerRows = `SELECT DISTINCT listened.key AS type, held.object_id AS connection,
    held.resource AS resource,
    json_extract(approval.event_listen, '$.owner') AS owner,
    listened.value AS action
  FROM workflow_binding_approvals AS approval
  JOIN permissions AS held
    ON held.id = json_extract(approval.target, '$.permissionId')
  JOIN json_each(approval.event_listen, '$.actions') AS listened
  WHERE approval.status = 'active' AND approval.kind = 'event'
    AND approval.event_listen IS NOT NULL
    AND held.status = 'active' AND held.subject_type = 'workflow'
    AND held.subject_id = approval.workflow_resource_id
    AND held.object_type = 'connection'
    AND EXISTS (SELECT 1 FROM json_each(held.actions) WHERE value = listened.value)
    AND EXISTS (SELECT 1 FROM workflow_resources AS live
      WHERE live.id = approval.workflow_resource_id AND live.deleted_at IS NULL)
    AND ${consented("approval")}`;

/**
 * Where connect listens for the waits of workflows' event bindings: each
 * active approval naming its workflow's own active grant on a connection,
 * the workflow live, for each type the approval kept the read action of
 * that the grant allows, on the grant's part, for the personal
 * connection's owner or none: a personal connection's only once its
 * owner consented to the approval (`consented`). Each listener once,
 * in a stable order, at most `limit`.
 */
export const waitListeners = async (
  env: Env,
  limit: number
): Promise<EventListener[]> => {
  const { results } = await env.DB.prepare(
    `${waitListenerRows}
      ORDER BY connection, type, resource, owner, action
      LIMIT ?`
  )
    .bind(limit)
    .all();
  return results.flatMap((row) => {
    const listener = eventListenerSchema.safeParse(row);
    if (!listener.success) {
      // An approval or grant core wrote but connect couldn't listen by: a
      // bug to fix, not a listener to send.
      log.warn("workflow.wait_listener_invalid", {
        connection: String(row.connection),
        type: String(row.type),
      });
      return [];
    }
    return [listener.data];
  });
};

/** How many listeners `waitListeners` has, each once. */
export const waitListenerCount = async (env: Env): Promise<number> =>
  (await env.DB.prepare(
    `SELECT COUNT(*) AS count FROM (${waitListenerRows})`
  ).first<number>("count")) ?? 0;

/** A wait for an outside event by a match, as its run reaches it. */
export interface MatchWait {
  readonly run: CallingRun;
  /** Its engine step's name. */
  readonly step: string;
  readonly binding: string;
  readonly types: readonly string[];
  readonly matchHash: string;
}

/** The most kept events one wait tries to hand its run. */
const claimTries = 8;

/**
 * The most kept events one wait claims, those whose payload is gone
 * (`payloadOf`), which it passes over, with them: so however many such
 * events come first, it still tries `claimTries` that can be handed.
 */
const claimsMax = claimTries + 64;

/**
 * The holder of the takes wait `step` of run `runId` claims
 * (`claimKept`): the wait's own, the same for each try of its step, so a
 * try again after one cut off goes on with what that one held.
 */
const claimHolderOf = (runId: string, step: string): string =>
  JSON.stringify(["claim", runId, step]);

/**
 * The kept event `wait` takes (from `origin`, of one of `types`, matching
 * its hash, one its run took at no other wait and didn't send itself,
 * that this wait didn't refuse (`event_wait_refusals`) nor pass over now
 * (`passed`), unexpired, its origin live, what the run's binding requires
 * of it holding, its connection not stopped included: `takingSql`),
 * recorded in one conditional insert (`kept_event_takes`), held by the
 * wait's claim (`holder`): the one it holds already if it does (a try of
 * its step again), so it takes at most one; none when there is none;
 * `handed` when the wait was handed an event already, `held` when another
 * hand-off holds its take (a delivery handing it live), which hands it or
 * lets it go. In the same batch, a take at the wait that nobody holds any
 * more and was never sent goes, and so does one never sent the claim
 * holds that it may no longer take (expired, its origin stopped, what the
 * binding requires gone), read again in that statement: it is never
 * handed. One sent whose hold is over is taken over while the wait may
 * take it, and handed again; otherwise it stays, and the wait takes
 * nothing kept (its run may have that one). Other runs take it all the
 * same. Read back in the same batch.
 */
const claimKept = async (
  env: Env,
  wait: MatchWait,
  origin: string,
  /** Its match hash as D1 keeps it (`keyedIn` for a personal connection). */
  keyHash: string,
  types: readonly string[],
  /** Those this wait found no payload for as it entered (`enterMatchWait`). */
  passed: readonly string[],
  holder: string
): Promise<Claimed | "handed" | "held" | undefined> => {
  const db = drizzle(env.DB);
  const { runId } = wait.run;
  const now = Date.now();
  const heldUntil = now + takeHoldMs;
  const requires = takingSql(wait.run, wait.binding, origin, sql`event.action`);
  if (typeof requires === "string") {
    return undefined;
  }
  // What this wait may take of kept `event` (SQL naming it so) now.
  const mayTake = sql`event.expires_at > ${now}
    AND event.stamped_run IS NOT ${runId}
    AND ${originLiveSql(origin)}
    AND ${notRefusedSql(sql`event.id`, sql`${runId}`, sql`${wait.step}`)}
    AND ${requires}`;
  const takeable = sql`EXISTS (SELECT 1 FROM ${keptEvents} AS event
    WHERE event.id = ${keptEventTakes.eventId} AND ${mayTake})`;
  const atWait = and(
    eq(keptEventTakes.runId, runId),
    eq(keptEventTakes.step, wait.step)
  );
  const results = await db.batch([
    db
      .delete(keptEventTakes)
      .where(
        and(
          atWait,
          isNull(keptEventTakes.handedAt),
          isNull(keptEventTakes.sentAt),
          or(
            and(
              holdOverSql(now),
              sql`${keptEventTakes.holder} IS NOT ${holder}`
            ),
            and(
              or(eq(keptEventTakes.holder, holder), holdOverSql(now)),
              not(takeable)
            )
          )
        )
      ),
    db
      .insert(keptEventTakes)
      .select(
        sql`SELECT event.id, ${runId}, ${wait.step}, ${now}, NULL, ${holder},
          ${heldUntil}, NULL
        FROM ${keptEvents} AS event
        JOIN ${keptEventKeys} AS keyed ON keyed.event_id = event.id
        WHERE event.origin = ${origin}
          AND ${inList(sql`event.event_type`, types)}
          AND keyed.match_hash = ${keyHash}
          AND ${mayTake}
          AND NOT ${inList(sql`event.id`, passed)}
          AND NOT EXISTS (SELECT 1 FROM ${keptEventTakes} AS taken
            WHERE taken.event_id = event.id AND taken.run_id = ${runId})
        ORDER BY event.received_at, event.id
        LIMIT 1`
      )
      .onConflictDoNothing(),
    // Its own take held again, or one sent by a hand-off whose hold is
    // over taken over: the same event, handed again, only while it may.
    db
      .update(keptEventTakes)
      .set({ holder, heldUntil: new Date(heldUntil) })
      .where(
        and(
          atWait,
          isNull(keptEventTakes.handedAt),
          or(eq(keptEventTakes.holder, holder), holdOverSql(now)),
          takeable
        )
      ),
    db
      .select({
        event: keptEvents,
        handedAt: keptEventTakes.handedAt,
        holder: keptEventTakes.holder,
        heldUntil: keptEventTakes.heldUntil,
      })
      .from(keptEventTakes)
      .leftJoin(keptEvents, eq(keptEvents.id, keptEventTakes.eventId))
      .where(atWait)
      .limit(1),
  ]);
  // The batch's last statement: the wait's take read back.
  const {
    3: [take],
  } = results;
  if (take === undefined) {
    return undefined;
  }
  const took = tookOf(take, holder, heldUntil);
  if (took === "taken") {
    return take.event ?? undefined;
  }
  // Sent by a hand-off and no longer to be taken: the run may have it.
  return took === "denied" ? undefined : took;
};

/**
 * Where binding `frozen` of `run` takes outside events from, and of
 * which ingress: its approval's source, or the connection and part of its
 * grant, refused (`workflow.event_denied`) when its grant is no longer
 * the workflow's own active one on a connection, or is on a personal
 * connection of someone other than the person the run acts for.
 */
const originOfBinding = async (
  env: Env,
  run: CallingRun,
  frozen: FrozenCatalogBinding | undefined
): Promise<{
  origin: string;
  ingress: OutsideTypes["ingress"];
  /** A personal connection's owner, the person the run acts for. */
  owner: string | null;
  /** What connect listens by for each type, a connection's: its approval's. */
  listeners?: (type: string) => EventListener | undefined;
}> => {
  const target =
    frozen?.kind === "event" && frozen.target.kind === "event"
      ? frozen.target
      : undefined;
  if (target?.source !== undefined) {
    return {
      origin: sourceOriginOf(target.source),
      ingress: "webhook",
      owner: null,
    };
  }
  if (frozen === undefined || target?.permissionId === undefined) {
    throw workflowResourceErrors.create("workflow.event_denied");
  }
  const db = drizzle(env.DB);
  const [grant, approval] = await Promise.all([
    db
      .select({
        objectId: permissions.objectId,
        resource: permissions.resource,
      })
      .from(permissions)
      .where(
        and(
          eq(permissions.id, target.permissionId),
          eq(permissions.subjectType, "workflow"),
          eq(permissions.subjectId, run.workflowId),
          eq(permissions.objectType, "connection"),
          eq(permissions.status, "active")
        )
      )
      .get(),
    db
      .select({
        eventListen: workflowBindingApprovals.eventListen,
        consentedBy: workflowBindingApprovals.ownerConsentedBy,
        reviewedVersion: workflowBindingApprovals.reviewedVersion,
      })
      .from(workflowBindingApprovals)
      .where(eq(workflowBindingApprovals.id, frozen.approval))
      .get(),
  ]);
  const listen = eventListenSchema.safeParse(
    JSON.parse(approval?.eventListen ?? "null")
  );
  if (
    grant === undefined ||
    !listen.success ||
    (listen.data.owner !== null && listen.data.owner !== run.principal)
  ) {
    throw workflowResourceErrors.create("workflow.event_denied");
  }
  if (
    listen.data.owner !== null &&
    (approval?.consentedBy !== listen.data.owner ||
      approval.reviewedVersion !== run.version)
  ) {
    // Its owner didn't consent to this approval, or to this version of the
    // workflow, only to the one they reviewed (`consentedFor`): nothing of
    // the connection is handed to it, so the wait would never wake.
    throw workflowResourceErrors.create("workflow.event_unconsented");
  }
  const { owner, actions } = listen.data;
  return {
    origin: connectionOriginOf(grant.objectId, grant.resource),
    ingress: "connector",
    owner,
    listeners: (type) =>
      Object.hasOwn(actions, type)
        ? eventListenerSchema.safeParse({
            type,
            connection: grant.objectId,
            resource: grant.resource,
            owner,
            action: actions[type],
          }).data
        : undefined,
  };
};

/**
 * Hands `wait`, entered, the kept events of its match it may take
 * (`claimKept`), one after another, until one is taken, the wait has its
 * event or another hand-off holds it, its run went or refused the wait,
 * or `claimTries` were tried: one whose payload is gone passed over, one
 * its run refuses let go, for its next wait.
 */
const handKept = async (
  env: Env,
  wait: MatchWait,
  {
    origin,
    keyHash,
    types,
  }: { origin: string; keyHash: string; types: readonly string[] }
): Promise<void> => {
  const waiting: Waiting = {
    workflowId: wait.run.workflowId,
    runId: wait.run.runId,
    step: wait.step,
    binding: wait.binding,
    matchHash: wait.matchHash,
  };
  let tried = 0;
  const passed: string[] = [];
  const holder = claimHolderOf(wait.run.runId, wait.step);
  for (let claims = 0; tried < claimTries && claims < claimsMax; claims += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one kept event after another
    const claimed = await claimKept(
      env,
      wait,
      origin,
      keyHash,
      types,
      passed,
      holder
    );
    if (claimed === "held") {
      // A hand-off holds the wait's take: it hands it or lets it go. Its
      // step tried again claims again, so a kept event is never left
      // unclaimed should that hand-off let it go.
      throw new Error(`Run ${wait.run.runId}'s wait is being handed an event`);
    }
    if (claimed === undefined || claimed === "handed") {
      // Nothing to claim; or the wait has its event.
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    const data = await payloadOf(env, claimed);
    if (data === undefined) {
      // No payload: past its day, or not written yet (its delivery kept it
      // in D1 and writes the owner's object next, or failed to and is
      // delivered again). Let go and passed over here, not one of its
      // tries, and nothing recorded: the delivery that writes its payload
      // finds this wait registered and hands it live.
      log.warn("workflow.kept_payload_gone", {
        run: wait.run.runId,
        delivery: claimed.id,
      });
      // oxlint-disable-next-line no-await-in-loop -- as above
      await letGo(env, claimed.id, wait.run.runId, holder);
      passed.push(claimed.id);
      continue;
    }
    tried += 1;
    // oxlint-disable-next-line no-await-in-loop -- as above
    const outcome = await handed(
      env,
      wait.run,
      waiting,
      {
        same: claimed.id,
        origin: claimed.origin,
        type: claimed.eventType,
        data: z.json().parse(JSON.parse(data)),
        owner: claimed.ownerId,
      },
      holder
    );
    if (outcome === "retry") {
      throw new Error(`Run ${wait.run.runId} couldn't take its kept event now`);
    }
    // Taken, or the wait took another event: it has its answer. One its
    // run can't take was let go (`handed`), for its next wait.
    if (
      outcome === "taken" ||
      outcome === "answered" ||
      outcome === "run_ended" ||
      waitRefusals.has(outcome)
    ) {
      // Or its run went, or the wait was removed (`refused`): nothing kept
      // is handed to it now.
      return;
    }
    // The event's own refusal, recorded (`refused`): this wait goes on to
    // the next kept event of its match.
  }
};

/**
 * Reaches `wait` (until `until`, its deadline): registers it for the
 * events of its match (`event_waits`), then takes the oldest kept event
 * of its match its run hasn't taken, if any (`claimKept`), and hands it to
 * its run. A kept event its run refuses for good is let go for its next
 * wait. Refused (`workflow.event_denied`) when the run's binding takes no
 * outside events of the wait's types from where its approval names
 * (`originOfBinding`). The host runs it as a step it journals, so a
 * replay reaches nothing again.
 */
export const enterMatchWait = async (
  env: Env,
  wait: MatchWait,
  until: number,
  /**
   * Whether connect is told to listen by each of `listeners`
   * (connector-events.ts `listened`), asked for a connection's wait by
   * the run host: none in a test that enters a wait itself.
   */
  heard?: (listeners: readonly EventListener[]) => Promise<boolean>
): Promise<void> => {
  const frozen = wait.run.bindings.get(wait.binding);
  const { origin, ingress, owner, listeners } = await originOfBinding(
    env,
    wait.run,
    frozen
  );
  const outside =
    frozen === undefined ? undefined : await outsideTypesOf(env, frozen);
  const taken = new Set(outside?.ingress === ingress ? outside.types : []);
  const types = wait.types.filter((type) => taken.has(type));
  if (types.length === 0) {
    throw workflowResourceErrors.create("workflow.event_denied");
  }
  const wanted = types.flatMap((type) => {
    const listener = listeners?.(type);
    return listener === undefined ? [] : [listener];
  });
  if (heard !== undefined && wanted.length > 0 && !(await heard(wanted))) {
    // Past the most listeners connect is told of (`eventListenersMax`):
    // nothing would wake it, so it says so rather than time out. A read
    // before the wait's write, not part of it, on purpose: what connect
    // is told of is the triggers' and approvals' rows, which this wait's
    // row doesn't change, so no statement of its write could guard it,
    // and any of them may push it past the cut a minute later all the
    // same. The host journals a wait's entering, so this is asked once a
    // wait: one cut later waits out its deadline, and telling its run's
    // owner as it is cut is GRA-2474's.
    throw workflowResourceErrors.create("workflow.event_unheard");
  }
  // A personal connection's, as D1 keeps it: keyed by the owner's key.
  const keyed =
    owner === null
      ? [wait.matchHash]
      : await keyedIn(env, owner, [wait.matchHash]);
  const [keyHash] = keyed ?? [];
  if (keyHash === undefined) {
    // The person the run acts for is being erased.
    throw workflowResourceErrors.create("workflow.event_denied");
  }
  const db = drizzle(env.DB);
  const expiresAt = new Date(until);
  const [first, ...rest] = statementsWithin(types, (part) =>
    db
      .insert(eventWaits)
      .values(
        part.map((eventType) => ({
          runId: wait.run.runId,
          step: wait.step,
          eventType,
          workflowId: wait.run.workflowId,
          binding: wait.binding,
          origin,
          matchHash: keyHash,
          expiresAt,
        }))
      )
      .onConflictDoUpdate({
        target: [eventWaits.runId, eventWaits.step, eventWaits.eventType],
        set: { origin, matchHash: keyHash, expiresAt },
      })
  );
  // `types` is never empty (above): one batch, so the wait is entered for
  // all its types or none.
  if (first !== undefined) {
    await db.batch([first, ...rest]);
  }
  await handKept(env, wait, { origin, keyHash, types });
};

/** Ends wait `step` of run `runId`: it takes no event of its match more. */
export const leaveMatchWait = async (
  env: Env,
  runId: string,
  step: string
): Promise<void> => {
  await drizzle(env.DB)
    .delete(eventWaits)
    .where(and(eq(eventWaits.runId, runId), eq(eventWaits.step, step)));
};

/**
 * The statements that delete the kept events `ids` for which `still`
 * holds (SQL on `kept_events`, read in each statement), with their keys,
 * refusals and the takes that go with them (`takesGoingSql`: one held,
 * handed or whose wait is still there stays, swept a day on), for a
 * batch: at most `keptPerStatement`, within what
 * one D1 batch does (each event has at most `maxLeaves` keys). The last
 * statement answers the events it deleted.
 */
const keptDeleted = (
  db: DrizzleD1Database,
  ids: readonly string[],
  still: SQL = sql`1`
) => {
  const theirs = sql`(SELECT ${keptEvents.id} FROM ${keptEvents}
    WHERE ${inList(keptEvents.id, ids)} AND ${still})`;
  return [
    db.delete(keptEventTakes).where(takesGoingSql(theirs, Date.now())),
    db.delete(keptEventKeys).where(sql`${keptEventKeys.eventId} IN ${theirs}`),
    db
      .delete(eventWaitRefusals)
      .where(sql`${eventWaitRefusals.eventId} IN ${theirs}`),
    db
      .delete(keptEvents)
      .where(and(inList(keptEvents.id, ids), still))
      .returning({ id: keptEvents.id, ownerId: keptEvents.ownerId }),
  ] as const;
};

/**
 * The most batches of `keptPerStatement` kept events one call deletes
 * (`deleteKeptOfConnections`, `deleteKeptOfOwner`): a few dozen of D1's
 * queries, well within what one invocation may make with the rest of its
 * clock run; the next minute's call goes on from where it stopped.
 */
const deletionBatchesPerCall = 10;

/**
 * Stops the connections `ids` for good (`stopped_connections`) and
 * deletes every kept event of theirs, of any part of each, a personal
 * connection's payload first (`payloadsDeleted`), `keptPerStatement` at a
 * time: for each disconnect that stopped one, before connect's record of
 * it leaves its outbox (audit-drains.ts), so a disconnected connection's
 * events are kept nowhere, however it was disconnected. The mark is
 * written first, then it deletes until none is left, so an event kept
 * before the mark (read before the disconnect, delivered late) is
 * deleted too, and none is kept or taken after it (`notStoppedSql`); a
 * payload such a delivery writes after its event is deleted here is
 * deleted again by the delivery itself (`keptPayloadIn`). At most
 * `deletionBatchesPerCall` batches a call: whether none is left. Fails
 * when an owner's object couldn't be asked. Either way the drain asks
 * again, and it goes on from where it stopped.
 */
export const deleteKeptOfConnections = async (
  env: Env,
  ids: readonly string[]
): Promise<boolean> => {
  if (ids.length === 0) {
    return true;
  }
  const db = drizzle(env.DB);
  const prefixes = JSON.stringify(
    ids.map((id) => `${connectionPrefix}[${JSON.stringify(id)},`)
  );
  const theirs = sql`EXISTS (SELECT 1 FROM json_each(${prefixes}) AS prefix
    WHERE substr(${keptEvents.origin}, 1, length(prefix.value)) = prefix.value)`;
  const stopped = db
    .insert(stoppedConnections)
    .select(
      sql`SELECT value, ${Date.now()} FROM json_each(${JSON.stringify(ids)}) WHERE true`
    )
    .onConflictDoNothing();
  // Stopped first: from here on nothing of theirs is kept, and a payload
  // a delivery read before writes after is deleted again by it
  // (`keptPayloadIn`), so none outlives what follows.
  await stopped;
  for (let batch = 0; batch < deletionBatchesPerCall; batch += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one batch after another
    const due = await db
      .select({ id: keptEvents.id, ownerId: keptEvents.ownerId })
      .from(keptEvents)
      .where(theirs)
      .limit(keptPerStatement);
    if (due.length === 0) {
      return true;
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    const undeleted = await payloadsDeleted(env, due);
    if (undeleted.size > 0) {
      throw new Error(
        `${undeleted.size} kept events' payloads couldn't be deleted now`
      );
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    await db.batch(
      keptDeleted(
        db,
        due.map(({ id }) => id)
      )
    );
  }
  return false;
};

/**
 * Deletes every kept event of the personal connections `userId` owns,
 * `keptPerStatement` at a time, at most `deletionBatchesPerCall` batches a
 * call, for their erasure's `connect` area (person-erasure.ts), which is
 * complete only once none is left (`noneKeptOf`), so the next run of the
 * erasure goes on from where this stopped: none is kept after their
 * erasure began (`kept`). Their payloads go with their Workspace object,
 * emptied in its own area.
 */
export const deleteKeptOfOwner = async (
  env: Env,
  userId: string
): Promise<void> => {
  const db = drizzle(env.DB);
  for (let batch = 0; batch < deletionBatchesPerCall; batch += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one batch after another
    const due = await db
      .select({ id: keptEvents.id })
      .from(keptEvents)
      .where(eq(keptEvents.ownerId, userId))
      .limit(keptPerStatement);
    if (due.length === 0) {
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    await db.batch(
      keptDeleted(
        db,
        due.map(({ id }) => id)
      )
    );
  }
};

/** That no event of `userId`'s personal connections is kept, as SQL. */
export const noneKeptOf = (userId: string): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${keptEvents} WHERE ${keptEvents.ownerId} = ${userId})`;

/** The most waits, or takes of events never kept, one statement of the sweep deletes. */
const waitsPerBatch = 500;

/** How long one clock run sweeps for, at most. */
const sweepBudgetMs = 5000;

/**
 * Deletes one batch of kept events past their day, of a deleted source,
 * or of a personal connection with no use left that the act ending it
 * didn't delete (`unusedSql`), `keptPerStatement` at most, with their keys,
 * takes and refusals, each read again in the statement that deletes it,
 * audited in the same batch by origin, those no run took counted (a
 * personal connection's never: its counts would tell others of its
 * owner's mail). A personal connection's payloads go after, from its
 * owner's object, for exactly the events the batch deleted, as its
 * delete answers them (`payloadsDeleted`): one whose use came back as the
 * sweep read it (its owner approved again) keeps its payload as it keeps
 * its row. One
 * the object couldn't be asked for goes at its day all the same, and is
 * never handed: D1 has no event of it. How many were due.
 */
const sweptBatch = async (env: Env, now: Date): Promise<number> => {
  const db = drizzle(env.DB);
  const dueSql = or(
    lte(keptEvents.expiresAt, now),
    not(originLiveSql(sql`${keptEvents.origin}`)),
    unusedSql
  );
  const due = await db
    .select({
      id: keptEvents.id,
      origin: keptEvents.origin,
      ownerId: keptEvents.ownerId,
    })
    .from(keptEvents)
    .where(dueSql)
    .orderBy(asc(keptEvents.expiresAt))
    .limit(keptPerStatement);
  if (due.length === 0) {
    return 0;
  }
  const ids = due.map(({ id }) => id);
  // The origins of shared connections' and sources' events, by what the
  // audit log names them by (a connection's parts together); a personal
  // connection's never.
  const audited = new Map<string, string[]>();
  for (const { origin, ownerId } of due) {
    if (ownerId === null) {
      const { target } = auditedAs(origin);
      const key = `${target.type}:${target.id}`;
      const origins = audited.get(key) ?? [];
      audited.set(
        key,
        origins.includes(origin) ? origins : [...origins, origin]
      );
    }
  }
  const events = await Promise.all(
    [...audited.values()].map(async (origins) => {
      const { prefix, target } = auditedAs(origins[0] ?? "");
      const event = await onceEventOf(
        `${prefix}.kept_expired`,
        `${now.toISOString()}:${ids[0] ?? ""}`,
        target,
        { events: 0 }
      );
      return { id: event.id, event: JSON.stringify(event), origins };
    })
  );
  // Each origin's event counts, as the batch runs and before it deletes
  // them, the events still due that no run took: what the read above saw
  // may have changed since. None, and it isn't recorded.
  const audits = db.insert(auditOutbox).select(
    sql`SELECT id, json_set(event, '$.detail.events', events), ${now.getTime()}
      FROM (SELECT audit.value ->> 'id' AS id, audit.value ->> 'event' AS event,
          (SELECT count(*) FROM ${keptEvents}
            WHERE ${inList(keptEvents.id, ids)}
              AND ${keptEvents.origin} IN (SELECT value
                FROM json_each(audit.value -> 'origins'))
              AND ${keptEvents.ownerId} IS NULL
              AND ${dueSql}
              AND NOT EXISTS (SELECT 1 FROM ${keptEventTakes}
                WHERE ${keptEventTakes.eventId} = ${keptEvents.id})) AS events
        FROM json_each(${JSON.stringify(events)}) AS audit)
      WHERE events > 0 AND id NOT IN (SELECT ${auditOutbox.id} FROM ${auditOutbox})`
  );
  const results = await auditedBatch(env, db, [
    audits,
    ...keptDeleted(db, ids, dueSql ?? sql`0`),
  ]);
  // `keptDeleted`'s last statement: the events it deleted.
  await payloadsDeleted(env, results[4]);
  return due.length;
};

/**
 * On the clock: deletes the kept events past their day, of a deleted
 * source, or of a personal connection with no use left (`unusedSql`),
 * with their data, keys, takes and refusals, the waits past their
 * deadline, and the takes and refusals of events never kept past a day,
 * in bounded
 * batches until none is left or `budgetMs` is spent, so the sweep keeps
 * up with what comes in. Kept events no run took are audited by origin
 * with how many (`workflow.webhook.kept_expired`,
 * `workflow.event.kept_expired`).
 */
export const sweepEventWaits = async (
  env: Env,
  now = new Date(),
  budgetMs = sweepBudgetMs
): Promise<void> => {
  const db = drizzle(env.DB);
  const until = Date.now() + budgetMs;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one batch after another
    const waits = await db.run(
      sql`DELETE FROM ${eventWaits} WHERE rowid IN (SELECT rowid FROM ${eventWaits}
        WHERE ${eventWaits.expiresAt} <= ${now.getTime()} LIMIT ${waitsPerBatch})`
    );
    // oxlint-disable-next-line no-await-in-loop -- as above
    const orphans = await db.run(
      sql`DELETE FROM ${keptEventTakes} WHERE rowid IN (SELECT rowid FROM ${keptEventTakes}
        WHERE ${keptEventTakes.takenAt} <= ${now.getTime() - keptWindowMs}
          AND NOT EXISTS (SELECT 1 FROM ${keptEvents}
            WHERE ${keptEvents.id} = ${keptEventTakes.eventId})
        LIMIT ${waitsPerBatch})`
    );
    // oxlint-disable-next-line no-await-in-loop -- as above
    const refusalsGone = await db.run(
      sql`DELETE FROM ${eventWaitRefusals} WHERE rowid IN (SELECT rowid FROM ${eventWaitRefusals}
        WHERE ${eventWaitRefusals.refusedAt} <= ${now.getTime() - keptWindowMs}
          AND NOT EXISTS (SELECT 1 FROM ${keptEvents}
            WHERE ${keptEvents.id} = ${eventWaitRefusals.eventId})
        LIMIT ${waitsPerBatch})`
    );
    if (
      (waits.meta.changes < waitsPerBatch &&
        orphans.meta.changes < waitsPerBatch &&
        refusalsGone.meta.changes < waitsPerBatch) ||
      Date.now() >= until
    ) {
      break;
    }
  }
  while (Date.now() < until) {
    // oxlint-disable-next-line no-await-in-loop -- one batch after another
    const due = await sweptBatch(env, now);
    if (due < keptPerStatement) {
      return;
    }
  }
};
