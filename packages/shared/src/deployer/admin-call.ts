/**
 * Each client's admin call secret: what the deployer gives its core
 * (`ADMIN_CALL_SECRET`), and what the admin signs every call to that core
 * with keys derived from. Both derive it the same way, here, from
 * `ADMIN_KEY`, the client and the generation its core runs.
 */
import { deriveClientSecret } from "../client-secrets.ts";
import type { SecretEncoding } from "../client-secrets.ts";

/** What an admin call secret is derived for, under `ADMIN_KEY`. */
export const adminCallPurpose = "admin-call";

/** How an admin call secret is written: 64 hex characters. */
export const adminCallEncoding: SecretEncoding = "hex";

/** Client `clientId`'s admin call secret at `generation`, under `adminKey`. */
export const adminCallSecretOf = async (
  adminKey: string,
  clientId: string,
  generation: number
): Promise<string> =>
  await deriveClientSecret(
    adminKey,
    adminCallPurpose,
    clientId,
    generation,
    adminCallEncoding
  );
