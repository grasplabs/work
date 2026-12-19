import { fromBase64Url, toBase64Url } from "@grasp-os/shared/encoding";
import type { Identity } from "@grasp-os/shared/rpc";
import { z } from "zod";

import {
  emailHashOf,
  isErasedEmail,
  normalizedEmail,
} from "./erased-people.ts";
import { mailInbox, mailDomain } from "./mail.ts";
import { digest, refuse, rightsOf } from "./teammate-access.ts";

export const targetOf = async (
  env: Env,
  by: Identity,
  to: string,
  policy: "off" | "review"
) => {
  const address = normalizedEmail(to);
  const [, domain] = address.split("@");
  if (
    address === normalizedEmail(by.email) ||
    domain === mailInbox(env)?.split("@")[1] ||
    domain === mailDomain(env) ||
    (await isErasedEmail(env, address))
  ) {
    return refuse("invalid");
  }
  const { results } = await env.DB.prepare(
    "select id,email_verified from users where lower(email)=? limit 2"
  )
    .bind(address)
    .all<{ id: string; email_verified: number }>();
  if (results.length > 1) {
    return refuse("invalid");
  }
  const [user] = results;
  if (user) {
    if (!user.email_verified) {
      return refuse("invalid");
    }
    await rightsOf(env, user.id);
  } else if (policy === "off") {
    return refuse("outside_off");
  }
  return {
    address,
    hash: await emailHashOf(env, address),
    person: user?.id ?? null,
    audience: user ? ("member" as const) : ("outside" as const),
  };
};
type Anchor = [number | string, string];
export const pageOf = async (
  env: Env,
  user: string,
  method: string,
  { cursor, limit = 25, ...query }: { cursor?: string; limit?: number }
) => {
  const sign = async (anchor: Anchor) =>
    await digest(env, [user, method, query, anchor]);
  let at: number | string | undefined;
  let id = "";
  if (cursor !== undefined) {
    try {
      const [anchor, signature] = z
        .tuple([
          z.tuple([z.union([z.int(), z.string()]), z.string()]),
          z.string(),
        ])
        .parse(JSON.parse(new TextDecoder().decode(fromBase64Url(cursor))));
      if ((await sign(anchor)) !== signature) {
        return refuse("invalid");
      }
      [at, id] = anchor;
    } catch {
      return refuse("invalid");
    }
  }
  return {
    at,
    id,
    limit,
    finish: async <T>(rows: T[], key: (item: T) => Anchor) => {
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      if (last === undefined || items.length === rows.length) {
        return { items, next: null };
      }
      const anchor = key(last);
      return {
        items,
        next: toBase64Url(
          new TextEncoder().encode(JSON.stringify([anchor, await sign(anchor)]))
        ),
      };
    },
  };
};
