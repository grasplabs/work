import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { toHex } from "@grasp-os/shared/encoding";

import { adminCallSecret } from "./test-env.ts";

/**
 * Signs bodies as Grasp's admin signs its calls to core for `purpose`
 * (src/http/console-signed.ts), or as whoever holds `secret` would: the deployer
 * signs its probes from the auth secret.
 */
export const signerFor =
  (purpose: string, secret = adminCallSecret()) =>
  async (body: string): Promise<string> => {
    const key = await hkdfHmacKey(secret, purpose, ["sign"]);
    return toHex(
      new Uint8Array(
        await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
      )
    );
  };
