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
import { and, eq, exists } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { drainSoon, outboxedIfChanged } from "../audit-outbox.ts";
import { signInConfig } from "../auth/config.ts";
import { identify } from "../auth/identity.ts";
import { memberMayAct } from "../auth/membership-sql.ts";
import {
  users,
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
    .where(eq(teammatePrincipals.role, "sdr"))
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
    ? { teammate: { display: mailbox.display, proposals } }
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
          .where(
            and(
              eq(users.email, action.email.toLowerCase()),
              memberMayAct(users.id)
            )
          )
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
  return changed ? new Response(null, { status: 204 }) : conflict();
};
const change = async (
  env: Env,
  person: Identity,
  action: Exclude<TeammateAction, { type: "read" }>,
  local: boolean,
  suffix: string,
  { db, current, sponsor, mailbox }: Awaited<ReturnType<typeof directory>>
) => {
  const audit = (id: string) =>
    outboxedIfChanged(db, {
      actor: { type: "person", userId: person.userId },
      target: { type: "agent", id },
      action: `teammate.${action.type}`,
      detail: {},
    });
  try {
    if (action.type === "hire") {
      if (!isAdmin(person.role)) {
        return denied();
      }
      const id = `tm_${crypto.randomUUID()}`;
      await db.batch([
        db.insert(teammatePrincipals).values({
          id,
          role: "sdr",
          generation: 1,
          sponsor: person.userId,
          suffix: String(
            1000 + ((crypto.getRandomValues(new Uint32Array(1))[0] ?? 0) % 9000)
          ),
        }),
        audit(id),
      ]);
      drainSoon(env);
    } else {
      if ("generation" in action) {
        return current
          ? await changeAuthority(env, person, action, current, sponsor)
          : denied();
      }
      if (!current || !sponsor || current.status !== "active") {
        return denied();
      }
      if (action.type === "setup") {
        const address = action.handle + suffix;
        if (!teammateRecipientOf(address)) {
          return conflict();
        }
        const [created] = await db.batch([
          insertWhere(
            db,
            teammateMailboxes,
            {
              retired: false,
              address,
              display: action.display,
              principal: current.id,
            },
            exists(
              db
                .select({ id: teammatePrincipals.id })
                .from(teammatePrincipals)
                .where(
                  and(
                    eq(teammatePrincipals.id, current.id),
                    eq(teammatePrincipals.generation, current.generation),
                    eq(teammatePrincipals.status, "active"),
                    eq(teammatePrincipals.sponsor, person.userId),
                    memberMayAct(teammatePrincipals.sponsor)
                  )
                )
            )
          ),
          audit(current.id),
        ]);
        if (!created.meta.changes) {
          return conflict();
        }
        drainSoon(env);
      } else if (!mailbox) {
        return conflict();
      } else if (action.type === "simulate") {
        if (import.meta.env.DEV && local) {
          const { simulateTeammateReply } = await import("./dev.ts");
          const rejected = await simulateTeammateReply(
            env,
            mailbox.address,
            action.kind
          );
          if (rejected !== (action.kind === "hostile")) {
            return conflict();
          }
        } else {
          return denied();
        }
      } else if (
        !(await agentOffice(env, current.id).decide(person.userId, action))
      ) {
        return conflict();
      }
    }
  } catch (error) {
    if (isUniqueViolation(error)) {
      return conflict();
    }
    throw error;
  }
  return new Response(null, { status: 204 });
};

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
  return Response.json(
    {
      hired: !!current,
      generation: current?.generation ?? 0,
      status: current?.status ?? null,
      sponsor,
      suffix,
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
  const suffix =
    current && inbox !== undefined ? teammateSuffix(inbox, current.suffix) : "";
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
