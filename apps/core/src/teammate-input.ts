import { fromBase64Url, toBase64Url } from "@grasp-os/shared/encoding";
import type { Identity } from "@grasp-os/shared/rpc";
import { teammateErrors } from "@grasp-os/shared/teammates";
import type { Card } from "@grasp-os/shared/teammates";
import { z } from "zod";

import {
  emailHashOf,
  isErasedEmail,
  normalizedEmail,
} from "./erased-people.ts";
import { companyAddresses } from "./home-calls.ts";
import { mailInbox, mailDomain } from "./mail.ts";
import { checkAddresses, refuse, rightsOf } from "./teammate-access.ts";
import type { Forward } from "./workflows/forwarded-email.ts";

/** Whom a request is for. */
export interface Target {
  address: string;
  hash: string;
  person: string | null;
  audience: "member" | "outside";
}
/** Nobody yet: whoever checks the request says who. */
export interface NoTarget {
  address: null;
  /** Of an address it was not to go to, so that erasing that finds it. */
  hash: string | null;
  person: null;
  audience: "former";
}
export const targetOf = async (
  env: Env,
  by: Pick<Identity, "email">,
  to: string,
  policy: "off" | "review"
): Promise<Target> => {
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
/**
 * Whom a mail `by` forwarded to the teammate `id` is to be answered to:
 * `to`, who wrote it, held to what `targetOf` holds the page to. Nobody where
 * `to` isn't known or is refused, with why as its card says it (`failureCode`);
 * nor for a colleague's mail with an older one in it (`nested`), which may
 * have been a customer's they passed on. `erased`: the customer's data was
 * removed, so nothing of their mail may be kept.
 */
export const forwardTargetOf = async (
  env: Env,
  by: Pick<Identity, "email">,
  { teammateId, to, nested }: Pick<Forward, "nested" | "teammateId" | "to">,
  policy: "off" | "review"
): Promise<{
  target: Target | NoTarget;
  why: Card["failureCode"];
  erased: boolean;
}> => {
  const nobody = { address: null, person: null, audience: "former" } as const;
  let why = "teammate.contact_unclear";
  if (to === null) {
    return { target: { ...nobody, hash: null }, why, erased: false };
  }
  const hash = await emailHashOf(env, to);
  try {
    if (await isErasedEmail(env, normalizedEmail(to))) {
      return refuse("excluded");
    }
    await checkAddresses(env, teammateId, [{ kind: "address", lookup: hash }]);
    const target = await targetOf(env, by, to, policy);
    if (!nested || isOutside(env, { ...target, contact: target.address })) {
      return { target, why: null, erased: false };
    }
  } catch (error) {
    const code = teammateErrors.codeOf(error);
    if (code === "teammate.excluded") {
      return { target: { ...nobody, hash: null }, why: code, erased: true };
    }
    if (code === "teammate.outside_off") {
      why = code;
    } else if (code !== "teammate.invalid" && code !== "teammate.forbidden") {
      throw error;
    }
  }
  return { target: { ...nobody, hash }, why, erased: false };
};
type Anchor = [number | string, string];
const anchorSchema = z.tuple([z.union([z.int(), z.string()]), z.string()]);
/**
 * One page of a list. Its cursor is plain: it only says where in the list
 * a page starts, by its last item's time or name and ID, and every page is
 * read under its reader's rights, so one made up reads nothing they
 * couldn't (as store-cursors.ts says of its own).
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
