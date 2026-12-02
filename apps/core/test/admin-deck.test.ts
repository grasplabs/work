import { adminKickoffPurpose } from "@grasp-os/shared/admin-kickoff";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { toHex } from "@grasp-os/shared/encoding";
import {
  adminDeckPath,
  adminDeckPurpose,
  adminDeckViewSchema,
} from "@grasp-os/shared/opportunity-deck";
import type { AdminDeckAsk } from "@grasp-os/shared/opportunity-deck";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import deckFixture from "../../admin/test/opportunity-deck.fixture.json";
import { deckSourcesFor } from "../src/onboarding/opportunity-deck.ts";
import { onboardingStore } from "../src/onboarding/store.ts";
import { mockIdp } from "./idp.ts";
import { auditedDuring, routed, signedInApi, withSignIn } from "./sign-in.ts";
import { adminCallSecret } from "./test-env.ts";

// The opportunity deck asked for from Grasp's admin (src/admin-deck.ts).
// The ways it can fail, tried first:
//
// - Anyone but the admin, or the admin signing for another company or for
//   another purpose (the kickoff's key), asking: refused, nothing owed.
// - A request caught on its way sent again later, or one malformed.
// - Grasp asking while the company keeps it out.
//
// Then that a make is owed once, on record by the staff member the admin
// names, and that the alarm holds it back with its reason when there is
// nothing to make it from yet: no first conversation.

const idp = mockIdp();

const staffEmail = "grace.hopper@grasp.test";

/** `body`'s signature as the admin makes it, with the key `secret` gives for `purpose`. */
const signatureOf = async (
  body: string,
  secret = adminCallSecret(),
  purpose = adminDeckPurpose
): Promise<string> => {
  const key = await hkdfHmacKey(secret, purpose, ["sign"]);
  return toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
};

const bodyOf = (
  ask: AdminDeckAsk | Record<string, unknown>,
  sentAt = new Date().toISOString()
): string => JSON.stringify({ sentAt, staff: { email: staffEmail }, ask });

/** Sends `body` to core through the router, signed with `signature` (none for null). */
const send = async (
  body: string,
  {
    signature = null,
    method = "POST",
    coreEnv = env,
  }: { signature?: string | null; method?: string; coreEnv?: Env } = {}
): Promise<Response> => {
  const headers = new Headers({ "content-type": "application/json" });
  if (signature !== null) {
    headers.set(platformUpdateSignatureHeader, signature);
  }
  return await routed(
    adminDeckPath,
    { method, headers, ...(method === "POST" ? { body } : {}) },
    coreEnv
  );
};

/** Sends `ask` as the admin does: signed with this company's key, now. */
const asAdmin = async (
  ask: AdminDeckAsk,
  coreEnv: Env = env
): Promise<Response> => {
  const body = bodyOf(ask);
  return await send(body, { signature: await signatureOf(body), coreEnv });
};

/** The error code of a refusal's body, if it has one. */
const codeOf = async (response: Response): Promise<string | null> => {
  const body: unknown = await response.json().catch(() => null);
  const parsed = z.object({ code: z.string() }).safeParse(body);
  return parsed.success ? parsed.data.code : null;
};

/** Whether a deck is owed now. */
const owed = async (): Promise<boolean> => {
  const view = await onboardingStore(env).deckView();
  return view.making !== null;
};

/** Runs the onboarding's alarm until no deck is owed, `left` times at most. */
const settle = async (left = 5): Promise<void> => {
  if (left === 0 || !(await owed())) {
    return;
  }
  await runDurableObjectAlarm(onboardingStore(env));
  await settle(left - 1);
};

describe("the opportunity deck from Grasp's admin", { timeout: 60_000 }, () => {
  afterEach(async () => {
    await env.DB.prepare(
      "UPDATE onboarding_gate SET staff_ended_at = NULL"
    ).run();
  });

  it("is refused to anyone but the admin signing for this company and this purpose, a stale or malformed request, and owes nothing", async () => {
    const make = bodyOf({ kind: "make" });
    const stale = bodyOf(
      { kind: "make" },
      new Date(Date.now() - 10 * 60 * 1000).toISOString()
    );
    const unknownKind = bodyOf({ kind: "delete" });
    const statuses: number[] = [];
    const events = await auditedDuring(async () => {
      const responses = await Promise.all([
        send(make),
        send(make, { signature: "0".repeat(64) }),
        // The admin's key for the kickoff opens nothing here.
        send(make, {
          signature: await signatureOf(
            make,
            adminCallSecret(),
            adminKickoffPurpose
          ),
        }),
        // Signed for another company: its own auth secret.
        send(make, {
          signature: await signatureOf(make, "another-client-auth-secret"),
        }),
        send(stale, { signature: await signatureOf(stale) }),
        send(unknownKind, { signature: await signatureOf(unknownKind) }),
        send(make, { signature: await signatureOf(make), method: "GET" }),
      ]);
      statuses.push(...responses.map(({ status }) => status));
      await Promise.all(responses.map(async (each) => await each.text()));
    });
    expect({
      statuses,
      events: events.length,
      owed: await owed(),
    }).toStrictEqual({
      statuses: [401, 401, 401, 401, 403, 403, 404],
      events: 0,
      owed: false,
    });
  });

  it("is refused while the company keeps Grasp out, and owes nothing", async () => {
    const noWindow = withSignIn({ staff: undefined });
    const outside = await asAdmin({ kind: "make" }, noWindow);
    const { api: admin } = await signedInApi(idp, "admin");
    await admin.onboardingGate.endStaffAccess();
    const ended = await Promise.all([
      asAdmin({ kind: "make" }),
      asAdmin({ kind: "read" }),
    ]);
    const result = await Promise.all(
      [outside, ...ended].map(async (response) => ({
        status: response.status,
        code: await codeOf(response),
      }))
    );
    expect({ result, owed: await owed() }).toStrictEqual({
      result: Array.from({ length: 3 }, () => ({
        status: 403,
        code: "onboarding.staff_only",
      })),
      owed: false,
    });
  });

  it("owes one deck however often it is asked, on record by the staff member, and holds it back when there is no first conversation yet", async () => {
    const before = await asAdmin({ kind: "read" });
    const answers: unknown[] = [];
    const events = await auditedDuring(async () => {
      const responses = await Promise.all([
        asAdmin({ kind: "make" }),
        asAdmin({ kind: "make" }),
      ]);
      answers.push(
        ...(await Promise.all(
          responses.map(
            async (response): Promise<unknown> => await response.json()
          )
        ))
      );
    });
    const views = answers.map((one) => adminDeckViewSchema.parse(one));
    // The alarm may already have run; run it until nothing is owed.
    await settle();
    const read = await asAdmin({ kind: "read" });
    const after = adminDeckViewSchema.parse(await read.json());
    expect({
      before: adminDeckViewSchema.parse(await before.json()),
      asked: views.map(({ deck }) => deck),
      events: events.map(({ action, actor }) => ({
        action,
        by: actor.type === "staff" ? actor.userId : actor.type,
      })),
      after: { ...after, heldBack: after.heldBack?.reasons },
    }).toStrictEqual({
      before: { making: null, madeAt: null, deck: null, heldBack: null },
      asked: [null, null],
      events: [{ action: "onboarding.opportunity_deck.asked", by: staffEmail }],
      after: {
        making: null,
        madeAt: null,
        deck: null,
        heldBack: ["no_kickoff"],
      },
    });
  });

  it("hands the deck over only when it is read, on record each time; a make and a look at where it stands hold none", async () => {
    // Made from what a deck would be made from now.
    const sources = await deckSourcesFor(env, staffEmail);
    await runInDurableObject(onboardingStore(env), (_instance, state) => {
      state.storage.kv.put("opportunity_deck", deckFixture);
      state.storage.kv.put("opportunity_deck_sources", sources);
      // One owed already: a make changes nothing.
      state.storage.kv.put("opportunity_deck_owed", {
        email: staffEmail,
        since: "2026-01-05T09:00:00.000Z",
        mark: 0,
        started: null,
      });
    });
    const held: boolean[] = [];
    const answer = async (kind: AdminDeckAsk["kind"]): Promise<void> => {
      const response = await asAdmin({ kind });
      held.push(adminDeckViewSchema.parse(await response.json()).deck !== null);
    };
    const events = await auditedDuring(async () => {
      await answer("make");
      await answer("status");
      await answer("read");
    });
    await runInDurableObject(onboardingStore(env), (_instance, state) => {
      state.storage.kv.delete("opportunity_deck_owed");
    });
    expect({
      held,
      read: events
        .filter(({ action }) => action === "admin.opportunity_deck.read")
        .map(({ actor }) =>
          actor.type === "staff" ? actor.userId : actor.type
        ),
    }).toStrictEqual({ held: [false, false, true], read: [staffEmail] });
  });
});
