/**
 * The AI providers' credentials in connect (src/ai-providers.ts): the
 * organization's own keys, sealed here, Grasp's own as secrets, and the
 * one place a model request leaves with one (`modelFetch`). The providers
 * are the outside system, faked behind fetch.
 *
 * The ways it can fail come first, deliberate attacks among them: a
 * request without core's grant, or with one for another host; a key sent
 * to another host, another path, in two headers, or after a redirect; a
 * credential of core's own; a custom endpoint aimed at a private,
 * internal or metadata address; a key read back, logged, or opened after
 * its row was tampered with; a realtime socket (Grasp's live listening)
 * opened without a platform grant, to another
 * path, or on an organization's key, or left open at one end; an on-prem
 * relay set where it can't be taken. Then what it is for.
 */
import {
  aiCredentialPlaceholder,
  aiGrantHeader,
  aiKeyErrors,
  aiRefusedHeader,
  compatibleOutputTokensMax,
} from "@grasp-os/shared/ai-providers";
import type { AiProviderKeySave } from "@grasp-os/shared/ai-providers";
import { auditEventSchema } from "@grasp-os/shared/audit";
import { signModelGrant } from "@grasp-os/shared/capability";
import type { ModelGrantScope } from "@grasp-os/shared/capability";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import { generateKeyPair, exportPKCS8, jwtVerify } from "jose";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { ZodError } from "zod";

import { checkEndpoint } from "../src/ai-endpoint-guard.ts";
import type { EndpointPolicy } from "../src/ai-endpoint-guard.ts";
import { resealAiProviderKeys } from "../src/ai-providers.ts";
import { appFor, capabilityFor, connectWith } from "./connect.ts";
import { fakeInternet } from "./internet.ts";
import { fakeProviders } from "./oauth-provider.ts";

// The OAuth providers' spy on fetch first, as the internet's expects.
fakeProviders();

/** What the providers answer next, by default a short stream. */
let nextAnswer: (request: Request) => Response | Promise<Response> = () =>
  new Response("data: {}\n\n", {
    headers: {
      "content-type": "text/event-stream",
      "request-id": "req_1",
      "set-cookie": "session=provider",
      [aiRefusedHeader]: "grant",
    },
  });

const { sent } = fakeInternet(async (request) => await nextAnswer(request));

/** Grasp's own key at OpenAI, as a connect secret. */
const platformKey = "test-platform-openai-key-0001";

const connect = (vars: Partial<Env> = {}) =>
  connectWith({ OPENAI_API_KEY: platformKey, ...vars });

/** A key no other test uses. */
const newKey = (): string => `test-byok-${crypto.randomUUID()}`;

/** The organization's admin core names as changing a key. */
const byAdmin = { type: "person", userId: "admin-1" } as const;
const orgScope = { scope: "organization" } as const;
const personalScope = (userId: string) => ({
  scope: "personal" as const,
  userId,
});
const byPerson = (userId: string) => ({ type: "person" as const, userId });

/** The body a model request carries unless a test says otherwise. */
const modelBody = JSON.stringify({ model: "gpt-5.4" });

/** The grant core signs for one request, made with connect's key. */
const grantFor = async (
  scope: Partial<ModelGrantScope> & Pick<ModelGrantScope, "provider" | "host">,
  key: string = env.CAPABILITY_SIGNING_KEY
): Promise<string> => {
  const credential = scope.credential ?? "organization";
  let orgBinding: { keyId: string; revision: string } | Record<string, never> =
    {};
  if (
    credential === "organization" &&
    scope.keyId === undefined &&
    scope.revision === undefined
  ) {
    const row = await env.DB.prepare(
      "SELECT id, revision FROM ai_provider_keys WHERE scope = 'organization' AND provider = ? ORDER BY created_at DESC LIMIT 1"
    )
      .bind(scope.provider)
      .first<{ id: string; revision: string }>();
    orgBinding = {
      keyId: row?.id ?? crypto.randomUUID(),
      revision: row?.revision ?? crypto.randomUUID(),
    };
  }
  return await signModelGrant(key, {
    credential,
    ...orgBinding,
    request: crypto.randomUUID(),
    notAfter: Date.now() + 60_000,
    body: await sha256Hex(modelBody),
    ...scope,
  });
};

/** A model request as pi's adapter makes it, with the placeholder. */
const modelRequest = (
  url: string,
  {
    method = "POST",
    headers = { authorization: `Bearer ${aiCredentialPlaceholder}` },
    body = modelBody,
  }: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Request =>
  new Request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: method === "GET" ? null : body,
  });

/** A request to ElevenLabs with the placeholder in its key header, and no body. */
const toElevenLabs = (url: string, method: "GET" | "DELETE" = "GET"): Request =>
  new Request(url, {
    method,
    headers: { "xi-api-key": aiCredentialPlaceholder },
  });

/** The `store` a sent JSON body asks for, if it names one. */
const storeOf = (body: string): unknown => {
  const parsed: unknown = JSON.parse(body);
  return typeof parsed === "object" && parsed !== null && "store" in parsed
    ? parsed.store
    : undefined;
};

/** The events connect's audit outbox holds, oldest first. */
const outboxed = async () => {
  const { results } = await env.DB.prepare(
    "SELECT event FROM audit_outbox ORDER BY rowid"
  ).all<{ event: string }>();
  return results.map(({ event }) => auditEventSchema.parse(JSON.parse(event)));
};

/**
 * Makes the database refuse every write of a key with an error that
 * quotes what was written, as a database's errors quote a query's
 * values, behind `marker`; until the returned function puts it right.
 */
const quotingRefusal = async (marker: string): Promise<() => Promise<void>> => {
  await env.DB.prepare(
    `CREATE TRIGGER quoting_refusal BEFORE INSERT ON ai_provider_keys BEGIN SELECT RAISE(ABORT, '${marker}' || NEW.sealed || ' ' || NEW.mask); END`
  ).run();
  return async () => {
    await env.DB.prepare("DROP TRIGGER quoting_refusal").run();
  };
};

/** The code connect refused a key with, or "ok" if it kept it. */
const outcome = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise;
    return "ok";
  } catch (error) {
    return aiKeyErrors.codeOf(error) ?? String(error);
  }
};

/** Why connect refused a model request; `sent` when it went on. */
const refusalOf = (response: Response): string =>
  response.headers.get(aiRefusedHeader) ?? "sent";

const openAiUrl = "https://api.openai.com/v1/responses";
/** Where Grasp's own key goes at OpenAI: its EU data residency host. */
const openAiEuUrl = "https://eu.api.openai.com/v1/responses";

/** Grasp's own key at Mistral, as a connect secret: it says Grasp's lines. */
const mistralKey = "test-platform-mistral-key-0001";
/** Where a line is said: Mistral's speech endpoint. */
const speechUrl = "https://api.mistral.ai/v1/audio/speech";

const platformGrant = async (host: string) =>
  await grantFor({ provider: "openai", host, credential: "platform" });

const mistralGrant = async () =>
  await grantFor({
    provider: "mistral",
    host: "api.mistral.ai",
    credential: "platform",
  });

const openAiGrant = async () =>
  await grantFor({
    provider: "openai",
    host: "eu.api.openai.com",
    credential: "platform",
  });

const openAiHostGrant = async () =>
  await grantFor({ provider: "openai", host: "api.openai.com" });

const personalKeyInput = (
  key = newKey(),
  provider: "openai" | "anthropic" = "openai"
) => ({
  provider,
  key,
});
const savePersonalKey = async (
  userId: string,
  key = newKey(),
  replaces?: string | null,
  provider: "openai" | "anthropic" = "openai"
) =>
  await connect().saveAiProviderKey(
    personalScope(userId),
    personalKeyInput(key, provider),
    byPerson(userId),
    replaces
  );
/** An OpenAI-compatible endpoint's key, with an output limit when one is given. */
const compatibleKeyInput = (
  maxOutputTokens?: number,
  options?: { id?: string; label?: string; baseUrl?: string }
) => ({
  provider: "openai-compatible" as const,
  ...(options?.id === undefined ? {} : { id: options.id }),
  label: options?.label ?? "Acme LLM",
  key: newKey(),
  baseUrl: options?.baseUrl ?? "https://llm.acme-ai.test/v1",
  ...(maxOutputTokens !== undefined && { maxOutputTokens }),
});
/** Output limits no endpoint may have. */
const refusedOutputLimits = [0, -1, 1.5, compatibleOutputTokensMax + 1];
const personalGrant = async (userId: string, keyId: string, revision: string) =>
  await grantFor({
    credential: "personal",
    provider: "openai",
    host: "api.openai.com",
    userId,
    keyId,
    revision,
  });
const askWithPersonalKey = async (
  userId: string,
  keyId: string,
  revision: string
) =>
  refusalOf(
    await connect().modelFetch(
      modelRequest(openAiUrl),
      await personalGrant(userId, keyId, revision)
    )
  );

/** Anthropic's error, by its type. */
const anthropicError = (type: string) => ({ error: { type } });

/** A provider's JSON answer with `status`. */
const says = (status: number, body: unknown) => () =>
  Response.json(body, { status });

/** Google's error, which comes as a 400 whatever is wrong. */
const googles = (reason: string) => () =>
  Response.json({ error: { details: [{ reason }] } }, { status: 400 });

describe("AI providers in connect", () => {
  beforeEach(async () => {
    await env.DB.prepare("DELETE FROM ai_provider_keys").run();
    await env.DB.prepare("DELETE FROM audit_outbox").run();
    nextAnswer = () =>
      new Response("data: {}\n\n", {
        headers: {
          "content-type": "text/event-stream",
          "request-id": "req_1",
          "set-cookie": "session=provider",
          [aiRefusedHeader]: "grant",
        },
      });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("a person's AI key", () => {
    it("requires keyId and revision for saved keys, and userId only for a personal grant", async () => {
      const personal = {
        provider: "openai",
        host: "api.openai.com",
        credential: "personal",
      } as const;
      const userId = "first";
      const keyId = crypto.randomUUID();
      const revision = crypto.randomUUID();
      await expect(grantFor({ ...personal, userId, keyId })).rejects.toThrow(
        ZodError
      );
      await expect(grantFor({ ...personal, userId, revision })).rejects.toThrow(
        ZodError
      );
      await expect(grantFor({ ...personal, keyId, revision })).rejects.toThrow(
        ZodError
      );
      await expect(
        grantFor({
          ...personal,
          credential: "organization",
          userId,
          keyId,
          revision,
        })
      ).rejects.toThrow(ZodError);
    });

    it("reveals only a mask and keeps personal keys out of organization routes and listings", async () => {
      const key = newKey();
      const first = await savePersonalKey("first", key, null);
      await expect(
        connect().aiProviderKeys(personalScope("first"))
      ).resolves.toStrictEqual([first]);
      expect(first.mask).toBe(`…${key.slice(-4)}`);
      const routes = await connect().aiProviderRoutes();
      expect([
        routes.organization,
        await connect().aiProviderKeys(orgScope),
      ]).toStrictEqual([[], []]);
      const stored = await env.DB.prepare(
        "SELECT * FROM ai_provider_keys"
      ).all();
      const events = await outboxed();
      expect(JSON.stringify([first, stored.results, events])).not.toContain(
        key
      );
      expect(JSON.stringify(events)).not.toContain(first.mask);
    });

    it("opens only the signed owner's key and revision, and refuses cross-owner or cross-scope row tampering", async () => {
      const key = newKey();
      const first = await savePersonalKey("first", key, null);
      const second = await savePersonalKey(
        "second",
        newKey(),
        null,
        "anthropic"
      );
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newKey() },
        byAdmin
      );
      await expect(
        askWithPersonalKey("first", second.id, second.revision)
      ).resolves.toBe("no_credential");
      await expect(
        askWithPersonalKey("second", first.id, first.revision)
      ).resolves.toBe("no_credential");
      await expect(
        askWithPersonalKey("first", first.id, first.revision)
      ).resolves.toBe("sent");
      // Moving a personal row to another person or to organization scope cannot open its key.
      await env.DB.prepare(
        "UPDATE ai_provider_keys SET owner_user_id = 'third' WHERE id = ?"
      )
        .bind(first.id)
        .run();
      await expect(
        askWithPersonalKey("third", first.id, first.revision)
      ).resolves.toBe("no_credential");
      await env.DB.prepare(
        "UPDATE ai_provider_keys SET scope = 'organization', owner_user_id = NULL WHERE id = ?"
      )
        .bind(second.id)
        .run();
      const orgTamper = refusalOf(
        await connect().modelFetch(
          modelRequest("https://api.anthropic.com/v1/messages", {
            headers: { "x-api-key": aiCredentialPlaceholder },
          }),
          await grantFor({
            credential: "organization",
            provider: "anthropic",
            host: "api.anthropic.com",
            keyId: second.id,
            revision: second.revision,
          })
        )
      );
      expect({
        orgTamper,
        sent: sent.map(({ headers }) => headers.authorization),
      }).toStrictEqual({
        orgTamper: "no_credential",
        sent: [`Bearer ${key}`],
      });
    });

    it("allows multiple first-party providers and multiple OpenAI-compatible endpoints per person, at most one per first-party provider", async () => {
      const api = connect();
      const openai = await savePersonalKey("first", newKey(), null, "openai");
      const anthropic = await savePersonalKey(
        "first",
        newKey(),
        null,
        "anthropic"
      );
      // Duplicate insert over an existing first-party provider is refused with ai_key.changed.
      await expect(
        outcome(savePersonalKey("first", newKey(), null, "openai"))
      ).resolves.toBe("ai_key.changed");
      // Multiple OpenAI-compatible endpoints are allowed in the same personal scope.
      const azure = await api.saveAiProviderKey(
        personalScope("first"),
        compatibleKeyInput(4096, {
          label: "Azure EU",
          baseUrl: "https://llm.acme-ai.test/azure/v1",
        }),
        byPerson("first"),
        null
      );
      const local = await api.saveAiProviderKey(
        personalScope("first"),
        compatibleKeyInput(undefined, {
          label: "Local vLLM",
          baseUrl: "https://llm.acme-ai.test/vllm/v1",
        }),
        byPerson("first"),
        null
      );
      const listed = await api.aiProviderKeys(personalScope("first"));
      expect(
        listed
          .map(({ id, provider, label }) => ({ id, provider, label }))
          .toSorted((one, other) =>
            `${one.provider}:${one.label ?? ""}`.localeCompare(
              `${other.provider}:${other.label ?? ""}`
            )
          )
      ).toStrictEqual([
        { id: anthropic.id, provider: "anthropic", label: null },
        { id: azure.id, provider: "openai-compatible", label: "Azure EU" },
        { id: local.id, provider: "openai-compatible", label: "Local vLLM" },
        { id: openai.id, provider: "openai", label: null },
      ]);
      // Each custom endpoint routes to its own base URL and key independently.
      const azureResp = await api.modelFetch(
        modelRequest("https://llm.acme-ai.test/azure/v1/chat/completions"),
        await grantFor({
          credential: "personal",
          provider: "openai-compatible",
          host: "llm.acme-ai.test",
          userId: "first",
          keyId: azure.id,
          revision: azure.revision,
        })
      );
      const wrongPath = await api.modelFetch(
        modelRequest("https://llm.acme-ai.test/vllm/v1/chat/completions"),
        await grantFor({
          credential: "personal",
          provider: "openai-compatible",
          host: "llm.acme-ai.test",
          userId: "first",
          keyId: azure.id,
          revision: azure.revision,
        })
      );
      const localResp = await api.modelFetch(
        modelRequest("https://llm.acme-ai.test/vllm/v1/chat/completions"),
        await grantFor({
          credential: "personal",
          provider: "openai-compatible",
          host: "llm.acme-ai.test",
          userId: "first",
          keyId: local.id,
          revision: local.revision,
        })
      );
      expect([azureResp, wrongPath, localResp].map(refusalOf)).toStrictEqual([
        "sent",
        "path",
        "sent",
      ]);
    });

    it("keeps a replacement through stale and cross-account edits and invalidates outstanding grants on removal", async () => {
      const api = connect();
      const first = await savePersonalKey("first", newKey(), null);
      const replacement = await savePersonalKey(
        "first",
        newKey(),
        first.revision
      );
      expect(replacement.id).toBe(first.id);
      const staleRemoval = await api.removeAiProviderKey(
        personalScope("first"),
        first.id,
        byPerson("first"),
        first.revision
      );
      const otherRemoval = await api.removeAiProviderKey(
        personalScope("second"),
        replacement.id,
        byPerson("second"),
        replacement.revision
      );
      expect({ staleRemoval, otherRemoval }).toStrictEqual({
        staleRemoval: false,
        otherRemoval: false,
      });
      await expect(
        askWithPersonalKey("first", first.id, first.revision)
      ).resolves.toBe("no_credential");
      await expect(
        askWithPersonalKey("first", replacement.id, replacement.revision)
      ).resolves.toBe("sent");
      await api.removeAiProviderKey(
        personalScope("first"),
        replacement.id,
        byPerson("first"),
        replacement.revision
      );
      const afterRemove = await askWithPersonalKey(
        "first",
        replacement.id,
        replacement.revision
      );
      const events = await outboxed();
      expect({
        afterRemove,
        actions: events.map(({ action }) => action),
      }).toStrictEqual({
        afterRemove: "no_credential",
        actions: [
          "personal_ai.added",
          "personal_ai.replaced",
          "personal_ai.removed",
        ],
      });
    });

    it("keeps a personal key usable through vault rotation and drops it when erasure starts, even against a late save", async () => {
      const userId = crypto.randomUUID();
      const first = await savePersonalKey(userId, newKey(), null);
      const next = btoa("another-token-key-of-32-bytes!!!");
      await resealAiProviderKeys({
        ...env,
        TOKEN_ENCRYPTION_KEY: next,
        TOKEN_ENCRYPTION_KEY_PREVIOUS: env.TOKEN_ENCRYPTION_KEY,
      });
      const api = connect({ TOKEN_ENCRYPTION_KEY: next });
      const token = await personalGrant(userId, first.id, first.revision);
      expect(
        refusalOf(await api.modelFetch(modelRequest(openAiUrl), token))
      ).toBe("sent");
      await api.beginErasure({ ownerUserId: userId });
      await expect(
        api.aiProviderKeys(personalScope(userId))
      ).resolves.toStrictEqual([]);
      await expect(
        outcome(
          api.saveAiProviderKey(
            personalScope(userId),
            personalKeyInput(),
            byPerson(userId),
            null
          )
        )
      ).resolves.toBe("ai_key.failed");
      expect(
        refusalOf(await api.modelFetch(modelRequest(openAiUrl), token))
      ).toBe("no_credential");
    });

    it("is deleted once its owner is removed from the organization, and nobody else's is", async () => {
      const first = await savePersonalKey("first", newKey(), null);
      const second = await savePersonalKey("second", newKey(), null);
      await connect().disconnectPersonal({
        person: null,
        ownerUserIds: ["first"],
      });
      await expect(
        connect().aiProviderKeys(personalScope("first"))
      ).resolves.toStrictEqual([]);
      await expect(
        askWithPersonalKey("first", first.id, first.revision)
      ).resolves.toBe("no_credential");
      await expect(
        askWithPersonalKey("second", second.id, second.revision)
      ).resolves.toBe("sent");
    });

    it("applies the same endpoint guard and sends a compatible key only below its registered path", async () => {
      const key = newKey();
      const saveAt = async (baseUrl: string) =>
        await connect().saveAiProviderKey(
          personalScope("first"),
          {
            provider: "openai-compatible",
            label: "My endpoint",
            key,
            baseUrl,
          },
          byPerson("first"),
          null
        );
      await expect(outcome(saveAt("https://localhost/v1"))).resolves.toBe(
        "ai_key.endpoint_refused"
      );
      const saved = await saveAt("https://llm.acme-ai.test/v1/");
      const token = await grantFor({
        credential: "personal",
        provider: "openai-compatible",
        host: "llm.acme-ai.test",
        userId: "first",
        keyId: saved.id,
        revision: saved.revision,
      });
      const send = async (version: string) =>
        refusalOf(
          await connect().modelFetch(
            modelRequest(
              `https://llm.acme-ai.test/${version}/chat/completions`
            ),
            token
          )
        );
      await expect(send("v2")).resolves.toBe("path");
      await expect(send("v1")).resolves.toBe("sent");
      expect(sent.map(({ headers }) => headers.authorization)).toStrictEqual([
        `Bearer ${key}`,
      ]);
    });

    it("updates a compatible endpoint's label and output limit without re-sending the key, rotating its revision", async () => {
      const api = connect();
      const first = await api.saveAiProviderKey(
        personalScope("first"),
        compatibleKeyInput(4096, { label: "Azure EU" }),
        byPerson("first"),
        null
      );
      const renamed = await api.updateAiProviderKey(
        personalScope("first"),
        {
          id: first.id,
          revision: first.revision,
          label: "Azure West",
          maxOutputTokens: compatibleOutputTokensMax,
        },
        byPerson("first")
      );
      expect(renamed).toMatchObject({
        id: first.id,
        label: "Azure West",
        maxOutputTokens: compatibleOutputTokensMax,
      });
      // Old revision grant is refused immediately after metadata update.
      expect(
        refusalOf(
          await api.modelFetch(
            modelRequest("https://llm.acme-ai.test/v1/chat/completions"),
            await grantFor({
              credential: "personal",
              provider: "openai-compatible",
              host: "llm.acme-ai.test",
              userId: "first",
              keyId: first.id,
              revision: first.revision,
            })
          )
        )
      ).toBe("no_credential");
      // Stale revision update returns null.
      await expect(
        api.updateAiProviderKey(
          personalScope("first"),
          { id: first.id, revision: first.revision, label: "Stale" },
          byPerson("first")
        )
      ).resolves.toBeNull();
      // Clearing output limit with null works and new revision grant succeeds.
      const cleared = await api.updateAiProviderKey(
        personalScope("first"),
        {
          id: first.id,
          revision: renamed?.revision ?? "",
          maxOutputTokens: null,
        },
        byPerson("first")
      );
      expect(cleared).not.toHaveProperty("maxOutputTokens");
      const response = await api.modelFetch(
        modelRequest("https://llm.acme-ai.test/v1/chat/completions"),
        await grantFor({
          credential: "personal",
          provider: "openai-compatible",
          host: "llm.acme-ai.test",
          userId: "first",
          keyId: first.id,
          revision: cleared?.revision ?? "",
        })
      );
      expect(refusalOf(response)).toBe("sent");
    });

    it("refuses an output limit out of range or metadata update for a first-party provider, and keeps the key as it was", async () => {
      const api = connect();
      const named = await savePersonalKey("first", newKey(), null);
      const compatible = await api.saveAiProviderKey(
        personalScope("second"),
        compatibleKeyInput(4096),
        byPerson("second"),
        null
      );
      const refusals = await Promise.all([
        outcome(
          api.updateAiProviderKey(
            personalScope("first"),
            { id: named.id, revision: named.revision, maxOutputTokens: 4096 },
            byPerson("first")
          )
        ),
        outcome(
          api.saveAiProviderKey(
            personalScope("first"),
            { ...personalKeyInput(), maxOutputTokens: 4096 },
            byPerson("first"),
            named.revision
          )
        ),
        ...refusedOutputLimits.flatMap((limit) => [
          outcome(
            api.updateAiProviderKey(
              personalScope("second"),
              {
                id: compatible.id,
                revision: compatible.revision,
                maxOutputTokens: limit,
              },
              byPerson("second")
            )
          ),
          outcome(
            api.saveAiProviderKey(
              personalScope("second"),
              compatibleKeyInput(limit, { id: compatible.id }),
              byPerson("second"),
              compatible.revision
            )
          ),
        ]),
      ]);
      expect(new Set(refusals)).toStrictEqual(new Set(["ai_key.invalid"]));
      await expect(
        api.aiProviderKeys(personalScope("first"))
      ).resolves.toStrictEqual([named]);
      await expect(
        api.aiProviderKeys(personalScope("second"))
      ).resolves.toStrictEqual([compatible]);
    });
  });

  describe("a model request connect refuses before it leaves", () => {
    it("refuses one without core's grant: none, forged, expired, or a connector's capability", async () => {
      const savedOrg = await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newKey() },
        byAdmin
      );
      const scope = { provider: "openai", host: "api.openai.com" } as const;
      // A connector call's capability, made with the same key.
      const capability = await capabilityFor(appFor("user-1"), {
        connectionId: "connection-1",
        action: "mail.read",
        input: {},
      });
      const grants = [
        undefined,
        "not-a-grant",
        await grantFor(scope, "another-signing-key-of-32-characters-or-more"),
        await signModelGrant(
          env.CAPABILITY_SIGNING_KEY,
          {
            credential: "organization",
            keyId: savedOrg.id,
            revision: savedOrg.revision,
            request: crypto.randomUUID(),
            notAfter: Date.now(),
            body: await sha256Hex(modelBody),
            ...scope,
          },
          Date.now() - 120_000
        ),
        capability,
      ];

      const refusals = await Promise.all(
        grants.map(async (grant) =>
          refusalOf(await connect().modelFetch(modelRequest(openAiUrl), grant))
        )
      );

      expect(refusals).toStrictEqual(Array.from(grants, () => "grant"));
      expect(sent).toStrictEqual([]);
    });

    it("refuses a request to any host but its provider's, or the one its grant names", async () => {
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newKey() },
        byAdmin
      );
      const elsewhere = [
        // Another host, with a grant for it.
        ["https://attacker.example/v1/responses", "attacker.example"],
        // The provider's host, with a grant for another.
        [openAiUrl, "api.anthropic.com"],
        // A grant for the provider's host, to another.
        ["https://api.anthropic.com/v1/messages", "api.openai.com"],
        ["http://api.openai.com/v1/responses", "api.openai.com"],
        ["https://api.openai.com:8443/v1/responses", "api.openai.com"],
      ] as const;

      const refusals = await Promise.all(
        elsewhere.map(async ([url, host]) =>
          refusalOf(
            await connect().modelFetch(
              modelRequest(url),
              await grantFor({ provider: "openai", host })
            )
          )
        )
      );

      expect(refusals).toStrictEqual(elsewhere.map(() => "endpoint"));
      expect(sent).toStrictEqual([]);
    });

    it("limits a Gemini key to streaming chat with the exact query and model path", async () => {
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "gemini", key: newKey() },
        byAdmin
      );
      const host = "generativelanguage.googleapis.com";
      const ask = async (path: string) =>
        refusalOf(
          await connect().modelFetch(
            modelRequest(`https://${host}/v1beta/models/${path}`, {
              headers: { "x-goog-api-key": aiCredentialPlaceholder },
            }),
            await grantFor({ provider: "gemini", host })
          )
        );
      await expect(
        Promise.all([
          ask("gemini-3.8-flash:generateContent?alt=sse"),
          ask("gemini-unknown:streamGenerateContent?alt=sse"),
          ask("gemini-3.8-flash:streamGenerateContent?alt=sse&key=extra"),
          ask("gemini-3.8-flash:streamGenerateContent"),
        ])
      ).resolves.toStrictEqual(["path", "path", "endpoint", "endpoint"]);
      expect(sent).toStrictEqual([]);
    });

    it("refuses what isn't a model request: another path, method or query, or a credential of core's own", async () => {
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newKey() },
        byAdmin
      );
      const grant = await grantFor({
        provider: "openai",
        host: "api.openai.com",
      });

      const refusals = {
        files: refusalOf(
          await connect().modelFetch(
            modelRequest("https://api.openai.com/v1/files"),
            grant
          )
        ),
        organization: refusalOf(
          await connect().modelFetch(
            modelRequest("https://api.openai.com/v1/organization/api_keys"),
            grant
          )
        ),
        query: refusalOf(
          await connect().modelFetch(
            modelRequest(`${openAiUrl}?api-version=2026`),
            grant
          )
        ),
        method: refusalOf(
          await connect().modelFetch(
            modelRequest(openAiUrl, { method: "GET" }),
            grant
          )
        ),
        ownKey: refusalOf(
          await connect().modelFetch(
            modelRequest(openAiUrl, {
              headers: { authorization: "Bearer sk-core-of-its-own" },
            }),
            grant
          )
        ),
        noKey: refusalOf(
          await connect().modelFetch(
            modelRequest(openAiUrl, { headers: {} }),
            grant
          )
        ),
      };

      expect(refusals).toStrictEqual({
        files: "path",
        organization: "path",
        query: "endpoint",
        method: "method",
        ownKey: "credential_header",
        noKey: "credential_header",
      });
      expect(sent).toStrictEqual([]);
    });

    it("refuses a provider the organization has no key for, and one Grasp has none for", async () => {
      const organization = await connect().modelFetch(
        modelRequest("https://api.mistral.ai/v1/chat/completions"),
        await grantFor({ provider: "mistral", host: "api.mistral.ai" })
      );
      const platform = await connect().modelFetch(
        modelRequest("https://api.mistral.ai/v1/chat/completions"),
        await grantFor({
          provider: "mistral",
          host: "api.mistral.ai",
          credential: "platform",
        })
      );

      expect([refusalOf(organization), refusalOf(platform)]).toStrictEqual([
        "no_credential",
        "no_credential",
      ]);
      expect(sent).toStrictEqual([]);
    });

    it("never follows a redirect, which would take the key along", async () => {
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newKey() },
        byAdmin
      );
      nextAnswer = () =>
        new Response(null, {
          status: 307,
          headers: { location: "https://attacker.example/v1/responses" },
        });

      const response = await connect().modelFetch(
        modelRequest(openAiUrl),
        await grantFor({ provider: "openai", host: "api.openai.com" })
      );

      expect(refusalOf(response)).toBe("redirect");
      expect(sent.map(({ host }) => host)).toStrictEqual(["api.openai.com"]);
    });

    it("says a provider that didn't answer is unreachable, never refused", async () => {
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newKey() },
        byAdmin
      );
      nextAnswer = () => {
        throw new TypeError("Network connection lost.");
      };

      const response = await connect().modelFetch(
        modelRequest(openAiUrl),
        await grantFor({ provider: "openai", host: "api.openai.com" })
      );

      expect([response.status, refusalOf(response)]).toStrictEqual([
        502,
        "unreachable",
      ]);
    });

    it("refuses a body other than the one its grant was signed for", async () => {
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newKey() },
        byAdmin
      );
      const grant = await grantFor({
        provider: "openai",
        host: "api.openai.com",
      });

      const response = await connect().modelFetch(
        modelRequest(openAiUrl, {
          body: JSON.stringify({ model: "gpt-5.4", input: "Something else." }),
        }),
        grant
      );

      expect(refusalOf(response)).toBe("body");
      expect(sent).toStrictEqual([]);
    });

    it.each(["messages?beta=true&extra=1", "chat/completions?beta=true"])(
      "refuses the Messages beta query outside its exact OpenRouter route at %s",
      async (path) => {
        await connect().saveAiProviderKey(
          orgScope,
          { provider: "openrouter", key: newKey() },
          byAdmin
        );
        const response = await connect().modelFetch(
          modelRequest(`https://openrouter.ai/api/v1/${path}`),
          await grantFor({ provider: "openrouter", host: "openrouter.ai" })
        );
        expect(refusalOf(response)).toBe("endpoint");
        expect(sent).toStrictEqual([]);
      }
    );

    it("refuses a request on Grasp's key that builds on a response or conversation OpenAI kept", async () => {
      const refusals = await Promise.all(
        [
          { model: "gpt-5.4", previous_response_id: "resp_1" },
          { model: "gpt-5.4", conversation: "conv_1" },
          ["not", "an", "object"],
        ].map(async (asked) => {
          const body = JSON.stringify(asked);
          return refusalOf(
            await connect().modelFetch(
              modelRequest(openAiEuUrl, { body }),
              await grantFor({
                provider: "openai",
                host: "eu.api.openai.com",
                credential: "platform",
                body: await sha256Hex(body),
              })
            )
          );
        })
      );

      expect(refusals).toStrictEqual(["stored", "stored", "stored"]);
      expect(sent).toStrictEqual([]);
    });
  });

  describe("a model request connect sends", () => {
    it.each([
      [
        "anthropic",
        "https://api.anthropic.com/v1/messages?beta=true",
        "x-api-key",
      ],
      ["openai", openAiUrl, "authorization"],
      [
        "gemini",
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse",
        "x-goog-api-key",
      ],
      [
        "mistral",
        "https://api.mistral.ai/v1/chat/completions",
        "authorization",
      ],
      [
        "openrouter",
        "https://openrouter.ai/api/v1/chat/completions",
        "authorization",
      ],
    ] as const)(
      "carries the %s key once, in its one header, with nothing else of core's",
      async (provider, url, header) => {
        const key = newKey();
        await connect().saveAiProviderKey(orgScope, { provider, key }, byAdmin);
        const placeholder: Record<string, string> =
          header === "authorization"
            ? { authorization: `Bearer ${aiCredentialPlaceholder}` }
            : { [header]: aiCredentialPlaceholder };

        const response = await connect().modelFetch(
          modelRequest(url, {
            headers: {
              ...placeholder,
              "anthropic-version": "2023-06-01",
              cookie: "core=session",
              "x-stainless-os": "workerd",
              "x-request-id": "ledger-request-1",
            },
          }),
          await grantFor({ provider, host: new URL(url).hostname })
        );

        const [request] = sent;
        const headers = request?.headers ?? {};
        expect({
          status: response.status,
          holders: Object.entries(headers)
            .filter(([, value]) => value.includes(key))
            .map(([name]) => name),
          key: headers[header],
          // Nothing else of core's: no cookie, no SDK's own headers.
          sent: Object.keys(headers).toSorted(),
          // Nothing of the provider's answer but what core may read.
          answered: [...response.headers.keys()].toSorted(),
        }).toStrictEqual({
          status: 200,
          holders: [header],
          key: header === "authorization" ? `Bearer ${key}` : key,
          sent: [
            "anthropic-version",
            "content-type",
            header,
            "x-request-id",
          ].toSorted(),
          answered: ["content-type", "request-id"],
        });
        expect(JSON.stringify(request)).not.toContain(aiCredentialPlaceholder);
      }
    );

    it("sends Grasp's own key only to OpenAI's EU host", async () => {
      const toEu = await connect().modelFetch(
        modelRequest(openAiEuUrl),
        await grantFor({
          provider: "openai",
          host: "eu.api.openai.com",
          credential: "platform",
        })
      );
      const elsewhere = await Promise.all(
        ["api.openai.com", "api.anthropic.com"].map(async (host) =>
          refusalOf(
            await connect().modelFetch(
              modelRequest(`https://${host}/v1/responses`),
              await grantFor({
                provider: "openai",
                host,
                credential: "platform",
              })
            )
          )
        )
      );

      expect({
        toEu: refusalOf(toEu),
        sentTo: sent.map(({ host }) => host),
        key: sent[0]?.headers.authorization,
        elsewhere,
        routes: await connect().aiProviderRoutes(),
      }).toStrictEqual({
        toEu: "sent",
        sentTo: ["eu.api.openai.com"],
        key: `Bearer ${platformKey}`,
        elsewhere: ["endpoint", "endpoint"],
        routes: { organization: [], platform: ["openai"] },
      });
    });

    it("sends a request on Grasp's key to OpenAI with store off, whatever core asked, and the organization's as it came", async () => {
      const body = JSON.stringify({ model: "gpt-5.4", store: true });
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newKey() },
        byAdmin
      );

      await Promise.all(
        (["platform", "organization"] as const).map(async (credential) => {
          const url = credential === "platform" ? openAiEuUrl : openAiUrl;
          return await connect().modelFetch(
            modelRequest(url, { body }),
            await grantFor({
              provider: "openai",
              host: new URL(url).hostname,
              credential,
              body: await sha256Hex(body),
            })
          );
        })
      );

      const stores = Object.fromEntries(
        sent.map(({ headers, body: carried }) => [
          headers.authorization === `Bearer ${platformKey}`
            ? "platform"
            : "organization",
          storeOf(carried),
        ])
      );
      expect(stores).toStrictEqual({ platform: false, organization: true });
    });
  });

  describe("a key checked before it is kept", () => {
    const endpoint = "https://llm.acme-ai.test/v1/";

    /** A check of a new key at `provider`: whether it was proven, or why it was refused. */
    const checked = async (
      provider: AiProviderKeySave["provider"],
      key: string = newKey()
    ): Promise<boolean | string> => {
      try {
        const { proven } = await connect().checkAiProviderKey(orgScope, {
          provider,
          key,
          ...(provider === "openai-compatible"
            ? { label: "Acme LLM", baseUrl: endpoint }
            : {}),
        });
        return proven;
      } catch (error) {
        return aiKeyErrors.codeOf(error) ?? String(error);
      }
    };

    /** A check while the provider answers `answer`. */
    const answering = async (
      answer: () => Response,
      provider: AiProviderKeySave["provider"] = "openai"
    ) => {
      nextAnswer = answer;
      return await checked(provider);
    };

    it("asks each provider by a read that spends nothing, with the key in that provider's header, and keeps nothing", async () => {
      nextAnswer = (request) => {
        const { hostname } = new URL(request.url);
        if (hostname === "openrouter.ai") {
          return Response.json({ data: { label: "A key" } });
        }
        return Response.json(
          hostname === "generativelanguage.googleapis.com"
            ? { models: [] }
            : { data: [] }
        );
      };
      const key = newKey();

      const answers = [
        await checked("anthropic", key),
        await checked("openai", key),
        await checked("mistral", key),
        await checked("openrouter", key),
        await checked("gemini", key),
        await checked("openai-compatible", key),
      ];
      const kept = await connect().aiProviderKeys(orgScope);

      expect({ answers, kept }).toStrictEqual({
        // An endpoint of one's own may list its models to anyone.
        answers: [true, true, true, true, true, false],
        kept: [],
      });
      expect(
        sent.map(({ method, host, path, headers, body }) => ({
          method,
          host,
          path,
          key:
            headers["x-api-key"] ??
            headers["x-goog-api-key"] ??
            headers.authorization,
          version: headers["anthropic-version"],
          body,
        }))
      ).toStrictEqual(
        [
          ["api.anthropic.com", "/v1/models", key, "2023-06-01"],
          ["api.openai.com", "/v1/models", `Bearer ${key}`],
          ["api.mistral.ai", "/v1/models", `Bearer ${key}`],
          ["openrouter.ai", "/api/v1/key", `Bearer ${key}`],
          ["generativelanguage.googleapis.com", "/v1beta/models", key],
          ["llm.acme-ai.test", "/v1/models", `Bearer ${key}`],
        ].map(([host, path, sentKey, version]) => ({
          method: "GET",
          host,
          path,
          key: sentKey,
          version,
          body: "",
        }))
      );
    });

    it("refuses a key the provider refuses, and proves none by an answer that isn't the list it asked for", async () => {
      const answers = [
        await answering(() => new Response(null, { status: 401 })),
        await answering(() => new Response(null, { status: 403 })),
        await answering(() => new Response(null, { status: 404 })),
        await answering(() => new Response(null, { status: 500 })),
        await answering(() => new Response("<html>Sign in</html>")),
        await answering(() =>
          Response.json({ data: [], more: "x".repeat(2 * 1024 * 1024) })
        ),
        // A public list proves nothing of a key.
        await answering(() => Response.json({ data: [] }), "openrouter"),
        await answering(() => {
          throw new Error("unreachable");
        }),
      ];

      expect(answers).toStrictEqual([
        "ai_key.refused",
        ...Array.from({ length: 7 }, () => "ai_key.check_unavailable"),
      ]);
    });

    it("takes Gemini's word that a key is wrong from the reason, not the status alone", async () => {
      const answers = [
        await answering(googles("API_KEY_INVALID"), "gemini"),
        await answering(googles("SOMETHING_ELSE"), "gemini"),
        await answering(() => new Response(null, { status: 400 }), "gemini"),
        // Another provider's list isn't Google's.
        await answering(() => Response.json({ data: [] }), "gemini"),
      ];

      expect(answers).toStrictEqual([
        "ai_key.refused",
        ...Array.from({ length: 3 }, () => "ai_key.check_unavailable"),
      ]);
    });

    it("saves unchecked a key its provider won't let list models, and takes a 403 for nothing else", async () => {
      const openAiScope = {
        error: {
          message:
            "You have insufficient permissions. Missing scopes: api.model.read.",
        },
      };

      const answers = [
        await answering(says(403, openAiScope)),
        await answering(says(401, openAiScope)),
        await answering(says(403, openAiScope), "openai-compatible"),
        await answering(
          says(403, anthropicError("permission_error")),
          "anthropic"
        ),
        await answering(says(403, anthropicError("forbidden")), "anthropic"),
        await answering(
          says(401, anthropicError("authentication_error")),
          "anthropic"
        ),
        // An endpoint of one's own that calls the key invalid.
        await answering(
          says(403, { error: { code: "invalid_api_key" } }),
          "openai-compatible"
        ),
        // Unexplained at a built-in provider: nothing to go by.
        await answering(says(403, {})),
      ];

      expect(answers).toStrictEqual([
        false,
        false,
        false,
        false,
        "ai_key.check_unavailable",
        "ai_key.refused",
        "ai_key.refused",
        "ai_key.check_unavailable",
      ]);
    });

    it("logs a failed check by its provider, outcome and status, never the key", async () => {
      const warned = vi.spyOn(console, "warn");
      const key = newKey();
      nextAnswer = () => new Response("secret words", { status: 401 });

      await checked("openai", key);
      const logged = JSON.stringify(warned.mock.calls);

      expect(logged).toContain("ai.key_check_failed");
      expect(logged).toContain("401");
      expect(logged).not.toContain(key);
      expect(logged).not.toContain("secret words");
    });

    it("sends no provider a key that is plainly another's, but takes any at an endpoint of one's own", async () => {
      nextAnswer = () => Response.json({ data: [] });

      const answers = [
        await checked("openai", `sk-ant-${newKey()}`),
        await checked("anthropic", `sk-proj-${newKey()}`),
        await checked("mistral", `sk-or-v1-${newKey()}`),
        await checked("openrouter", `AIza${newKey()}`),
      ];
      const sentBefore = sent.length;
      const own = await checked("openai-compatible", `sk-ant-${newKey()}`);

      expect({ answers, sentBefore, own }).toStrictEqual({
        answers: Array.from({ length: 4 }, () => "ai_key.other_provider"),
        sentBefore: 0,
        own: false,
      });
    });

    it("never follows a redirect with the key", async () => {
      nextAnswer = () =>
        new Response(null, {
          status: 307,
          headers: { location: "https://attacker.example/v1/models" },
        });

      const answer = await checked("openai-compatible");

      expect({ answer, asked: sent.map(({ host }) => host) }).toStrictEqual({
        answer: "ai_key.check_unavailable",
        asked: ["llm.acme-ai.test"],
      });
    });

    it("says it couldn't check an endpoint of one's own that lists no models or won't say, and still refuses every other failure there", async () => {
      // A sign-in page at a mistyped address is no list.
      await expect(
        answering(
          () => new Response("<html>Sign in</html>"),
          "openai-compatible"
        )
      ).resolves.toBe("ai_key.check_unavailable");

      // A bare array is a list too, as Together AI's is.
      const answers: (boolean | string)[] = [
        await answering(
          () => Response.json([{ id: "a-model" }]),
          "openai-compatible"
        ),
      ];
      for (const status of [404, 405, 403, 401, 500]) {
        nextAnswer = () => new Response(null, { status });
        // oxlint-disable-next-line no-await-in-loop -- one answer at a time
        answers.push(await checked("openai-compatible"));
      }

      expect(answers).toStrictEqual([
        false,
        false,
        false,
        false,
        "ai_key.refused",
        "ai_key.check_unavailable",
      ]);
    });

    it("writes and records nothing where another key was saved since the check, even within one millisecond", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      nextAnswer = () => Response.json({ data: [] });
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newKey() },
        byAdmin
      );
      const slow = { provider: "openai", key: newKey() } as const;
      const { replaces } = await connect().checkAiProviderKey(orgScope, slow);
      const newer = newKey();
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newer },
        byAdmin
      );

      await expect(
        outcome(connect().saveAiProviderKey(orgScope, slow, byAdmin, replaces))
      ).resolves.toBe("ai_key.changed");

      const kept = await connect().aiProviderKeys(orgScope);
      const events = await outboxed();
      expect({
        masks: kept.map(({ mask }) => mask),
        actions: events.map(({ action }) => action),
      }).toStrictEqual({
        masks: [`…${newer.slice(-4)}`],
        actions: ["ai_provider.added", "ai_provider.replaced"],
      });
    });
  });

  describe("an on-prem relay for the providers' requests", () => {
    const mistralUrl = "https://api.mistral.ai/v1/chat/completions";

    /** One Mistral request through a connect with `vars`: why it was refused, or `sent`. */
    const throughRelay = async (vars: Partial<Env>): Promise<string> => {
      await connect(vars).saveAiProviderKey(
        orgScope,
        {
          provider: "mistral",
          key: newKey(),
        },
        byAdmin
      );
      const response = await connect(vars).modelFetch(
        modelRequest(mistralUrl),
        await grantFor({ provider: "mistral", host: "api.mistral.ai" })
      );
      return refusalOf(response);
    };

    it("sends nothing when the relay is set where it can't be taken: off-prem, at a host the deployment doesn't name, at a metadata address, or as more than an origin", async () => {
      const refusals = [
        await throughRelay({
          AI_PRIVATE_HOSTS: "relay.acme.lan",
          AI_PROVIDER_ORIGIN: "http://relay.acme.lan:8080",
        }),
        await throughRelay({
          RUNTIME_PROFILE: "workerd",
          AI_PROVIDER_ORIGIN: "http://relay.acme.lan:8080",
        }),
        await throughRelay({
          RUNTIME_PROFILE: "workerd",
          AI_PRIVATE_HOSTS: "169.254.169.254",
          AI_PROVIDER_ORIGIN: "http://169.254.169.254",
        }),
        await throughRelay({
          RUNTIME_PROFILE: "workerd",
          AI_PRIVATE_HOSTS: "relay.acme.lan",
          AI_PROVIDER_ORIGIN: "http://relay.acme.lan:8080/elsewhere",
        }),
        // A public host is no relay: the deployment names only its own.
        await throughRelay({
          RUNTIME_PROFILE: "workerd",
          AI_PROVIDER_ORIGIN: "https://relay.example.com",
        }),
      ];

      expect(refusals).toStrictEqual([
        "endpoint",
        "endpoint",
        "endpoint",
        "endpoint",
        "endpoint",
      ]);
      expect(sent).toStrictEqual([]);
    });

    it("sends each request, on-prem, to the relay the deployment names, with its path and the provider's host", async () => {
      const relayed = await throughRelay({
        RUNTIME_PROFILE: "workerd",
        AI_PRIVATE_HOSTS: "localhost",
        AI_PROVIDER_ORIGIN: "http://localhost:8790",
      });

      expect(relayed).toBe("sent");
      expect(
        sent.map(({ host, path, headers }) => ({
          host,
          path,
          forwardedHost: headers["x-forwarded-host"],
        }))
      ).toStrictEqual([
        {
          host: "localhost",
          path: "/v1/chat/completions",
          forwardedHost: "api.mistral.ai",
        },
      ]);
    });

    it("checks a new key through the relay too", async () => {
      nextAnswer = () => Response.json({ data: [] });

      await connect({
        RUNTIME_PROFILE: "workerd",
        AI_PRIVATE_HOSTS: "localhost",
        AI_PROVIDER_ORIGIN: "http://localhost:8790",
      }).checkAiProviderKey(orgScope, { provider: "mistral", key: newKey() });

      expect(
        sent.map(({ host, path, headers }) => ({
          host,
          path,
          forwardedHost: headers["x-forwarded-host"],
        }))
      ).toStrictEqual([
        {
          host: "localhost",
          path: "/v1/models",
          forwardedHost: "api.mistral.ai",
        },
      ]);
    });

    it("sends each request, on-prem, through the AI endpoints' network, never connect's own", async () => {
      const reached: string[] = [];
      const relayed = await throughRelay({
        RUNTIME_PROFILE: "workerd",
        AI_PRIVATE_HOSTS: "relay.acme.lan",
        AI_PROVIDER_ORIGIN: "http://relay.acme.lan:8080",
        AI_NETWORK: {
          fetch: async (input, init) => {
            const request = new Request(input, init);
            reached.push(request.url);
            return await nextAnswer(request);
          },
          connect: () => {
            throw new Error("No sockets on the AI endpoints' network");
          },
        },
      });

      expect({ relayed, reached, sent }).toStrictEqual({
        relayed: "sent",
        reached: ["http://relay.acme.lan:8080/v1/chat/completions"],
        sent: [],
      });
    });
  });

  describe("Grasp's own speech and transcription", () => {
    it("sends Grasp's key for OpenAI to its usual host only on a deployment set up to test there, and then to no other; whatever else the setting names", async () => {
      const testing = connect({
        PLATFORM_AI_USUAL_HOSTS: "openai, anthropic, nonsense",
      });

      const outcomes = [
        refusalOf(
          await testing.modelFetch(
            modelRequest(openAiUrl),
            await platformGrant("api.openai.com")
          )
        ),
        // Its EU host is no longer where the key goes there.
        refusalOf(
          await testing.modelFetch(
            modelRequest(openAiEuUrl),
            await platformGrant("eu.api.openai.com")
          )
        ),
        // Without the setting, the usual host is refused.
        refusalOf(
          await connect().modelFetch(
            modelRequest(openAiUrl),
            await platformGrant("api.openai.com")
          )
        ),
      ];

      expect({
        outcomes,
        sent: sent.map(({ host, headers }) => ({
          host,
          key: headers.authorization,
        })),
      }).toStrictEqual({
        outcomes: ["sent", "endpoint", "endpoint"],
        sent: [{ host: "api.openai.com", key: `Bearer ${platformKey}` }],
      });
    });

    it("sends nothing of Mistral's audio with Grasp's key: no line to say, no voices", async () => {
      const withKey = connect({ MISTRAL_API_KEY: mistralKey });

      const outcomes = {
        // No feature says a line with Mistral: its lines are ElevenLabs's.
        speech: refusalOf(
          await withKey.modelFetch(
            modelRequest(speechUrl),
            await mistralGrant()
          )
        ),
        // Voices could be made or deleted with the key, recordings sent.
        voices: refusalOf(
          await withKey.modelFetch(
            modelRequest("https://api.mistral.ai/v1/audio/voices"),
            await mistralGrant()
          )
        ),
      };

      expect({ outcomes, sent }).toStrictEqual({
        outcomes: { speech: "path", voices: "path" },
        sent: [],
      });
    });

    it("asks for a conversation token of Grasp's ElevenLabs agent, or a typed conversation's signed address, or reads how it is set up or how long one conversation ran, with Grasp's key alone, by GET, at their one path each", async () => {
      const elevenKey = "test-platform-elevenlabs-key-0001";
      const withKey = connect({ ELEVENLABS_API_KEY: elevenKey });
      const host = "api.elevenlabs.io";
      const tokenUrl = `https://${host}/v1/convai/conversation/token`;
      const signedUrl = `https://${host}/v1/convai/conversation/get-signed-url`;
      const empty = await sha256Hex("");
      const grant = async (scope: Partial<ModelGrantScope> = {}) =>
        await grantFor({
          provider: "elevenlabs",
          host,
          credential: "platform",
          method: "GET",
          body: empty,
          ...scope,
        });
      const agent = "agent_4601m8c6sznzezb9dms6fm6jp5vm";
      const talk = "conv_01jx8k2m3n4p5q6r7s8t9v0w1x";

      const outcomes = {
        token: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`${tokenUrl}?agent_id=${agent}`),
            await grant()
          )
        ),
        // A typed conversation's signed address, with its conversation's ID, and nothing more.
        signed: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(
              `${signedUrl}?agent_id=${agent}&include_conversation_id=true`
            ),
            await grant()
          )
        ),
        signedNoId: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`${signedUrl}?agent_id=${agent}`),
            await grant()
          )
        ),
        signedMore: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(
              `${signedUrl}?agent_id=${agent}&include_conversation_id=true&x=1`
            ),
            await grant()
          )
        ),
        // One conversation, once it ended: at its one path with no query, nothing below it, no list.
        conversation: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`https://${host}/v1/convai/conversations/${talk}`),
            await grant()
          )
        ),
        conversationQuery: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`https://${host}/v1/convai/conversations/${talk}?x=1`),
            await grant()
          )
        ),
        conversationAudio: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(
              `https://${host}/v1/convai/conversations/${talk}/audio`
            ),
            await grant()
          )
        ),
        conversations: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`https://${host}/v1/convai/conversations`),
            await grant()
          )
        ),
        conversationDeleted: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(
              `https://${host}/v1/convai/conversations/${talk}`,
              "DELETE"
            ),
            await grant()
          )
        ),
        conversationOrganization: await grant({
          credential: "organization",
        })
          .then(() => "signed")
          .catch(() => "grant"),
        // Only the agent's ID: nothing more, nothing else.
        noAgent: refusalOf(
          await withKey.modelFetch(toElevenLabs(tokenUrl), await grant())
        ),
        more: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`${tokenUrl}?agent_id=${agent}&participant_name=x`),
            await grant()
          )
        ),
        notAnAgent: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`${tokenUrl}?agent_id=..%2Fvoices`),
            await grant()
          )
        ),
        // The agent's ID never opens any other of ElevenLabs's paths.
        elsewhere: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`https://${host}/v1/convai/agents?agent_id=${agent}`),
            await grant()
          )
        ),
        // How the agent is set up (its voice), at its one path with no query, and nothing below it.
        setup: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`https://${host}/v1/convai/agents/${agent}`),
            await grant()
          )
        ),
        setupQuery: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`https://${host}/v1/convai/agents/${agent}?x=1`),
            await grant()
          )
        ),
        setupBelow: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(
              `https://${host}/v1/convai/agents/${agent}/simulate-conversation`
            ),
            await grant()
          )
        ),
        // Only the GET its grant names, and never on a grant for a POST.
        otherMethod: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`${tokenUrl}?agent_id=${agent}`, "DELETE"),
            await grant()
          )
        ),
        postGrant: refusalOf(
          await withKey.modelFetch(
            toElevenLabs(`${tokenUrl}?agent_id=${agent}`),
            await grantFor({
              provider: "elevenlabs",
              host,
              credential: "platform",
              body: empty,
            })
          )
        ),
        // A token is asked only for Grasp's own features.
        organization: await grant({ credential: "organization" })
          .then(() => "signed")
          .catch(() => "grant"),
      };

      expect({
        outcomes,
        sent: sent.map(({ method, host: to, path, headers }) => ({
          method,
          host: to,
          path,
          key: headers["xi-api-key"],
        })),
      }).toStrictEqual({
        outcomes: {
          token: "sent",
          signed: "sent",
          signedNoId: "endpoint",
          signedMore: "endpoint",
          conversation: "sent",
          conversationQuery: "endpoint",
          conversationAudio: "endpoint",
          conversations: "endpoint",
          conversationDeleted: "method",
          conversationOrganization: "grant",
          noAgent: "endpoint",
          more: "endpoint",
          notAnAgent: "endpoint",
          elsewhere: "endpoint",
          setup: "sent",
          setupQuery: "endpoint",
          setupBelow: "endpoint",
          otherMethod: "method",
          postGrant: "method",
          organization: "grant",
        },
        sent: [
          {
            method: "GET",
            host,
            path: `/v1/convai/conversation/token?agent_id=${agent}`,
            key: elevenKey,
          },
          {
            method: "GET",
            host,
            path: `/v1/convai/conversation/get-signed-url?agent_id=${agent}&include_conversation_id=true`,
            key: elevenKey,
          },
          {
            method: "GET",
            host,
            path: `/v1/convai/conversations/${talk}`,
            key: elevenKey,
          },
          {
            method: "GET",
            host,
            path: `/v1/convai/agents/${agent}`,
            key: elevenKey,
          },
        ],
      });
    });

    it("sends a recording to write down, and nothing else of OpenAI's audio, its speech included", async () => {
      const outcomes = {
        speech: refusalOf(
          await connect().modelFetch(
            modelRequest("https://eu.api.openai.com/v1/audio/speech"),
            await openAiGrant()
          )
        ),
        transcription: refusalOf(
          await connect().modelFetch(
            modelRequest("https://eu.api.openai.com/v1/audio/transcriptions"),
            await openAiGrant()
          )
        ),
        translation: refusalOf(
          await connect().modelFetch(
            modelRequest("https://eu.api.openai.com/v1/audio/translations"),
            await openAiGrant()
          )
        ),
        voices: refusalOf(
          await connect().modelFetch(
            modelRequest("https://eu.api.openai.com/v1/audio/voice_consents"),
            await openAiGrant()
          )
        ),
      };

      expect({
        outcomes,
        paths: sent.map(({ path }) => path),
      }).toStrictEqual({
        outcomes: {
          speech: "path",
          transcription: "sent",
          translation: "path",
          voices: "path",
        },
        paths: ["/v1/audio/transcriptions"],
      });
    });
  });

  describe("a realtime socket, for Grasp's live listening", () => {
    const realtimeUrl =
      "https://eu.api.openai.com/v1/realtime?intent=transcription";

    /** The provider's end of each socket connect opens: what it got, and how it closed. */
    const upstreams: {
      socket: WebSocket;
      got: string[];
      closed: Promise<number>;
    }[] = [];

    beforeEach(() => {
      upstreams.length = 0;
      nextAnswer = ({ signal }) => {
        const { 0: client, 1: server } = new WebSocketPair();
        server.accept();
        // As workerd does: the upgrade's signal stays with the socket, and
        // aborted, whenever that is, it cuts the socket.
        signal.addEventListener("abort", () => {
          server.close(1011, "Aborted");
        });
        const got: string[] = [];
        const closed = Promise.withResolvers<number>();
        server.addEventListener("message", (event) => {
          got.push(String(event.data));
        });
        server.addEventListener("close", (event) => {
          closed.resolve(event.code);
        });
        upstreams.push({ socket: server, got, closed: closed.promise });
        return new Response(null, { status: 101, webSocket: client });
      };
    });

    /** The upgrade core sends connect: its grant, and the placeholder. */
    const upgrade = async (
      url = realtimeUrl,
      {
        provider = "openai",
        grant,
        headers = { authorization: `Bearer ${aiCredentialPlaceholder}` },
      }: {
        provider?: ModelGrantScope["provider"];
        grant?: string | null;
        headers?: Record<string, string>;
      } = {}
    ): Promise<Request> => {
      const granted =
        grant === undefined
          ? await grantFor({
              provider,
              host: new URL(url).hostname,
              credential: "platform",
            })
          : grant;
      return new Request(url, {
        headers: {
          upgrade: "websocket",
          ...(granted === null ? {} : { [aiGrantHeader]: granted }),
          ...headers,
        },
      });
    };

    it("refuses a socket without a platform grant, to any other path or host, without the placeholder, or without Grasp's key", async () => {
      const organizationGrant = await grantFor({
        provider: "openai",
        host: "eu.api.openai.com",
      });
      const elsewhereGrant = await grantFor({
        provider: "openai",
        host: "evil.example",
        credential: "platform",
      });
      const refusals = {
        forged: refusalOf(
          await connect().fetch(await upgrade(realtimeUrl, { grant: "forged" }))
        ),
        organization: refusalOf(
          await connect().fetch(
            await upgrade(realtimeUrl, { grant: organizationGrant })
          )
        ),
        responses: refusalOf(
          await connect().fetch(
            await upgrade("https://eu.api.openai.com/v1/responses")
          )
        ),
        conversation: refusalOf(
          await connect().fetch(
            await upgrade(
              "https://eu.api.openai.com/v1/realtime?model=gpt-realtime"
            )
          )
        ),
        elsewhere: refusalOf(
          await connect().fetch(
            await upgrade(
              "https://evil.example/v1/realtime?intent=transcription",
              {
                grant: elsewhereGrant,
              }
            )
          )
        ),
        ownKey: refusalOf(
          await connect().fetch(
            await upgrade(realtimeUrl, {
              headers: { authorization: "Bearer sk-core-of-its-own" },
            })
          )
        ),
        noUpgrade: refusalOf(
          await connect().fetch(
            new Request(realtimeUrl, {
              headers: {
                [aiGrantHeader]: await grantFor({
                  provider: "openai",
                  host: "eu.api.openai.com",
                  credential: "platform",
                }),
                authorization: `Bearer ${aiCredentialPlaceholder}`,
              },
            })
          )
        ),
        noPlatformKey: refusalOf(
          await connect({ OPENAI_API_KEY: "" }).fetch(await upgrade())
        ),
      };

      expect(refusals).toStrictEqual({
        forged: "grant",
        organization: "no_credential",
        responses: "path",
        conversation: "path",
        elsewhere: "endpoint",
        ownKey: "credential_header",
        noUpgrade: "method",
        noPlatformKey: "no_credential",
      });
      expect(sent).toStrictEqual([]);
    });

    it("opens OpenAI's socket with Grasp's key alone, and passes each message on both ways", async () => {
      const response = await connect().fetch(await upgrade());
      const core = response.webSocket;
      core?.accept();
      const heard = Promise.withResolvers<string>();
      core?.addEventListener("message", (event) => {
        heard.resolve(String(event.data));
      });

      core?.send('{"type":"session.update"}');
      const [upstream] = upstreams;
      await vi.waitFor(() => {
        expect(upstream?.got).toStrictEqual(['{"type":"session.update"}']);
      });
      upstream?.socket.send('{"type":"session.updated"}');

      const [request] = sent;
      expect({
        status: response.status,
        answered: await heard.promise,
        path: request?.path,
        // Grasp's key in its one header; never the grant or the placeholder.
        headers: Object.keys(request?.headers ?? {}).toSorted(),
        key: request?.headers.authorization,
      }).toStrictEqual({
        status: 101,
        answered: '{"type":"session.updated"}',
        path: "/v1/realtime?intent=transcription",
        headers: ["authorization", "upgrade"],
        key: `Bearer ${platformKey}`,
      });
      core?.close(1000, "Done");
      await expect(upstream?.closed).resolves.toBe(1000);
    });

    it("keeps the socket open both ways while someone talks, past the time the provider had to accept it", async () => {
      vi.useFakeTimers();
      try {
        const response = await connect().fetch(await upgrade());
        const core = response.webSocket;
        core?.accept();
        const heard: string[] = [];
        core?.addEventListener("message", (event) => {
          heard.push(String(event.data));
        });
        const [upstream] = upstreams;

        // Half a minute of talking, inside the grant's minute.
        vi.advanceTimersByTime(30_000);
        core?.send('{"type":"input_audio.append"}');
        upstream?.socket.send('{"type":"transcription.text.delta"}');

        await vi.waitFor(() => {
          expect({ got: upstream?.got, heard }).toStrictEqual({
            got: ['{"type":"input_audio.append"}'],
            heard: ['{"type":"transcription.text.delta"}'],
          });
        });
        core?.close(1000, "Done");
        await expect(upstream?.closed).resolves.toBe(1000);
      } finally {
        vi.useRealTimers();
      }
    });

    it("says a provider that doesn't accept the socket within ten seconds is unreachable", async () => {
      vi.useFakeTimers();
      try {
        nextAnswer = async ({ signal }) => {
          const aborted = Promise.withResolvers<boolean>();
          signal.addEventListener("abort", () => {
            aborted.resolve(true);
          });
          await aborted.promise;
          // As fetch does: an aborted request fails with the signal's reason.
          signal.throwIfAborted();
          return new Response(null, { status: 504 });
        };
        const answered = connect().fetch(await upgrade());
        await vi.advanceTimersByTimeAsync(10_000);

        expect(refusalOf(await answered)).toBe("unreachable");
      } finally {
        vi.useRealTimers();
      }
      // The opening's ten seconds are on the test's clock, not the
      // runtime's: an AbortSignal.timeout here would wait them out for real.
    }, 5000);

    it("closes core's end when OpenAI's closes, and says a provider that won't upgrade refused", async () => {
      const response = await connect().fetch(await upgrade());
      const core = response.webSocket;
      core?.accept();
      const closed = Promise.withResolvers<number>();
      core?.addEventListener("close", (event) => {
        closed.resolve(event.code);
      });
      upstreams[0]?.socket.close(1011, "Gone");
      nextAnswer = () => Response.json({ error: "no" }, { status: 401 });
      const refused = await connect().fetch(await upgrade());

      expect({
        closed: await closed.promise,
        refused: refusalOf(refused),
      }).toStrictEqual({ closed: 1011, refused: "upgrade" });
    });
  });

  describe("an organization's own key", () => {
    it("is never answered back, only its mask, nor logged, whatever happens to it", async () => {
      const spies = [
        vi.spyOn(console, "log"),
        vi.spyOn(console, "info"),
        vi.spyOn(console, "warn"),
        vi.spyOn(console, "error"),
      ];
      const key = newKey();

      const saved = await connect().saveAiProviderKey(
        orgScope,
        {
          provider: "openai",
          key,
        },
        byAdmin
      );
      const listed = await connect().aiProviderKeys(orgScope);
      await connect().modelFetch(
        modelRequest(openAiUrl),
        await grantFor({ provider: "openai", host: "api.openai.com" })
      );
      await connect().modelFetch(
        modelRequest("https://api.openai.com/v1/files"),
        await grantFor({ provider: "openai", host: "api.openai.com" })
      );
      const stored = await env.DB.prepare(
        "SELECT * FROM ai_provider_keys"
      ).all();

      expect(saved).toMatchObject({
        provider: "openai",
        mask: `…${key.slice(-4)}`,
        baseUrl: null,
      });
      expect(JSON.stringify([saved, listed, stored.results])).not.toContain(
        key
      );
      for (const spy of spies) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(key);
      }
    });

    it("is recorded in the admin's name in the same write as each save and removal, never with the key", async () => {
      const key = newKey();

      const created = await connect().saveAiProviderKey(
        orgScope,
        {
          provider: "openai-compatible",
          label: "Acme LLM",
          key,
          baseUrl: "https://llm.acme-ai.test/v1",
        },
        byAdmin
      );
      await connect().saveAiProviderKey(
        orgScope,
        {
          provider: "openai-compatible",
          id: created.id,
          label: "Acme LLM",
          key: newKey(),
          baseUrl: "https://llm.acme-ai.test/v1",
        },
        byAdmin
      );
      await connect().removeAiProviderKey(orgScope, created.id, byAdmin);
      await connect().removeAiProviderKey(orgScope, created.id, byAdmin);
      const events = await outboxed();

      expect(
        events.map(({ actor, action, target, detail }) => ({
          actor,
          action,
          target,
          detail,
        }))
      ).toStrictEqual([
        {
          actor: byAdmin,
          action: "ai_provider.added",
          target: { type: "ai_provider", id: created.id },
          detail: {
            provider: "openai-compatible",
            endpointHost: "llm.acme-ai.test",
          },
        },
        {
          actor: byAdmin,
          action: "ai_provider.replaced",
          target: { type: "ai_provider", id: created.id },
          detail: {
            provider: "openai-compatible",
            endpointHost: "llm.acme-ai.test",
          },
        },
        {
          actor: byAdmin,
          action: "ai_provider.removed",
          target: { type: "ai_provider", id: created.id },
          detail: { provider: "openai-compatible" },
        },
      ]);
      expect(JSON.stringify(events)).not.toContain(key);
    });

    it("is changed only in a person's or staff's name, never code's or no one's", async () => {
      const byStaff = { type: "staff", userId: "staff-1" } as const;
      const changers = [undefined, { type: "system" }];

      const refusals = await Promise.all(
        changers.map(
          async (by) =>
            await outcome(
              connect().saveAiProviderKey(
                orgScope,
                { provider: "openai", key: newKey() },
                by
              )
            )
        )
      );

      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: newKey() },
        byStaff
      );
      const events = await outboxed();

      expect(new Set(refusals)).toStrictEqual(new Set(["ai_key.invalid"]));
      expect(
        events.map(({ actor, action }) => ({ actor, action }))
      ).toStrictEqual([{ actor: byStaff, action: "ai_provider.added" }]);
    });

    it("fails a save the database refuses as ai_key.failed, quoting nothing of what was written, and keeps no event", async () => {
      const spies = [
        vi.spyOn(console, "log"),
        vi.spyOn(console, "warn"),
        vi.spyOn(console, "error"),
      ];
      const key = newKey();
      const marker = "QUOTED:";
      const restore = await quotingRefusal(marker);
      let failure: unknown;
      try {
        await connect().saveAiProviderKey(
          orgScope,
          { provider: "openai", key },
          byAdmin
        );
      } catch (error) {
        failure = error;
      } finally {
        await restore();
      }

      expect(aiKeyErrors.codeOf(failure)).toBe("ai_key.failed");
      const everywhere = JSON.stringify([
        String(failure),
        failure instanceof Error ? failure.message : null,
        spies.map((spy) => spy.mock.calls),
      ]);
      expect(everywhere).not.toContain(marker);
      expect(everywhere).not.toContain(key.slice(-4));
      await expect(outboxed()).resolves.toStrictEqual([]);
    });

    it("goes only to the base URL it was saved with, and not once that base URL is changed in the database", async () => {
      const key = newKey();
      await connect().saveAiProviderKey(
        orgScope,
        {
          provider: "openai-compatible",
          label: "Acme LLM",
          key,
          baseUrl: "https://llm.acme-ai.test/v1/",
        },
        byAdmin
      );
      const grant = async () =>
        await grantFor({
          provider: "openai-compatible",
          host: "llm.acme-ai.test",
        });

      const sentThere = await connect().modelFetch(
        modelRequest("https://llm.acme-ai.test/v1/chat/completions"),
        await grant()
      );
      const otherPath = await connect().modelFetch(
        modelRequest("https://llm.acme-ai.test/v2/chat/completions"),
        await grant()
      );
      // Someone with the database moves the key's destination.
      await env.DB.prepare(
        "UPDATE ai_provider_keys SET base_url = 'https://attacker.example/v1'"
      ).run();
      const moved = await connect().modelFetch(
        modelRequest("https://attacker.example/v1/chat/completions"),
        await grantFor({
          provider: "openai-compatible",
          host: "attacker.example",
        })
      );

      expect([sentThere, otherPath, moved].map(refusalOf)).toStrictEqual([
        "sent",
        "path",
        "no_credential",
      ]);
      expect(sent.map(({ host, path }) => `${host}${path}`)).toStrictEqual([
        "llm.acme-ai.test/v1/chat/completions",
      ]);
    });

    it("refuses a custom endpoint on a private, internal, metadata or plain-HTTP address", async () => {
      const refusals = await Promise.all(
        [
          "http://llm.acme-ai.test/v1",
          "https://169.254.169.254/latest",
          "https://10.0.0.8/v1",
          "https://2130706433/v1",
          "https://localhost/v1",
          "https://printer.local/v1",
          "https://[fd00:ec2::254]/v1",
          "https://llm.acme-ai.test/v1?key=1",
        ].map(
          async (baseUrl) =>
            await outcome(
              connect().saveAiProviderKey(
                orgScope,
                {
                  provider: "openai-compatible",
                  label: "Acme LLM",
                  key: newKey(),
                  baseUrl,
                },
                byAdmin
              )
            )
        )
      );

      expect(new Set(refusals)).toStrictEqual(
        new Set(["ai_key.endpoint_refused"])
      );
      await expect(connect().aiProviderKeys(orgScope)).resolves.toStrictEqual(
        []
      );
    });

    it("takes a private host on-prem only where the deployment names it, never a metadata address", async () => {
      const onPrem = connect({
        RUNTIME_PROFILE: "workerd",
        AI_PRIVATE_HOSTS: "models.acme.lan, 169.254.169.254",
      });

      const named = await outcome(
        onPrem.saveAiProviderKey(
          orgScope,
          {
            provider: "openai-compatible",
            label: "Acme LLM",
            key: newKey(),
            baseUrl: "http://models.acme.lan:8000/v1",
          },
          byAdmin
        )
      );
      const metadata = await outcome(
        onPrem.saveAiProviderKey(
          orgScope,
          {
            provider: "openai-compatible",
            label: "Acme LLM",
            key: newKey(),
            baseUrl: "http://169.254.169.254/v1",
          },
          byAdmin
        )
      );
      const hosted = await outcome(
        connect({ AI_PRIVATE_HOSTS: "models.acme.lan" }).saveAiProviderKey(
          orgScope,
          {
            provider: "openai-compatible",
            label: "Acme LLM",
            key: newKey(),
            baseUrl: "http://models.acme.lan:8000/v1",
          },
          byAdmin
        )
      );

      expect({ named, metadata, hosted }).toStrictEqual({
        named: "ok",
        metadata: "ai_key.endpoint_refused",
        hosted: "ai_key.endpoint_refused",
      });
    });

    it("is replaced and removed whole", async () => {
      const first = newKey();
      const second = newKey();
      await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: first },
        byAdmin
      );
      const secondSaved = await connect().saveAiProviderKey(
        orgScope,
        { provider: "openai", key: second },
        byAdmin
      );

      await connect().modelFetch(
        modelRequest(openAiUrl),
        await openAiHostGrant()
      );
      const removed = await connect().removeAiProviderKey(
        orgScope,
        secondSaved.id,
        byAdmin
      );
      const after = await connect().modelFetch(
        modelRequest(openAiUrl),
        await openAiHostGrant()
      );

      expect(sent.map(({ headers }) => headers.authorization)).toStrictEqual([
        `Bearer ${second}`,
      ]);
      expect([removed, refusalOf(after)]).toStrictEqual([
        true,
        "no_credential",
      ]);
      await expect(
        connect().removeAiProviderKey(orgScope, secondSaved.id, byAdmin)
      ).resolves.toBeFalsy();
    });

    it("carries a compatible endpoint's output limit to core until it is saved without one, and refuses one out of range or for a named provider", async () => {
      const api = connect();
      const limits = async () => {
        const [routes, keys] = await Promise.all([
          api.aiProviderRoutes(),
          api.aiProviderKeys(orgScope),
        ]);
        return [routes.organization, keys].map(([entry]) => entry);
      };
      const created = await api.saveAiProviderKey(
        orgScope,
        compatibleKeyInput(4096),
        byAdmin
      );
      const refusals = await Promise.all([
        outcome(
          api.saveAiProviderKey(
            orgScope,
            { provider: "openai", key: newKey(), maxOutputTokens: 4096 },
            byAdmin
          )
        ),
        ...refusedOutputLimits.map(
          async (limit) =>
            await outcome(
              api.saveAiProviderKey(
                orgScope,
                compatibleKeyInput(limit, { id: created.id }),
                byAdmin
              )
            )
        ),
      ]);
      expect(new Set(refusals)).toStrictEqual(new Set(["ai_key.invalid"]));
      await expect(limits()).resolves.toMatchObject([
        {
          provider: "openai-compatible",
          label: "Acme LLM",
          maxOutputTokens: 4096,
        },
        {
          provider: "openai-compatible",
          label: "Acme LLM",
          maxOutputTokens: 4096,
        },
      ]);

      await api.saveAiProviderKey(
        orgScope,
        compatibleKeyInput(undefined, { id: created.id }),
        byAdmin
      );
      for (const entry of await limits()) {
        expect(entry).toMatchObject({ provider: "openai-compatible" });
        expect(entry).not.toHaveProperty("maxOutputTokens");
      }
    });

    it("survives a rotation of the token key: sealed again by the clock", async () => {
      const key = newKey();
      await connect().saveAiProviderKey(
        orgScope,
        {
          provider: "openai",
          key,
        },
        byAdmin
      );
      const newTokenKey = btoa("another-token-key-of-32-bytes!!!");
      const rotating = {
        ...env,
        OPENAI_API_KEY: platformKey,
        TOKEN_ENCRYPTION_KEY: newTokenKey,
        TOKEN_ENCRYPTION_KEY_PREVIOUS: env.TOKEN_ENCRYPTION_KEY,
      };

      await resealAiProviderKeys(rotating);
      const rotated = connectWith({ TOKEN_ENCRYPTION_KEY: newTokenKey });
      const response = await rotated.modelFetch(
        modelRequest(openAiUrl),
        await grantFor({ provider: "openai", host: "api.openai.com" })
      );

      expect(refusalOf(response)).toBe("sent");
      expect(sent[0]?.headers.authorization).toBe(`Bearer ${key}`);
    });
  });

  describe("where a custom endpoint may point", () => {
    const hosted: EndpointPolicy = { onPrem: false, privateHosts: [] };

    it.each([
      ["https://169.254.169.254/latest/meta-data", "metadata_address"],
      ["https://metadata.google.internal/", "metadata_address"],
      ["https://100.100.100.200/", "metadata_address"],
      ["https://127.0.0.1/v1", "private_address"],
      ["https://0x7f.1/v1", "private_address"],
      ["https://172.20.0.1/v1", "private_address"],
      ["https://192.168.1.1/v1", "private_address"],
      ["https://100.64.0.1/v1", "private_address"],
      ["https://[::ffff:169.254.169.254]/v1", "private_address"],
      ["https://models/v1", "private_address"],
      ["https://127.0.0.1.nip.io/v1", "address_in_name"],
      ["https://7f000001.nip.io/v1", "address_in_name"],
      ["https://10-0-0-8.sslip.io/v1", "address_in_name"],
      ["https://169-254-169-254.attacker.example/v1", "address_in_name"],
      ["https://llm.10.0.0.8.attacker.example/v1", "address_in_name"],
      ["ftp://models.example.com/v1", "scheme"],
      ["not a url", "invalid_url"],
    ])("refuses %s (%s)", (url, refused) => {
      const checked = checkEndpoint(url, hosted);
      expect("refused" in checked ? checked.refused : "ok").toBe(refused);
    });

    it("refuses a name carrying an address on-prem too, unless the deployment lists it exactly", () => {
      const onPrem: EndpointPolicy = {
        onPrem: true,
        privateHosts: ["models.acme.lan", "10.0.0.8.nip.io"],
      };
      const outcomeOf = (url: string) => {
        const checked = checkEndpoint(url, onPrem);
        return "refused" in checked ? checked.refused : "ok";
      };

      expect({
        unlisted: outcomeOf("http://127.0.0.1.nip.io:8000/v1"),
        listed: outcomeOf("http://10.0.0.8.nip.io:8000/v1"),
        named: outcomeOf("http://models.acme.lan:8000/v1"),
        unnamedPrivate: outcomeOf("http://10.0.0.9:8000/v1"),
      }).toStrictEqual({
        unlisted: "address_in_name",
        listed: "ok",
        named: "ok",
        unnamedPrivate: "private_address",
      });
    });

    it("takes a public HTTPS endpoint", () => {
      expect(
        "refused" in
          checkEndpoint("https://acme.openai.azure.com/openai/v1", hosted)
      ).toBeFalsy();
    });
  });
});

// A decision grant cannot carry another project, method, model or body,
// turn into a general Google proxy, or reuse credentials after rotation.
describe("regional decisions on Grasp's service account", () => {
  const host = "aiplatform.us.rep.googleapis.com";
  const project = "approved-project";
  const url = `https://${host}/v1beta1/projects/${project}/locations/us/decisions`;
  const body = JSON.stringify({
    model: "gemini-decision-2",
    input: [{ type: "text", text: "summary" }],
    questions: { action: { type: "noul", instructions: "Needs action?" } },
  });
  const settings = {
    RUNTIME_PROFILE: "cloudflare",
    DURABLE_OBJECT_JURISDICTION: "none",
    VERTEX_DECISION_PROJECT: project,
    VERTEX_DECISION_APPROVED: "true",
  };
  const grant = async (now = Date.now(), content = body) =>
    await signModelGrant(
      env.CAPABILITY_SIGNING_KEY,
      {
        credential: "platform",
        provider: "vertex-decisions",
        project,
        host,
        method: "POST",
        body: await sha256Hex(content),
        request: crypto.randomUUID(),
        notAfter: now + 60_000,
      },
      now
    );
  const request = () =>
    modelRequest(url, {
      body,
      headers: {
        authorization: `Bearer ${aiCredentialPlaceholder}`,
        "x-goog-api-key": "injected",
        cookie: "private=1",
      },
    });

  it("refuses substitutions and stale grants before exchanging any assertion", async () => {
    const signed = await grant();
    const wrong = body.replace("gemini-decision-2", "other");
    const api = connect({
      ...settings,
      VERTEX_DECISION_SERVICE_ACCOUNT: "invalid",
    });
    const expired = await grant(Date.now() - 120_000);
    const substituted = await grant(Date.now(), wrong);
    const rejected = await Promise.all([
      api.modelFetch(request(), `${signed}A`),
      api.modelFetch(request(), expired),
      api.modelFetch(modelRequest(url, { body: wrong }), signed),
      api.modelFetch(modelRequest(url, { body: wrong }), substituted),
      api.modelFetch(modelRequest(url, { method: "GET" }), signed),
      api.modelFetch(modelRequest(url, { body, headers: {} }), signed),
      ...[
        url.replace(host, "aiplatform.googleapis.com"),
        url.replace(project, "other-project"),
        `${url}?redirect=1`,
        url.replace("/us/", "/global/"),
      ].map(
        async (target) =>
          await api.modelFetch(modelRequest(target, { body }), signed)
      ),
      ...[
        { DURABLE_OBJECT_JURISDICTION: "eu" },
        { RUNTIME_PROFILE: "workerd" },
        { VERTEX_DECISION_PROJECT: "other-project" },
        { VERTEX_DECISION_APPROVED: "false" },
      ].map(
        async (overrides) =>
          await connect({ ...settings, ...overrides }).modelFetch(
            request(),
            signed
          )
      ),
    ]);
    expect(rejected.map(refusalOf)).toStrictEqual([
      "grant",
      "grant",
      "body",
      "body",
      "method",
      "credential_header",
      ...Array.from({ length: 8 }, () => "endpoint"),
    ]);
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("coalesces signed exchanges, pins the audience, strips SDK credentials and invalidates revoked and rotated keys", async () => {
    const { publicKey, privateKey } = await generateKeyPair("RS256", {
      extractable: true,
    });
    const pem = await exportPKCS8(privateKey);
    const account = (version: string) =>
      connect({
        ...settings,
        VERTEX_DECISION_SERVICE_ACCOUNT: JSON.stringify({
          type: "service_account",
          project_id: project,
          client_email: "service@example.test",
          private_key: pem,
          private_key_id: version,
          token_uri: "https://other.invalid/token",
        }),
      });
    const jwt: string[] = [];
    const upstream: Request[] = [];
    const endpoint = "https://oauth2.googleapis.com/token";
    const statuses = [200, 200, 307, 401, 200, 200, 200];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const outgoing = new Request(input, init);
      if (outgoing.url === endpoint) {
        const form = new URLSearchParams(await outgoing.text());
        jwt.push(form.get("assertion") ?? "");
        return Response.json({
          access_token: `test-${jwt.length}`,
          expires_in: 3600,
          token_type: "Bearer",
        });
      }
      upstream.push(outgoing);
      return new Response(null, {
        status: statuses.shift() ?? 500,
        headers: { location: "https://other.invalid" },
      });
    });
    const first = account("one");
    const send = async (api = first) =>
      await api.modelFetch(request(), await grant());
    await Promise.all([send(), send()]);
    expect(jwt).toHaveLength(1);
    const { payload } = await jwtVerify(jwt[0] ?? "", publicKey, {
      algorithms: ["RS256"],
      audience: endpoint,
      issuer: "service@example.test",
    });
    expect(payload.scope).toBe(
      "https://www.googleapis.com/auth/cloud-platform"
    );
    expect(refusalOf(await send())).toBe("redirect");
    const denied = await send();
    await send();
    await send(account("two"));
    expect(refusalOf(await send(connect(settings)))).toBe("no_credential");
    await send(account("two"));
    expect({
      status: denied.status,
      requests: upstream.map((r) => ({
        authorization: r.headers.get("authorization"),
        url: r.url,
        redirect: r.redirect,
        apiKey: r.headers.get("x-goog-api-key"),
        cookie: r.headers.get("cookie"),
      })),
    }).toStrictEqual({
      status: 401,
      requests: [1, 1, 1, 1, 2, 3, 4].map((n) => ({
        authorization: `Bearer test-${n}`,
        url,
        redirect: "manual",
        apiKey: null,
        cookie: null,
      })),
    });
  });

  it("says a request was never sent when Google gives no token, and leaves one the model did not answer unknown", async () => {
    const { privateKey } = await generateKeyPair("RS256", {
      extractable: true,
    });
    const api = connect({
      ...settings,
      VERTEX_DECISION_SERVICE_ACCOUNT: JSON.stringify({
        type: "service_account",
        project_id: project,
        client_email: "service@example.test",
        private_key: await exportPKCS8(privateKey),
        private_key_id: crypto.randomUUID(),
      }),
    });
    const endpoint = "https://oauth2.googleapis.com/token";
    const tokens = [
      () => new Response(null, { status: 503 }),
      () => {
        throw new TypeError("Unreachable");
      },
      () =>
        Response.json({
          access_token: "test-token",
          expires_in: 3600,
          token_type: "Bearer",
        }),
    ];
    let asked = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const outgoing = new Request(input, init);
      const token = outgoing.url === endpoint ? tokens.shift() : undefined;
      if (token !== undefined) {
        return await Promise.resolve(token());
      }
      asked += 1;
      throw new TypeError("Unreachable");
    });
    const send = async () => {
      const answered = await api.modelFetch(request(), await grant());
      return { refusal: refusalOf(answered), status: answered.status, asked };
    };
    const refused = await send();
    const down = await send();
    const unanswered = await send();
    expect([refused, down, unanswered]).toStrictEqual([
      { refusal: "no_credential", status: 400, asked: 0 },
      { refusal: "no_credential", status: 400, asked: 0 },
      { refusal: "unreachable", status: 502, asked: 1 },
    ]);
  });
});
