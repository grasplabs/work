import { authErrors } from "@grasp-os/shared/errors";
import type { Identity } from "@grasp-os/shared/rpc";

import { signedInSession } from "../auth/identity.ts";
import type { SignedInSession } from "../auth/identity.ts";
import type { SessionCheck } from "../rpc/session-check.ts";

// What a guest's session reaches (GRA-2235), named here and nowhere else.
// A guest (roles.ts `guestRole`) is someone outside the company, shared
// Apps by an admin or a builder, and an App's user in each; the platform
// otherwise answers them exactly as nobody signed in (identity.ts
// `sessionIdentity`). Default deny: what a guest may ask is listed below,
// and only what asks with a name from this list ever reads a guest's
// identity. Everything else, a namespace or route added later included,
// keeps refusing them. An App's calls, streams and files are its own
// address's (apps/pages/address-route.ts), which answers whoever may use the
// App there, a guest included. Threat model on GRA-2235.
//
// Besides these, Better Auth's `GET /get-session` and `POST /sign-out`
// (auth/routes.ts) answer a guest as anyone signed in: their own session,
// and leaving it.
//
// Which Apps a guest reaches is decided where every App's access is
// (apps/access.ts): only one shared with them as a person, as its user,
// and never one that holds a source, whoever shared it.

/** What a guest's connection may call over `/rpc`, as `<namespace>.<method>`. */
export const guestRpc = [
  // Who they are, which tells the page to show a guest's home.
  "whoami",
  // The live Apps shared with them, to open.
  "pages.opensApps",
  // An App's page, its version followed, how its build stands, the
  // decisions its runs ask on the page, its frame's cookie renewed, its
  // links and its files saved, as far as its user gets them.
  "pages.open",
  "pages.watchVersion",
  "pages.delivery",
  "pages.reviewDecision",
  "pages.confirmDecision",
  "pages.decide",
  "pages.renew",
  "pages.checkLink",
  "pages.openConfirmedLink",
  "pages.saveFile",
] as const;

/** One of `guestRpc`. */
export type GuestRpc = (typeof guestRpc)[number];

/**
 * The session behind a connection's cookie and who it is (rpc.ts), a
 * guest's included: what the connection then lets them call is
 * `membersOnly`'s and `openToGuests`' to decide. `of`, once the
 * connection knows whose it was, as `signedInSession` takes it.
 */
export const connectionSession = async (
  env: Env,
  headers: Headers,
  of?: string
): Promise<SignedInSession | undefined> =>
  await signedInSession(env, headers, { guests: true, of });

/** `check` as a `SessionCheck`, its `forget` kept. */
const checked = (
  check: SessionCheck,
  run: (person: Identity) => Identity
): SessionCheck =>
  Object.assign(async (): Promise<Identity> => run(await check()), {
    forget: (): void => {
      check.forget?.();
    },
  });

/**
 * `check`, answering a guest as nobody (`auth.unauthenticated`), as every
 * route of core's does: what every namespace of a connection
 * checks with, but for the methods `guestRpc` names.
 */
export const membersOnly = (check: SessionCheck): SessionCheck =>
  checked(check, (person) => {
    if (person.guest === true) {
      throw authErrors.create("auth.unauthenticated");
    }
    return person;
  });

/**
 * `check`, letting a guest through for `method`, one of `guestRpc`;
 * anyone else as `check` does.
 */
export const openToGuests = (
  check: SessionCheck,
  method: GuestRpc
): SessionCheck => (guestRpc.includes(method) ? check : membersOnly(check));
