import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  coreConfigShape,
  signInConfigSchema,
} from "../src/deployment-config.ts";
import { sha256HexOfBytes } from "../src/encoding.ts";

// The config a core must parse to let anyone in, `SIGN_IN`, as one number
// (deployment-config.ts `coreConfigShape`): every release names the shape
// its core reads, and the admin sends a config to none that reads an older
// one. The number only works if it changes whenever the shape does.

/**
 * The digest of each shape `SIGN_IN` had, by its number: what core parses
 * (its JSON Schema as input), comments and refinements left out. A change
 * to the schema's shape fails the test below until it gets a new number
 * here, and `coreConfigShape` with it, when a core before it can't parse
 * what the admin now sends; one a core before parses still (a field it
 * ignores) takes the new digest under the same number.
 */
const shapes: Readonly<Record<number, string>> = {
  1: "7faedca0c15c38b8761a264558db6dec547ee451f055a8c2aefee8275c10af32",
};

describe("the shape of the config a core must parse to let people in", () => {
  it("has a number of its own for each shape SIGN_IN takes", async () => {
    const shape = JSON.stringify(
      z.toJSONSchema(signInConfigSchema, { io: "input" })
    );
    const digest = await sha256HexOfBytes(new TextEncoder().encode(shape));

    expect({ number: coreConfigShape, digest }).toStrictEqual({
      number: coreConfigShape,
      digest: shapes[coreConfigShape],
    });
  });
});
