import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { toHex } from "@grasp-os/shared/encoding";
import { describe, expect, it } from "vite-plus/test";

// Every MAC the platform signs with a key from `hkdfHmacKey` (the relay's
// states, the admin's commands to core, core's own derived keys) is
// checked by the other side with a key derived the same way, often from a
// release before or after. So its keys must stay what they were, byte for
// byte.

describe("an HMAC key derived for a purpose", () => {
  it("signs as it always has", async () => {
    const key = await hkdfHmacKey(
      "known-answer-secret",
      "grasp-os known answer",
      ["sign"]
    );
    const mac = await crypto.subtle.sign(
      "HMAC",
      key,
      new TextEncoder().encode("what a MAC covers")
    );

    // From hkdfHmacKey as it was before `hkdfBytes`: WebCrypto's HKDF
    // `deriveKey` straight into an HMAC-SHA256 key.
    expect(toHex(new Uint8Array(mac))).toBe(
      "5a098082575a19871e8f59d88cdde8d8f2e813948e1422f092f0c49212cb2783"
    );
  });
});
