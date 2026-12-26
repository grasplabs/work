import {
  aiStatusReportPath,
  aiStatusReportPurpose,
  aiStatusReportSchema,
} from "@grasp-os/shared/ai-status-report";
import { hkdfHmacKey } from "@grasp-os/shared/client-secrets";
import { toHex } from "@grasp-os/shared/encoding";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { recordResponse } from "../src/model-usage.ts";
import { voiceModels } from "../src/model-voice.ts";
import { platformAi } from "../src/platform-ai.ts";
import { platformSpeech } from "../src/speech.ts";
import { mockIdp } from "./idp.ts";
import {
  answeringProvider,
  connectModels,
  keyChanger,
} from "./model-provider.ts";
import { routed, signedInApi } from "./sign-in.ts";
import { adminCallSecret } from "./test-env.ts";

// The organization's AI, for the admin: which providers it connected and
// how their calls last fared, from real calls through the gateway, and
// never a key. The ways it can fail, tried first: anyone but the admin
// reading it (unsigned, signed with another key or for another purpose,
// sent long ago, no request at all), and an answer that carries a key or
// its mask. And what Grasp's own features cost on its keys this month and
// last, from the ledger's charges for real calls through the gateway,
// where a call on the organization's own key never counts. The providers
// are faked behind connect's fetch (test/ai-providers-fake.ts).

const idp = mockIdp();

/** `body`'s signature as the admin makes it, for `purpose`. */
const signatureOf = async (
  body: string,
  secret = adminCallSecret(),
  purpose = aiStatusReportPurpose
): Promise<string> => {
  const key = await hkdfHmacKey(secret, purpose, ["sign"]);
  return toHex(
    new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))
    )
  );
};

/** Asks core for its AI's status through the router, signed with `signature`. */
const ask = async (
  body: string,
  signature: string | null,
  method = "POST"
): Promise<Response> => {
  const headers = new Headers({ "content-type": "application/json" });
  if (signature !== null) {
    headers.set(platformUpdateSignatureHeader, signature);
  }
  return await routed(aiStatusReportPath, {
    method,
    headers,
    ...(method === "POST" ? { body } : {}),
  });
};

/** What a line of `characters` costs at Eleven v4's $0.08 a thousand: 80 micros each. */
const lineMicros = (characters: number): number => characters * 80;

/** What Voxtral costs for `seconds`, at $0.60 an hour, in micros. */
const heardMicros = (seconds: number): number =>
  Math.round(((seconds * 0.6) / 3600) * 1e6);

/** The UTC month `monthsBack` before this one, such as `2026-09`. */
const monthBack = (monthsBack: number): string => {
  const now = new Date();
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsBack, 1)
  )
    .toISOString()
    .slice(0, 7);
};

/** Core's env with its model calls counted in `month`. */
const inMonth = (month: string): Env => ({
  ...env,
  SPEND_MONTH: month,
});

/** A person no other test uses. */
const newPerson = () =>
  ({ type: "person", userId: `person-${crypto.randomUUID()}` }) as const;

/** One of Stephen's lines said in `month`, on Grasp's key: what it cost, in micros. */
const said = async (month: string): Promise<number> => {
  const text = `Hello there, ${crypto.randomUUID().slice(0, 4)}.`;
  await platformSpeech(inMonth(month), {
    purpose: "onboarding.speech",
    trigger: newPerson(),
    work: { onboarding: true },
  }).speak({ text, voice: platformAi.speech.voice, language: "en" });
  return lineMicros(text.length);
};

/** `seconds` heard live in `month`, on Grasp's key. */
const heard = async (month: string, seconds: number): Promise<void> => {
  const listening = await voiceModels(inMonth(month)).listen({
    model: "mistral/voxtral-mini-transcribe-realtime-3",
    seconds,
    openMs: 60_000,
    purpose: "chat.dictation",
    trigger: newPerson(),
    work: { platform: "dictation" },
  });
  await listening.heard(seconds, "answered");
};

/**
 * A PDF converted in `month` on Grasp's key, as a release that still
 * converted documents recorded it: its usage row stays, named
 * `conversion`. What it cost, in micros.
 */
const convertedBefore = async (month: string): Promise<number> => {
  const cost = 0.0125;
  await recordResponse(
    inMonth(month),
    {
      at: Date.now(),
      entry: {
        actor: newPerson(),
        action: "model.call",
        detail: { purpose: "upload.conversion" },
      },
      spend: { trigger: newPerson() },
      usage: {
        id: `request-${crypto.randomUUID()}`,
        model: "openai/gpt-5.4-mini",
        purpose: "upload.conversion",
        credential: "platform",
        feature: "conversion",
        inputTokens: 2000,
        outputTokens: 100,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        cost,
        estimated: false,
      },
    },
    { awaited: true }
  );
  return Math.round(cost * 1_000_000);
};

const bodyAt = (sentAt = new Date().toISOString()) =>
  JSON.stringify({ sentAt });

/** What core answers the admin's signed request, as its raw text. */
const reportText = async (): Promise<string> => {
  const body = bodyAt();
  const response = await ask(body, await signatureOf(body));
  expect(response.status).toBe(200);
  return await response.text();
};

/** The organization's providers as the report has them. */
const organizationOf = async () => {
  const { providers } = aiStatusReportSchema.parse(
    JSON.parse(await reportText())
  );
  return providers;
};

describe("the organization's AI, for the admin", () => {
  it("answers none before a provider is connected, then each connected one, its default's first, with how its real calls last fared, and never a key", async () => {
    for (const saved of await env.CONNECT.aiProviderKeys({
      scope: "organization",
    })) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time
      await env.CONNECT.removeAiProviderKey(
        { scope: "organization" },
        saved.id,
        keyChanger
      );
    }
    // A call on Grasp's own key says nothing of the organization's AI. In a
    // month the report doesn't show, so it isn't among what the others sum.
    await said(monthBack(2));
    const none = await organizationOf();

    const key = `test-status-key-${crypto.randomUUID()}`;
    await connectModels(key, [
      "mistral/mistral-large-latest",
      "anthropic/claude-sonnet-4-5",
    ]);
    const unused = await organizationOf();

    // One call that works, then one the provider fails: as the gateway
    // noted them, by the organization's key.
    let fail = false;
    await answeringProvider(
      () =>
        fail ? undefined : { text: "OK", inputTokens: 10, outputTokens: 1 },
      { models: ["mistral/mistral-large-latest"] }
    );
    const { api } = await signedInApi(idp, "admin");
    const listed = await api.aiProviders.list();
    const mistralKey = listed.providers.find(
      ({ provider }) => provider === "mistral"
    )?.id;
    if (mistralKey === undefined) {
      throw new Error("Expected mistral key");
    }
    const before = Date.now();
    await api.aiProviders.test(mistralKey);
    const working = await organizationOf();
    fail = true;
    await api.aiProviders.test(mistralKey);
    const failing = await organizationOf();
    const text = await reportText();

    const [worked] = working;
    const [failed] = failing;
    const unread = {
      kind: "organization",
      lastOkAt: null,
      lastFailedAt: null,
      lastFailure: null,
      failingClass: null,
      failingSince: null,
    };

    expect({
      none,
      unused,
      worked: {
        since: (worked?.lastOkAt ?? 0) >= before,
        failed: worked?.lastFailedAt,
      },
      failed: {
        provider: failed?.provider,
        after:
          (failed?.lastFailedAt ?? 0) >=
          (worked?.lastOkAt ?? Number.POSITIVE_INFINITY),
        how: typeof failed?.lastFailure,
        // Failing since that failure, the first after the call that worked.
        since: failed?.failingSince === failed?.lastFailedAt,
      },
      // Neither the key nor any part of its mask.
      keyShown: text.includes(key.slice(-4)) || text.includes("…"),
    }).toStrictEqual({
      none: [],
      unused: [
        { provider: "mistral", ...unread },
        { provider: "anthropic", ...unread },
      ],
      worked: { since: true, failed: null },
      failed: { provider: "mistral", after: true, how: "string", since: true },
      keyShown: false,
    });
  });

  it("sums what Grasp's own features cost on its keys this month and last, by feature and model, old conversion rows included, never a call on the organization's key", async () => {
    const thisMonth = monthBack(0);
    const lastMonth = monthBack(1);
    // On the organization's own key: never Grasp's cost.
    await connectModels(`test-spend-key-${crypto.randomUUID()}`, [
      "mistral/mistral-large-latest",
    ]);
    await answeringProvider(
      () => ({ text: "OK", inputTokens: 1000, outputTokens: 10 }),
      { models: ["mistral/mistral-large-latest"] }
    );
    const { api } = await signedInApi(idp, "admin");
    const listed = await api.aiProviders.list();
    const mistralKey = listed.providers.find(
      ({ provider }) => provider === "mistral"
    )?.id;
    if (mistralKey === undefined) {
      throw new Error("Expected mistral key");
    }
    await api.aiProviders.test(mistralKey);

    const convertedCost = await convertedBefore(thisMonth);
    const spoken = (await said(thisMonth)) + (await said(thisMonth));
    await heard(thisMonth, 30);
    const spokenBefore = await said(lastMonth);

    const { platformSpend } = aiStatusReportSchema.parse(
      JSON.parse(await reportText())
    );
    // This release always reports it; an earlier one's report may not.
    if (platformSpend === undefined) {
      throw new Error("The report has no platform spend");
    }

    expect({
      thisMonth: {
        period: platformSpend.thisMonth.period,
        rows: platformSpend.thisMonth.rows.toSorted((one, other) =>
          String(one.feature).localeCompare(String(other.feature))
        ),
      },
      lastMonth: platformSpend.lastMonth,
    }).toStrictEqual({
      thisMonth: {
        period: thisMonth,
        rows: [
          {
            feature: "conversion",
            model: "openai/gpt-5.4-mini",
            micros: convertedCost,
          },
          {
            feature: "speech",
            model: "elevenlabs/eleven_v4",
            micros: spoken,
          },
          {
            feature: "transcription",
            model: "mistral/voxtral-mini-transcribe-realtime-3",
            micros: heardMicros(30),
          },
        ],
      },
      lastMonth: {
        period: lastMonth,
        rows: [
          {
            feature: "speech",
            model: "elevenlabs/eleven_v4",
            micros: spokenBefore,
          },
        ],
      },
    });
  });

  it("refuses anyone but the admin: unsigned, signed otherwise or for another purpose, sent long ago, or no request at all", async () => {
    const fresh = bodyAt();
    const old = bodyAt(new Date(Date.now() - 10 * 60 * 1000).toISOString());
    const [
      otherSecretSignature,
      otherKeySignature,
      oldSignature,
      emptySignature,
      freshSignature,
    ] = await Promise.all([
      signatureOf(fresh, "another-secret"),
      signatureOf(fresh, adminCallSecret(), "grasp-os another report key"),
      signatureOf(old),
      signatureOf("{}"),
      signatureOf(fresh),
    ]);
    const statuses = await Promise.all([
      ask(fresh, null),
      ask(fresh, otherSecretSignature),
      // A key derived for another purpose reads nothing here.
      ask(fresh, otherKeySignature),
      ask(old, oldSignature),
      ask("{}", emptySignature),
      ask(fresh, freshSignature, "GET"),
    ]);

    expect(statuses.map(({ status }) => status)).toStrictEqual([
      401, 401, 401, 403, 403, 404,
    ]);
  });
});
