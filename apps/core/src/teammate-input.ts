import { fromBase64Url, toBase64Url } from "@grasp-os/shared/encoding";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { signInConfig } from "./auth/config.ts";
import {
  emailHashOf,
  isErasedEmail,
  normalizedEmail,
} from "./erased-people.ts";
import { companyAddresses } from "./home-calls.ts";
import { mailInbox, mailDomain } from "./platform/mail.ts";
import { mayActSql, personEdges, refuse } from "./teammate-access.ts";
import type { Edge } from "./teammate-access.ts";

export const targetOf = async (
  env: Env,
  to: string,
  policy: "off" | "review"
) => {
  const address = normalizedEmail(to);
  const [, domain] = address.split("@");
  if (
    domain === mailInbox(env)?.split("@")[1] ||
    domain === mailDomain(env) ||
    (await isErasedEmail(env, address))
  ) {
    return refuse("address_refused");
  }
  const { results } = await env.DB.prepare(
    "select id,email_verified from users where lower(email)=? limit 2"
  )
    .bind(address)
    .all<{ id: string; email_verified: number }>();
  if (results.length > 1) {
    return refuse("address_refused");
  }
  const [user] = results;
  if (user) {
    // An account from outside is a colleague's only once its address is
    // proven. At one of the company's exact sign-in domains (no subdomains,
    // auth/claims.ts) mail stays in the company.
    if (
      !user.email_verified &&
      (domain === undefined ||
        signInConfig(env)?.domains.includes(domain) !== true)
    ) {
      return refuse("address_refused");
    }
    const may = await drizzle(env.DB).get<{ may: number }>(
      sql`select ${mayActSql(user.id)} as may`
    );
    // Somebody who left, or was suspended.
    if (!may?.may) {
      return refuse("address_refused");
    }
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
/**
 * Whom a draft in `thread` goes to where its mail doesn't say: nobody yet, so
 * as anyone outside. The thread's own ID stands for the address's hash, so no
 * two such drafts count as one person's, nor one as erased.
 */
export const unaddressed = (thread: string, policy: "off" | "review") =>
  policy === "off"
    ? refuse("outside_off")
    : {
        address: null,
        hash: thread,
        person: null,
        audience: "former" as const,
      };
/** Whom a reply goes to, or a fact is about. */
export type Target =
  | Awaited<ReturnType<typeof targetOf>>
  | ReturnType<typeof unaddressed>;
/** What an erasure of whom `target` is finds what goes to them by. */
export const edgesTo = async (
  env: Env,
  { address, hash, person }: Target
): Promise<Edge[]> => {
  if (person !== null) {
    return await personEdges(env, person);
  }
  return address === null ? [] : [{ kind: "address", lookup: hash }];
};
/**
 * Whether what goes to `contact` goes outside the company: to nobody with an
 * account, nor at one of its domains. Whom a teammate may write to
 * (`outside_mail`) goes by the account alone (`audience`).
 */
export const isOutside = (
  env: Env,
  { audience, contact }: { audience: string; contact: string | null }
): boolean =>
  audience === "outside" &&
  (contact === null || !companyAddresses(env, [])(contact));
type Anchor = [number | string, string];
const anchorSchema = z.tuple([z.union([z.int(), z.string()]), z.string()]);
/**
 * One page of a list. Its cursor is plain: it only says where in the list
 * a page starts, by its last item's time or name and ID, and every page is
 * read under its reader's rights, so one made up reads nothing they
 * couldn't (as data-stores/cursors.ts says of its own).
 */
export const pageOf = ({
  cursor,
  limit = 25,
}: {
  cursor?: string;
  limit?: number;
}) => {
  let at: number | string | undefined;
  let id = "";
  if (cursor !== undefined) {
    try {
      [at, id] = anchorSchema.parse(
        JSON.parse(new TextDecoder().decode(fromBase64Url(cursor)))
      );
    } catch {
      return refuse("invalid");
    }
  }
  return {
    at,
    id,
    limit,
    finish: <T>(rows: T[], key: (item: T) => Anchor) => {
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      return {
        items,
        next:
          last === undefined || items.length === rows.length
            ? null
            : toBase64Url(new TextEncoder().encode(JSON.stringify(key(last)))),
      };
    },
  };
};
