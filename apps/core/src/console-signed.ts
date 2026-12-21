import { readAtMost } from "@grasp-os/shared/http";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import type { z } from "zod";

import { hmacKeyFrom } from "./derived-keys.ts";

// What Grasp's platform sends core, signed: lowercase hex HMAC-SHA256 of
// the body, in `platformUpdateSignatureHeader`, with a key both derive for
// one purpose (`hkdfHmacKey`) from a secret of core's. Two roots, so
// neither signer can make the other's requests:
// - the admin's calls (`adminSigned`: commands, reads of the
//   organization's data) from `ADMIN_CALL_SECRET`, which the admin
//   derives from its own key, `ADMIN_KEY`, and which nothing else in core
//   is derived from;
// - the deployer's probes (`deployerSigned`) from the auth secret, which
//   the deployer derives from its client key.
// The router secret it passes first only says it came through the router,
// as everyone's request does. Each body carries when it was sent, and is
// taken only within a few minutes of that, so one caught on its way can't
// be sent again later. Its actual body is read up to a bound, whatever its
// headers say.

/** Why a signed request was refused, as logged: never its body or signature. */
export type ConsoleRefusal =
  | "too_large"
  | "unsigned"
  | "bad_signature"
  | "invalid"
  | "stale";

/** Signatures: 32 bytes as lowercase hex. */
const signaturePattern = /^[0-9a-f]{64}$/u;

/** Two hex characters at a time. */
const hexPair = /../gu;

/** `hex`, lowercase hex characters, as bytes. */
const hexBytes = (hex: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(hex.match(hexPair) ?? [], (pair) =>
    Number.parseInt(pair, 16)
  );

/** What a signed request is checked for. */
interface Signed<T> {
  purpose: string;
  schema: z.ZodType<T>;
  maxBytes: number;
  maxSkewMs: number;
}

/**
 * What the signed `request` carries, checked against `schema` and when it
 * was sent (`sentAt`, or a command's `issuedAt`) against core's clock, or
 * why it's refused: signed with the key `purpose` derives from one of
 * `secrets` (none: every request refused).
 */
const signedWith = async <T extends { sentAt: string } | { issuedAt: string }>(
  request: Request,
  secrets: readonly string[],
  { purpose, schema, maxBytes, maxSkewMs }: Signed<T>
): Promise<T | ConsoleRefusal> => {
  // SAFETY: a request's body in workerd is a byte stream, of Uint8Array
  // chunks; its type says `any` only for streams in general.
  const stream = request.body as ReadableStream<Uint8Array> | null;
  const body =
    stream === null ? new Uint8Array() : await readAtMost(stream, maxBytes);
  if (body === undefined) {
    return "too_large";
  }
  const signature = request.headers.get(platformUpdateSignatureHeader) ?? "";
  if (!signaturePattern.test(signature)) {
    return "unsigned";
  }
  const keys = await Promise.all(
    secrets.map(
      async (secret) => await hmacKeyFrom(secret, purpose, ["verify"])
    )
  );
  // `verify` compares in constant time.
  const verified = await Promise.all(
    keys.map(
      async (key) =>
        await crypto.subtle.verify("HMAC", key, hexBytes(signature), body)
    )
  );
  if (!verified.includes(true)) {
    return "bad_signature";
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return "invalid";
  }
  const checked = schema.safeParse(parsed);
  if (!checked.success) {
    return "invalid";
  }
  const { data } = checked;
  const sentAt = "sentAt" in data ? data.sentAt : data.issuedAt;
  const skew = Math.abs(Date.now() - Date.parse(sentAt));
  return skew > maxSkewMs ? "stale" : data;
};

/**
 * What the admin's signed `request` carries (`signedWith`): signed from
 * `ADMIN_CALL_SECRET`, or `ADMIN_CALL_SECRET_PREVIOUS` while the client's
 * secrets rotate, as the router secret is. A core without one (on its own
 * premises: no admin) refuses every admin call.
 */
export const adminSigned = async <
  T extends { sentAt: string } | { issuedAt: string },
>(
  request: Request,
  env: Pick<Env, "ADMIN_CALL_SECRET" | "ADMIN_CALL_SECRET_PREVIOUS">,
  signed: Signed<T>
): Promise<T | ConsoleRefusal> =>
  await signedWith(
    request,
    [env.ADMIN_CALL_SECRET, env.ADMIN_CALL_SECRET_PREVIOUS].filter(
      (secret): secret is string => typeof secret === "string" && secret !== ""
    ),
    signed
  );

/**
 * Whether Grasp's admin can call this core at all: it holds an admin call
 * secret. None on its own premises, where nothing reaches Grasp's admin.
 */
export const adminReaches = (env: Pick<Env, "ADMIN_CALL_SECRET">): boolean =>
  (env.ADMIN_CALL_SECRET ?? "") !== "";

/** What the deployer's signed `request` carries (`signedWith`): signed from the auth secret. */
export const deployerSigned = async <
  T extends { sentAt: string } | { issuedAt: string },
>(
  request: Request,
  env: Pick<Env, "BETTER_AUTH_SECRET">,
  signed: Signed<T>
): Promise<T | ConsoleRefusal> =>
  await signedWith(request, [env.BETTER_AUTH_SECRET], signed);
