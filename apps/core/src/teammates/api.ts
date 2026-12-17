import {
  teammateRecipientOf,
  teammateSuffix,
} from "@grasp-os/shared/inbound-mail";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { teammateActionSchema } from "@grasp-os/shared/teammate-actions";
import type {
  TeammatePage,
  TeammateAction,
} from "@grasp-os/shared/teammate-actions";
import { and, eq, exists, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { drainSoon, outboxedIfChanged } from "../audit-outbox.ts";
import { signInConfig } from "../auth/config.ts";
import { identify } from "../auth/identity.ts";
import { memberMayAct } from "../auth/membership-sql.ts";
import {
  users,
  teammateDomain,
  teammateMailboxes,
  teammatePrincipals,
} from "../db/core/schema.ts";
import { isUniqueViolation } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import { agentOffice } from "../durable-objects.ts";
import { mailInbox } from "../mail.ts";
import { boundedText, jsonOf } from "../request-body.ts";
import { isLocalDevRequest } from "../router-secret.ts";

const denied = () => new Response(null, { status: 403 });
const conflict = () => new Response(null, { status: 409 });
const directory = async (env: Env, userId: string) => {
  const db = drizzle(env.DB);
  const current = await db
    .select()
    .from(teammatePrincipals)
    .where(
      and(
        eq(teammatePrincipals.role, "sdr"),
        ne(teammatePrincipals.status, "revoked")
      )
    )
    .get();
  const sponsor = userId === current?.sponsor;
  const mailbox = current
    ? await db
        .select({
          address: teammateMailboxes.address,
          display: teammateMailboxes.display,
        })
        .from(teammateMailboxes)
        .where(
          and(
            eq(teammateMailboxes.principal, current.id),
            eq(teammateMailboxes.retired, false)
          )
        )
        .get()
    : undefined;
  return { db, current, sponsor, mailbox };
};
export const waitingReplies = async (env: Env, person: Identity) => {
  const { current, sponsor, mailbox } = await directory(env, person.userId);
  if (!current || !sponsor || !mailbox || current.status !== "active") {
    return {};
  }
  const items = await agentOffice(env, current.id).list(person.userId);
  const proposals = items.filter((item) => item.status === "pending");
  return proposals.length
    ? {
        teammate: {
          display: mailbox.display,
          palette: current.palette,
          proposals,
        },
      }
    : {};
};
export const decideReply = async (
  env: Env,
  person: Identity,
  input: unknown
) => {
  const action = teammateActionSchema.safeParse(input).data;
  if (action?.type !== "approve" && action?.type !== "skip") {
    return false;
  }
  const { current, sponsor } = await directory(env, person.userId);
  return (
    !!current &&
    sponsor &&
    (await agentOffice(env, current.id).decide(person.userId, action))
  );
};
const changeAuthority = async (
  env: Env,
  person: Identity,
  action: Extract<TeammateAction, { generation: number }>,
  current: typeof teammatePrincipals.$inferSelect,
  sponsor: boolean
) => {
  const db = drizzle(env.DB);

  if (!isAdmin(person.role) && !(sponsor && action.type === "pause")) {
    return denied();
  }
  if (
    current.id !== action.principal ||
    current.status === "revoked" ||
    action.generation !== current.generation
  ) {
    return conflict();
  }
  const next =
    action.type === "reassignSponsor"
      ? await db
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.id, action.sponsor), memberMayAct(users.id)))
          .get()
      : undefined;
  if (
    action.type === "reassignSponsor" &&
    (!next || next.id === current.sponsor)
  ) {
    return conflict();
  }
  const changed = await agentOffice(env, current.id).changeAuthority(
    current,
    action.type,
    person.userId,
    next?.id
  );
  if (changed === false) {
    return conflict();
  }
  return new Response(null, { status: changed === "pending" ? 202 : 204 });
};
const saveBrief = async (
  db: Awaited<ReturnType<typeof directory>>["db"],
  action: Extract<TeammateAction, { type: "brief" }>,
  person: Identity,
  env: Env
) => {
  if (!isAdmin(person.role)) {
    return denied();
  }
  const [updated] = await db.batch([
    db
      .update(teammatePrincipals)
      .set(action.brief)
      .where(
        and(
          eq(teammatePrincipals.id, action.principal),
          ne(teammatePrincipals.status, "revoked"),
          memberMayAct(person.userId, ["admin"])
        )
      ),
    outboxedIfChanged(db, {
      actor: { type: "person", userId: person.userId },
      target: { type: "agent", id: action.principal },
      action: "teammate.brief",
      detail: action.brief,
    }),
  ]);
  if (!updated.meta.changes) {
    return conflict();
  }
  drainSoon(env);

  return new Response(null, { status: 204 });
};
const simulate = async (
  env: Env,
  local: boolean,
  address: string,
  action: Extract<TeammateAction, { type: "simulate" }>,
  person: Identity
) => {
  if (import.meta.env.DEV && local) {
    const { simulateTeammateReply } = await import("./dev.ts");
    const rejected = await simulateTeammateReply(
      env,
      address,
      action.kind,
      undefined,
      person.email
    );
    return rejected === (action.kind === "hostile")
      ? new Response(null, { status: 204 })
      : conflict();
  }
  return denied();
};
const addressUsed = async (
  db: Awaited<ReturnType<typeof directory>>["db"],
  address: string
) =>
  await db
    .select({ address: teammateMailboxes.address })
    .from(teammateMailboxes)
    .where(eq(teammateMailboxes.address, address))
    .get();

const change = async (
  env: Env,
  person: Identity,
  action: Exclude<TeammateAction, { type: "read" }>,
  local: boolean,
  suffix: string,
  { db, current, sponsor, mailbox }: Awaited<ReturnType<typeof directory>>
) => {
  const audit = (id: string, detail: Record<string, string>) =>
    outboxedIfChanged(db, {
      actor: { type: "person", userId: person.userId },
      target: { type: "agent", id },
      action: `teammate.${action.type}`,
      detail,
    });
  try {
    if (action.type === "hire") {
      if (!isAdmin(person.role)) {
        return denied();
      }
      const address = action.handle + suffix;
      const number = teammateRecipientOf(address)?.number;
      if (number === undefined) {
        return conflict();
      }
      const id = `tm_${crypto.randomUUID()}`;
      const [created] = await db.batch([
        insertWhere(
          db,
          teammatePrincipals,
          {
            id,
            role: "sdr",
            generation: 1,
            status: "active",
            sponsor: action.sponsor,
            suffix: number,
            palette: action.palette,
            ...action.brief,
            trust: "asks_first",
          },
          and(
            memberMayAct(action.sponsor),
            memberMayAct(person.userId, ["admin"])
          )
        ),
        insertWhere(
          db,
          teammateMailboxes,
          { retired: false, address, display: action.display, principal: id },
          exists(
            db
              .select({ id: teammatePrincipals.id })
              .from(teammatePrincipals)
              .where(eq(teammatePrincipals.id, id))
          )
        ),
        audit(id, { sponsor: action.sponsor, ...action.brief }),
      ]);
      if (!created.meta.changes) {
        return conflict();
      }
      drainSoon(env);
    } else {
      if (action.type === "brief") {
        return await saveBrief(db, action, person, env);
      }
      if ("generation" in action) {
        return current
          ? await changeAuthority(env, person, action, current, sponsor)
          : denied();
      }
      if (
        !current ||
        !sponsor ||
        (current.status !== "active" && action.type !== "simulate")
      ) {
        return denied();
      }
      if (!mailbox) {
        return conflict();
      } else if (action.type === "simulate") {
        return await simulate(env, local, mailbox.address, action, person);
      } else if (
        !(await agentOffice(env, current.id).decide(person.userId, action))
      ) {
        return conflict();
      }
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      if (
        action.type === "hire" &&
        (await addressUsed(db, action.handle + suffix))
      ) {
        return Response.json(
          { code: "teammate.address_used" },
          { status: 409 }
        );
      }
      return conflict();
    }
    throw error;
  }
  return new Response(null, { status: 204 });
};

const suggestedHandle = async (
  db: Awaited<ReturnType<typeof directory>>["db"],
  suffix: string,
  person: Identity
) =>
  isAdmin(person.role) && !(await addressUsed(db, `nova${suffix}`))
    ? "nova"
    : "";

const pageOf = async (
  env: Env,
  person: Identity,
  local: boolean,
  suffix: string,
  { current, sponsor, mailbox }: Awaited<ReturnType<typeof directory>>
) => {
  const items =
    current && sponsor && mailbox
      ? await agentOffice(env, current.id).list(person.userId)
      : [];
  const db = drizzle(env.DB);
  const fields = { id: users.id, name: users.name, email: users.email };
  const members = isAdmin(person.role)
    ? await db
        .select(fields)
        .from(users)
        .where(memberMayAct(users.id))
        .orderBy(users.name)
    : [];
  const manager = current
    ? await db
        .select(fields)
        .from(users)
        .where(and(eq(users.id, current.sponsor), memberMayAct(users.id)))
        .get()
    : undefined;
  return Response.json(
    {
      principal: current?.id ?? null,
      manager: manager ?? null,
      members,
      brief: current
        ? { focus: current.focus, tone: current.tone }
        : { focus: "reply", tone: "warm" },
      palette: current?.palette ?? "dusk",
      trust: current?.trust ?? "asks_first",
      hired: !!current,
      generation: current?.generation ?? 0,
      status: current?.status ?? null,
      sponsor,
      suffix,
      suggestedHandle: current ? "" : await suggestedHandle(db, suffix, person),
      mailbox: mailbox ?? null,
      items,
      local,
    } satisfies TeammatePage,
    { headers: { "cache-control": "no-store" } }
  );
};
export const teammateResponse = async (request: Request, env: Env) => {
  if (
    request.method !== "POST" ||
    request.headers.get("origin") !== signInConfig(env)?.origin ||
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
      "application/json"
  ) {
    return denied();
  }
  const person = await identify(env, request.headers);
  if (!person || person.guest || person.staff) {
    return denied();
  }
  // Enough for the full edited body even with JSON unicode escapes.
  const text = await boundedText(request.body, 128 * 1024);
  if (text === undefined) {
    return new Response(null, { status: 413 });
  }
  const action = teammateActionSchema.safeParse(jsonOf(text)).data;
  if (!action) {
    return new Response(null, { status: 400 });
  }
  const local = import.meta.env.DEV && isLocalDevRequest(request, env);
  const { db, current, sponsor, mailbox } = await directory(env, person.userId);
  const inbox = mailInbox(env);
  const domain = await db
    .select()
    .from(teammateDomain)
    .where(eq(teammateDomain.id, 1))
    .get();
  const suffix =
    domain && inbox !== undefined ? teammateSuffix(inbox, domain.suffix) : "";
  if (action.type === "read") {
    return await pageOf(env, person, local, suffix, {
      current,
      db,
      sponsor,
      mailbox,
    });
  }
  return await change(env, person, action, local, suffix, {
    current,
    db,
    sponsor,
    mailbox,
  });
};
