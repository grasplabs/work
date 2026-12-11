import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import {
  coreConfigShape,
  mailFromSchema,
  signInConfigSchema,
} from "../src/deployment-config.ts";
import { sha256HexOfBytes } from "../src/encoding.ts";

// The config a core must parse to let anyone in, as one number
// (deployment-config.ts `coreConfigShape`): every release names the shape
// its core reads, and the admin sends a config only to a release that
// reads exactly the shape it writes. The number only works if it changes
// whenever the shape does.
//
// What it pins: `SIGN_IN` (`signInConfigSchema`), which a core that can't
// parse lets nobody sign in with, and `MAIL_FROM` (`mailFromSchema`), the
// sender a guest's sign-in code is mailed from. Of the rest of what the
// admin sets, `ONBOARDING_CLOSED_FROM` is an ISO time core reads with
// `z.iso.datetime()` where it gates sign-in (onboarding/gate.ts), and
// `PLATFORM_CHANGE`, `ONBOARDING_START` and the others let nobody in or out.
//
// What the digest sees, and what it doesn't:
// - It changes on any change to the schemas' structure (a field added,
//   removed, renamed, made optional or required, a type or format), and
//   also on a reordering of their keys or a zod upgrade that writes their
//   JSON Schema otherwise. Those two keep a core parsing what it did:
//   compatible, so update the digest under the same number.
// - It doesn't see a `.refine` (the Entra-or-Google rule, `isOrigin`, the
//   relay origin's): JSON Schema has no word for one. A refine that
//   narrows what a core accepts needs the number bumped by hand.
// - A structural change a core before still parses (a field it ignores)
//   also takes a new digest under the same number; one it can't parse
//   takes a new number, here and in `coreConfigShape`.

/** The digest of each shape, by its number: the schemas as core parses them (their JSON Schema as input). */
const shapes: Readonly<Record<number, string>> = {
  1: "0da79381c94362de5549b49d12960e5d067eca63caeb24b2ff24ec4a962c706c",
  // `SIGN_IN.staff` flat, `{ hostedDomain, clientId }`, the window gone:
  // a core before parses no staff config without its `role` and times.
  2: "0202ee4600db5830301ba5fcda8985b662f19e291bc139dcaeb873ffd27ff97e",
  // The same structure, the relay refine narrowed: the platform's domain
  // moved to joingrasp.app, whose relay and deployment origins a core
  // before refuses (`relayedClientOf`).
  3: "0202ee4600db5830301ba5fcda8985b662f19e291bc139dcaeb873ffd27ff97e",
  // The same structure; every core is given `APPS_ORIGIN`, without which a
  // core of this shape opens no App, and an admin before writes none.
  4: "0202ee4600db5830301ba5fcda8985b662f19e291bc139dcaeb873ffd27ff97e",
  // Each IdP's `clientId` optional: a Grasp-hosted core's `SIGN_IN` names
  // none, which a core before, requiring one, can't parse.
  5: "99c55ce9f88c876e93b2f0f3b93ed6080bf3924c06001f3dc561f5ead108c1a4",
};

describe("the shape of the config a core must parse to let people in", () => {
  it("has a number of its own for each shape it takes", async () => {
    const shape = JSON.stringify({
      SIGN_IN: z.toJSONSchema(signInConfigSchema, { io: "input" }),
      MAIL_FROM: z.toJSONSchema(mailFromSchema, { io: "input" }),
    });
    const digest = await sha256HexOfBytes(new TextEncoder().encode(shape));

    expect({ number: coreConfigShape, digest }).toStrictEqual({
      number: coreConfigShape,
      digest: shapes[coreConfigShape],
    });
  });
});
