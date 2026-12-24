import {
  adminSnapshotPath,
  adminSnapshotPurpose,
  adminSnapshotSchema,
} from "@grasp-os/shared/admin-snapshot";
import type { AdminSoulSignals } from "@grasp-os/shared/admin-snapshot";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { toHex } from "@grasp-os/shared/encoding";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import { env } from "cloudflare:workers";

import { routed } from "./sign-in.ts";
import { adminCallSecret } from "./test-env.ts";

// Asking core for Grasp's admin snapshot (src/admin-snapshot.ts) as the
// admin does, or as anyone else might try to: what the snapshot's tests
// and those of what it carries read it with.

/** The Grasp staff member the admin says is asking. */
export const staffEmail = "ada.lovelace@grasp.test";

/** `body`'s signature as the admin makes it, with the key `secret` gives. */
export const signatureOf = async (
  body: string,
  secret = adminCallSecret(),
  purpose = adminSnapshotPurpose
): Promise<string> => {
  const key = await hkdfHmacKey(secret, purpose, ["sign"]);
  return toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
};

export const bodyAt = (sentAt = new Date().toISOString(), email = staffEmail) =>
  JSON.stringify({ sentAt, staff: { email } });

/** Asks core for the snapshot through the router, with `headers` as given. */
export const ask = async (
  body: string,
  {
    signature = null,
    cookie = null,
    method = "POST",
    coreEnv = env,
  }: {
    signature?: string | null;
    cookie?: string | null;
    method?: string;
    coreEnv?: Env;
  } = {}
): Promise<Response> => {
  const headers = new Headers({ "content-type": "application/json" });
  if (signature !== null) {
    headers.set(platformUpdateSignatureHeader, signature);
  }
  if (cookie !== null) {
    headers.set("cookie", cookie);
  }
  return await routed(
    adminSnapshotPath,
    { method, headers, ...(method === "POST" ? { body } : {}) },
    coreEnv
  );
};

/** Asks as the admin does: signed, now, for `staffEmail`. */
export const askAsConsole = async (coreEnv: Env = env): Promise<Response> => {
  const body = bodyAt();
  return await ask(body, { signature: await signatureOf(body), coreEnv });
};

/** How the company's Souls fare, as the admin reads it: null where core leaves it out. */
export const soulsRead = async (): Promise<AdminSoulSignals | null> => {
  const response = await askAsConsole();
  return adminSnapshotSchema.parse(await response.json()).souls;
};

/** How the company's Souls fare, where core has to say so. */
export const soulsAsConsole = async (): Promise<AdminSoulSignals> => {
  const souls = await soulsRead();
  if (souls === null) {
    throw new Error("Core couldn't read how its Souls fare");
  }
  return souls;
};

/** What `now` counts beyond `earlier`: a test file's Souls are all one company's. */
export const soulsSince = (
  earlier: AdminSoulSignals,
  now: AdminSoulSignals
): AdminSoulSignals => {
  const beyond = (what: "before" | "lately") => ({
    asWritten: now[what].asWritten - earlier[what].asWritten,
    changed: now[what].changed - earlier[what].changed,
    unused: now[what].unused - earlier[what].unused,
    noAnswer: now[what].noAnswer - earlier[what].noAnswer,
    unknown: now[what].unknown - earlier[what].unknown,
  });
  return {
    ...now,
    lately: beyond("lately"),
    before: beyond("before"),
    waiting: now.waiting - earlier.waiting,
    unwritten: now.unwritten - earlier.unwritten,
  };
};
