/**
 * Every client's admin snapshot, as Grasp's admin reads it: its pages, its
 * chat and its MCP all read the same organizations from here. Each client's
 * core answers what it holds at `adminSnapshotPath` (core's
 * src/admin-snapshot.ts), asked as the grid asks for the onboarding summary
 * (onboarding.ts): through the router (src/clients/admin-call.ts),
 * signed with the key both derive from the client's admin call secret,
 * here for the admin's purpose alone, and naming the staff member Access
 * let in, whom core's audit log records as the reader.
 *
 * Every client the admin knows is read, the live set from D1 each time,
 * so one added since shows up at once; a few at a time, as the grid reads
 * (`@grasp-os/shared/deployer/live-reads`), each within the grid's deadline from when its own
 * read starts, so one slow or failing core never holds up or fails the
 * others. A Worker request has only a few connections out at once and
 * queues the rest: read all at once, clients waiting in that queue would
 * spend their deadline there and show as timed out. A client whose core
 * doesn't answer stays in the list as not reachable now, and why; one not
 * deployed yet stays too, as not deployed. Offboarded clients are left
 * out: they have no core any more.
 *
 * The admin holds no client data (@grasp-os/shared/onboarding-summary):
 * nothing of a snapshot, nor when one was read, is kept.
 *
 * Beside the cores, what Stripe and Attio hold is read for what each page
 * shows of it, never once for each client on a list: a Worker request may
 * only make so many requests out, and a list of every client grows. A
 * list of every organization (`clientAdmins`) reads Stripe once for what
 * is overdue at every client (`listBillings`, src/billing/billing.ts), and
 * nothing of Attio, which no list shows. An organization's own page
 * (`clientAdmin`) reads its customer in Grasp's Stripe and its company in
 * Grasp's Attio, with its people and deals, when they are linked and
 * Secrets Store has the keys (src/billing/billing.ts, src/crm/crm.ts):
 * beside its core, within the same deadline, so neither holds it up.
 */
import "@tanstack/react-start/server-only";
import type { Staff } from "@grasp-os/shared/access-token";
import {
  adminSnapshotPath,
  adminSnapshotPurpose,
  adminSnapshotSchema,
} from "@grasp-os/shared/admin-snapshot";
import type {
  AdminSnapshot,
  AdminSnapshotRequest,
} from "@grasp-os/shared/admin-snapshot";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import type { CoreAddress } from "@grasp-os/shared/deployer/core-address";
import { failureCode } from "@grasp-os/shared/deployer/failure-code";
import { defaultLiveReadLimits } from "@grasp-os/shared/deployer/live-reads";
import type { GridRow } from "@grasp-os/shared/deployer/organizations";
import { toHex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";
import { staffAccessOffCode } from "@grasp-os/shared/org-settings";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import { z } from "zod";

import {
  billingOf,
  listBillings,
  stripeKey,
  stripeLinks,
} from "../billing/billing.ts";
import type { Billing, ListBilling } from "../billing/billing.ts";
import { attioKey, attioLinks, crmOf } from "../crm/crm.ts";
import type { Crm } from "../crm/crm.ts";
import { adminDatabase } from "../db/act.ts";
import type { AdminCaller } from "./admin-call.ts";
import { answeredByCore } from "./core-address.ts";
import { healthTimeoutMs } from "./org-live.ts";

const encoder = new TextEncoder();

/**
 * Why a client's snapshot wasn't read, as a code: what's kept of a failed
 * read, never a response body.
 * - `not_deployed`: still provisioning, so it has no core to ask;
 * - `no_route`: the router has no route to its core;
 * - `unconfigured`: the admin can't sign or route for it (Secrets Store
 *   lacks the keys, or it has no client domain);
 * - `not_served`: its core answered 404: it serves no snapshot;
 * - `refused`: its core refused the request (401, 403);
 * - `core_error`: its core answered another error;
 * - `invalid_answer`: its answer isn't a snapshot;
 * - `timeout`: no answer within the deadline;
 * - `no_answer`: the request failed otherwise.
 */
export type AdminReadError =
  | "not_deployed"
  /** The company turned Grasp staff access off: core keeps its snapshot from staff. */
  | "staff_access_off"
  | "no_route"
  | "unconfigured"
  | "not_served"
  | "refused"
  | "core_error"
  | "invalid_answer"
  | "timeout"
  | "no_answer";

/** A client whose core didn't answer, and why. */
export interface UnreadAdmin {
  client: GridRow;
  state: "unreachable";
  error: AdminReadError;
}

/** One client whose core answered, as a list of every organization reads it. */
export interface ListedAnswer {
  /** The client, as the grid shows it. */
  client: GridRow;
  state: "answered";
  snapshot: AdminSnapshot;
  /** When its core answered. */
  at: string;
  /** What Stripe says is overdue, or why that isn't read. */
  billing: ListBilling;
}

/** One client as a list of every organization reads it, or why it isn't here. */
export type ListedAdmin = ListedAnswer | UnreadAdmin;

/** One client's admin snapshot as its own page reads it, or why it isn't here. */
export type ClientAdmin =
  | (Omit<ListedAnswer, "billing"> & {
      /** What it pays and whether it is paid, as Stripe says, or why that isn't read. */
      billing: Billing;
      /** Its company, people and deals, as Attio says, or why that isn't read. */
      crm: Crm;
    })
  | UnreadAdmin;

/** What asking a client's core for its snapshot takes. */
export interface AdminSnapshotRequestOptions {
  core: CoreAddress;
  /** The client's admin call secret, the signing key's source. */
  callSecret: string;
  /** The staff member asking, as Access verified them. */
  staff: Pick<Staff, "email">;
  signal: AbortSignal;
}

/** The code for an answer that isn't OK: core's, or the router's own (`answeredByCore`). */
const statusError = async (response: Response): Promise<AdminReadError> => {
  const { status } = response;
  if (status === 404) {
    return answeredByCore(response) ? "not_served" : "no_route";
  }
  if (status === 403 && answeredByCore(response)) {
    // Its company keeps Grasp's staff out (core's staff-access.ts).
    const body: unknown = await response.json().catch(() => null);
    const code = z.object({ code: z.string() }).safeParse(body).data?.code;
    return code === staffAccessOffCode ? "staff_access_off" : "refused";
  }
  if (status === 401 || status === 403) {
    return "refused";
  }
  return "core_error";
};

/**
 * A client core's admin snapshot, signed for, or why it wasn't read.
 * Throws when the request fails without an answer (aborted, or no
 * connection).
 */
export const adminSnapshotOf = async ({
  core,
  callSecret,
  staff,
  signal,
}: AdminSnapshotRequestOptions): Promise<
  { snapshot: AdminSnapshot } | { error: AdminReadError }
> => {
  const request: AdminSnapshotRequest = {
    sentAt: new Date().toISOString(),
    staff: { email: staff.email },
  };
  const body = JSON.stringify(request);
  const key = await hkdfHmacKey(callSecret, adminSnapshotPurpose, ["sign"]);
  const signature = toHex(
    new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)))
  );
  const response = await core.fetch(`${core.origin}${adminSnapshotPath}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [platformUpdateSignatureHeader]: signature,
    },
    body,
    // Never followed: a redirect would send the signed body and the router
    // secret wherever it points, and take what answers there for the
    // core's answer. A 3xx isn't ok, so it reads as `core_error`.
    redirect: "manual",
    signal,
  });
  if (!response.ok) {
    const error = await statusError(response);
    if (!response.bodyUsed) {
      await response.body?.cancel();
    }
    return { error };
  }
  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    return { error: "invalid_answer" };
  }
  const parsed = adminSnapshotSchema.safeParse(answer);
  return parsed.success
    ? { snapshot: parsed.data }
    : { error: "invalid_answer" };
};

/** What reading one client takes, read once for every client. */
interface ReadSources {
  /** The clients' cores, as the admin calls them; null when none can be. */
  coreOf: AdminCaller | null;
  staff: Staff;
  timeoutMs: number;
}

/** What one client's read came to, before it's told with its history. */
export type ReadOutcome =
  | { snapshot: AdminSnapshot; at: Date }
  | { error: AdminReadError };

/**
 * Client `row`'s snapshot, asked of its core within `timeoutMs` from when
 * this is called, never throwing.
 */
export const readSnapshot = async (
  { coreOf, staff, timeoutMs }: ReadSources,
  row: GridRow
): Promise<ReadOutcome> => {
  if (row.status !== "active") {
    return { error: "not_deployed" };
  }
  const limit = deadline(timeoutMs);
  try {
    return await Promise.race([
      (async (): Promise<ReadOutcome> => {
        const call = coreOf === null ? null : await coreOf(row.id);
        if (call === null) {
          return { error: "unconfigured" };
        }
        const read = await adminSnapshotOf({
          core: call.address,
          callSecret: call.callSecret,
          staff,
          signal: limit.signal,
        });
        return "snapshot" in read
          ? { snapshot: read.snapshot, at: new Date() }
          : { error: read.error };
      })(),
      whenAborted(limit.signal),
    ]);
  } catch (error) {
    const timedOut = limit.stopped() === "timeout";
    log.warn("admin.snapshot_unread", {
      clientId: row.id,
      error: timedOut ? "timeout" : failureCode(error),
    });
    return { error: timedOut ? "timeout" : "no_answer" };
  } finally {
    limit.clear();
  }
};

/** How reading every client's snapshot may go. */
export interface AdminReadOptions {
  /** How many clients are read at once: the grid's. */
  concurrency: number;
  /**
   * How long one client may take all told, from when its read starts: the
   * grid's per-client deadline.
   */
  timeoutMs: number;
}

export const defaultAdminReadOptions: AdminReadOptions = {
  concurrency: defaultLiveReadLimits.concurrency,
  timeoutMs: healthTimeoutMs,
};

/**
 * How long one organization's page waits for its core: shorter than the
 * grid's deadline, for staff wait on it. A core that takes longer shows
 * as not answering in time, with what it last answered in the page if
 * the page has it (src/admin/org-reads.ts).
 */
export const pageTimeoutMs = 3000;

/** What a read of `row`'s core came to, as a list or a page tells it. */
const unread = (
  client: GridRow,
  outcome: ReadOutcome | undefined
): UnreadAdmin => ({
  client,
  state: "unreachable",
  error:
    outcome !== undefined && "error" in outcome ? outcome.error : "no_answer",
});

/**
 * Each of `rows` (the grid, as the deployer answers it) but those
 * offboarded, with its admin snapshot as its core answers `staff` now, or
 * as not reachable now, and what Stripe says is overdue there, read once
 * for them all. Never throws for a client; every one is in the answer.
 */
export const clientAdmins = async (
  env: Env,
  staff: Staff,
  rows: readonly GridRow[],
  coreOf: AdminCaller | null,
  options: AdminReadOptions = defaultAdminReadOptions
): Promise<ListedAdmin[]> => {
  if (staff.email === "") {
    throw new Error("Reading clients' admin snapshots takes a staff member");
  }
  const known = rows.filter(({ status }) => status !== "offboarded");
  const sources: ReadSources = {
    coreOf,
    staff,
    timeoutMs: options.timeoutMs,
  };
  // Each client's deadline starts inside its turn, not here: time spent
  // waiting for a turn isn't counted against it. Stripe is read beside
  // them all, once.
  const [read, listed] = await Promise.all([
    mapConcurrently(
      known,
      options.concurrency,
      async (row) => await readSnapshot(sources, row)
    ),
    listBillings(env, adminDatabase(env.ADMIN_DB), options.timeoutMs),
  ]);
  return known.map((client, index): ListedAdmin => {
    const outcome = read[index];
    return outcome !== undefined && "snapshot" in outcome
      ? {
          client,
          state: "answered",
          snapshot: outcome.snapshot,
          at: outcome.at.toISOString(),
          billing: listed(client.id),
        }
      : unread(client, outcome);
  });
};

/**
 * Client `row` (the grid's, as the deployer answers it) as its own page
 * reads it: its admin snapshot as its core answers `staff` now, with its
 * customer in Stripe and its company in Attio, each read for it alone
 * within the page's deadline (`pageTimeoutMs`); or as not reachable now.
 * Never throws for the client.
 */
export const clientAdmin = async (
  env: Env,
  staff: Staff,
  row: GridRow,
  coreOf: AdminCaller | null
): Promise<ClientAdmin> => {
  if (staff.email === "") {
    throw new Error("Reading a client's admin snapshot takes a staff member");
  }
  if (row.status !== "active") {
    // Only a deployed client's page is shown, so only its core is asked.
    return unread(row, { error: "not_deployed" });
  }
  const db = adminDatabase(env.ADMIN_DB);
  const [key, links, attio, companyLinks] = await Promise.all([
    stripeKey(env),
    stripeLinks(db),
    attioKey(env),
    attioLinks(db),
  ]);
  const [outcome, billing, crm] = await Promise.all([
    readSnapshot({ coreOf, staff, timeoutMs: pageTimeoutMs }, row),
    billingOf({
      key,
      customerId: links.get(row.id) ?? null,
      clientId: row.id,
      timeoutMs: pageTimeoutMs,
    }),
    crmOf({
      key: attio,
      recordId: companyLinks.get(row.id) ?? null,
      clientId: row.id,
      timeoutMs: pageTimeoutMs,
    }),
  ]);
  return "snapshot" in outcome
    ? {
        client: row,
        state: "answered",
        snapshot: outcome.snapshot,
        at: outcome.at.toISOString(),
        billing,
        crm,
      }
    : unread(row, outcome);
};
