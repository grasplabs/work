import { fromBase64Url } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { macHolds, macOf } from "../src/platform/derived-keys.ts";

const alphabet =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** `mac` with its last character's two spare bits changed. */
const spelledOtherwise = (mac: string): string =>
  `${mac.slice(0, -1)}${alphabet[alphabet.indexOf(mac.slice(-1)) + 1] ?? ""}`;

describe("core's own MACs", () => {
  it("stay the same for what is already stored", async () => {
    await expect(
      macOf(
        { BETTER_AUTH_SECRET: "a secret of this test, long enough" },
        "test one",
        "text"
      )
    ).resolves.toBe("TW_32b6u9aql0Ln27RfzepBHVyUe-PC0L7Yw4qDYuDE");
  });

  it("hold for the text and purpose they were made for, spelled one way", async () => {
    const mac = await macOf(env, "test one", "text");
    const other = spelledOtherwise(mac);
    expect(fromBase64Url(other)).toStrictEqual(fromBase64Url(mac));
    expect({
      own: await macHolds(env, "test one", "text", mac),
      otherText: await macHolds(env, "test one", "text ", mac),
      otherPurpose: await macHolds(env, "test two", "text", mac),
      otherSpelling: await macHolds(env, "test one", "text", other),
      otherKey: await macHolds(
        { BETTER_AUTH_SECRET: "another deployment's secret, long enough" },
        "test one",
        "text",
        mac
      ),
      cut: await macHolds(env, "test one", "text", mac.slice(0, -1)),
      padded: await macHolds(env, "test one", "text", `${mac}=`),
      notBase64Url: await macHolds(env, "test one", "text", "+".repeat(43)),
    }).toStrictEqual({
      own: true,
      otherText: false,
      otherPurpose: false,
      otherSpelling: false,
      otherKey: false,
      cut: false,
      padded: false,
      notBase64Url: false,
    });
  });
});
