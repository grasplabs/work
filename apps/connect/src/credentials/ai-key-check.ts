import { aiKeyErrors } from "@grasp-os/shared/ai-providers";
import type {
  AiProviderId,
  AiProviderKeyCheck,
  AiProviderScope,
  OrganizationProviderId,
} from "@grasp-os/shared/ai-providers";
import { log } from "@grasp-os/shared/log";
import { boundedText } from "@grasp-os/shared/request-body";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  aiRoute,
  headersFor,
  organizationBase,
  sendingOf,
} from "../ai/ai-endpoint-route.ts";
import { aiProviderKeys } from "../db/schema.ts";
import { candidateOf, inScope, parseScope } from "./ai-provider-keys.ts";

// Asks an AI provider about a pasted key before it is saved
// (src/credentials/ai-provider-keys.ts). What could go wrong, and how it is
// closed:
//
// - A wrong or dead key replacing a working one: a pasted key is asked
//   about first (`checkAiProviderKey`), by one read with no prompt, on the
//   route a saved key takes, redirects refused. The provider's body is read
//   only to tell why it refused and is never passed back, stored or logged;
//   the log keeps the provider, the outcome and the status. A key that
//   starts as only another provider's do is refused before it is sent.
//   Where the answer can't prove a key (a custom endpoint, whose list may
//   be public, missing or closed, or a key without permission to list
//   models) it is saved, and said to be saved without a check. A save that
//   follows a check writes only over the key the check found (`replaces`),
//   so a slow check never overwrites a newer key or brings back a removed one.

const modelList = z.object({ data: z.array(z.unknown()) });

/** An endpoint of one's own may list its models bare, as Together AI does. */
const compatibleModelList = z.union([modelList, z.array(z.unknown())]);

const geminiModelList = z.object({ models: z.array(z.unknown()) });

const openRouterKey = z.object({ data: z.object({ label: z.string() }) });

const geminiError = z.object({
  error: z.object({
    details: z.array(z.object({ reason: z.string().optional() })),
  }),
});

/** The read that proves a key, and what its answer must look like. */
const keyChecks = {
  anthropic: { path: "/v1/models", answer: modelList },
  openai: { path: "/v1/models", answer: modelList },
  mistral: { path: "/v1/models", answer: modelList },
  gemini: { path: "/v1beta/models", answer: geminiModelList },
  openrouter: { path: "/api/v1/key", answer: openRouterKey },
} as const;

/** A reply's JSON, read only to tell what it is; none when it is too long. */
const answeredJson = async (response: Response): Promise<unknown> => {
  const body = await boundedText(response.body, 2 * 1024 * 1024);
  if (body === undefined) {
    return undefined;
  }
  const json: unknown = JSON.parse(body);
  return json;
};

const openAiError = z.object({
  error: z.object({ message: z.string() }),
});

const anthropicError = z.object({
  error: z.object({ type: z.string() }),
});

const invalidKeyError = z.object({
  error: z.object({ code: z.literal("invalid_api_key") }),
});

/**
 * Prefixes only one provider's keys start with, as its own documentation
 * shows them.
 */
const keyPrefixes = [
  ["sk-ant-", "anthropic"],
  ["sk-or-v1-", "openrouter"],
  ["sk-proj-", "openai"],
  ["AIza", "gemini"],
] as const;

/**
 * Whether the key is plainly another provider's. A custom endpoint takes
 * any: it may well speak for one of these.
 */
const isAnothersKey = (provider: AiProviderId, key: string): boolean =>
  provider !== "openai-compatible" &&
  keyPrefixes.some(
    ([prefix, owner]) => owner !== provider && key.startsWith(prefix)
  );

/**
 * What a refusal says of the key. `forbidden`: the list is closed to the
 * key, which may still answer chats. `wrong`: the provider said the key is
 * bad. `unknown`: anything else, which proves nothing.
 *
 * - OpenAI, and an endpoint speaking its API: a restricted key without the
 *   permission is told it misses the scope `api.model.read`.
 * - Anthropic: `permission_error` (403, or a 401 that says so).
 * - Google: a wrong key is a 400 whose reason is `API_KEY_INVALID`; its
 *   other 400s, such as a region it doesn't serve, prove nothing.
 * - Mistral and OpenRouter document no refusal that is only about listing.
 * - An endpoint of one's own may answer 403 for a path it doesn't open,
 *   while its completions work: closed, unless it says `invalid_api_key`,
 *   OpenAI's code for a wrong key.
 *
 * A 401 is otherwise a wrong key; a 403 never is by itself.
 */
const refusalOf = async (
  provider: AiProviderId,
  response: Response
): Promise<"forbidden" | "wrong" | "unknown"> => {
  const { status } = response;
  if (provider === "gemini" && status === 400) {
    const reply = geminiError.safeParse(await answeredJson(response));
    const invalid =
      reply.success &&
      reply.data.error.details.some(
        ({ reason }) => reason === "API_KEY_INVALID"
      );
    return invalid ? "wrong" : "unknown";
  }
  if (status !== 401 && status !== 403) {
    await response.body?.cancel();
    return "unknown";
  }
  let body: unknown;
  try {
    body = await answeredJson(response);
  } catch {
    // Not JSON: the status alone says what it says.
  }
  if (provider === "openai" || provider === "openai-compatible") {
    const reply = openAiError.safeParse(body);
    if (reply.success && reply.data.error.message.includes("api.model.read")) {
      return "forbidden";
    }
  }
  if (provider === "anthropic") {
    const reply = anthropicError.safeParse(body);
    if (reply.success && reply.data.error.type === "permission_error") {
      return "forbidden";
    }
  }
  if (status === 401) {
    return "wrong";
  }
  if (provider !== "openai-compatible") {
    return "unknown";
  }
  return invalidKeyError.safeParse(body).success ? "wrong" : "forbidden";
};

/** The save a checked key would take the place of, or `ai_key.changed`. */
const revisionToReplace = async (
  env: Env,
  scope: AiProviderScope,
  provider: OrganizationProviderId,
  id: string | undefined,
  expectedRevision: string | undefined
): Promise<string | null> => {
  if (provider === "openai-compatible") {
    if (id === undefined) {
      return null;
    }
    const current = await drizzle(env.DB)
      .select({ revision: aiProviderKeys.revision })
      .from(aiProviderKeys)
      .where(
        and(
          inScope(scope),
          eq(aiProviderKeys.id, id),
          eq(aiProviderKeys.provider, provider)
        )
      )
      .get();
    if (
      current === undefined ||
      (expectedRevision !== undefined && current.revision !== expectedRevision)
    ) {
      throw aiKeyErrors.create("ai_key.changed");
    }
    return current.revision;
  }
  const current = await drizzle(env.DB)
    .select({ revision: aiProviderKeys.revision })
    .from(aiProviderKeys)
    .where(and(inScope(scope), eq(aiProviderKeys.provider, provider)))
    .get();
  return current?.revision ?? null;
};

/**
 * A read without a prompt or tokens, over the same route as a saved key:
 * the provider's model list (`keyChecks`). OpenRouter lists models
 * publicly, so ask for the current key there.
 * Never follow a redirect or pass back the provider's body or error.
 *
 * `proven` is false where the key can't be proven without spending: an
 * endpoint of the organization's own, whose list may be public (200),
 * missing (404 or 405) or closed (403), and a key its provider won't let
 * list models.
 * `replaces` is the save the key would take the place of, none where the
 * provider has no key, for `saveAiProviderKey`.
 */
export const checkAiProviderKey = async (
  env: Env,
  rawScope: unknown,
  request: unknown
): Promise<AiProviderKeyCheck> => {
  const scope = parseScope(rawScope);
  const { provider, id, expectedRevision, key, baseUrl } = candidateOf(
    env,
    request
  );
  const url = organizationBase(provider, baseUrl);
  if (url === undefined) {
    throw aiKeyErrors.create("ai_key.endpoint_refused");
  }
  if (isAnothersKey(provider, key)) {
    throw aiKeyErrors.create("ai_key.other_provider");
  }
  const custom = provider === "openai-compatible";
  const check = custom
    ? {
        path: `${url.pathname.replace(/\/$/u, "")}/models`,
        answer: compatibleModelList,
      }
    : keyChecks[provider];
  url.pathname = check.path;
  const sending = sendingOf(env, url, provider);
  if (sending === "refused") {
    throw aiKeyErrors.create("ai_key.check_unavailable");
  }
  // Read before the provider is asked: a key saved or removed while it
  // answers is then left as it is.
  const replaces = await revisionToReplace(
    env,
    scope,
    provider,
    id,
    expectedRevision
  );
  const probe = new Headers();
  if (provider === "anthropic") {
    probe.set("anthropic-version", "2023-06-01");
  }
  const headers = headersFor(probe, provider, key, sending.forwardedHost);
  let wrong = false;
  let status: number | undefined;
  try {
    const response = await aiRoute(env).fetch(sending.to, {
      method: "GET",
      headers,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    ({ status } = response);
    if (status === 200) {
      // A login page or an error wrapped in a 200 proves nothing.
      if (check.answer.safeParse(await answeredJson(response)).success) {
        return { proven: !custom, replaces };
      }
    } else if (custom && (status === 404 || status === 405)) {
      await response.body?.cancel();
      return { proven: false, replaces };
    } else {
      const refusal = await refusalOf(provider, response);
      if (refusal === "forbidden") {
        return { proven: false, replaces };
      }
      wrong = refusal === "wrong";
    }
  } catch {
    // An exception can quote the request or the response. Discard both.
  }
  // Never the key, the address, or anything the provider said.
  log.warn("ai.key_check_failed", {
    provider,
    outcome: wrong ? "refused" : "unavailable",
    status,
  });
  throw aiKeyErrors.create(
    wrong ? "ai_key.refused" : "ai_key.check_unavailable"
  );
};
