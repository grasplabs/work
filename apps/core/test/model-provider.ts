/**
 * The model provider behind connect, as core's tests script it: the
 * organization connects a provider with a key of the test's own, and
 * chooses its models (`answeringProvider`); every request core's gateway
 * sends through connect with that key reaches the providers fake
 * (test/ai-providers-fake.ts), which hands it to the test (its bridge).
 * The test answers each with the next scripted reply, in the wire format
 * of the provider's API the request went to, and keeps every request it
 * got. Core, connect, the ledger and the audit log are real; only the
 * provider is faked.
 */
import {
  aiProviderIdSchema,
  parseCompatibleModelRef,
} from "@grasp-os/shared/ai-providers";
import type { AiSource } from "@grasp-os/shared/ai-providers";
import { env } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { orgSettings } from "../src/db/core/schema.ts";
import { aiModelsKind, aiSourceKind } from "../src/models/ai-model-choice.ts";
import { adminCommands } from "./admin-command.ts";
import { bridgeUrl, compatibleHost } from "./ai-providers-fake.ts";
import type { BridgeCommand, BridgedRequest } from "./ai-providers-fake.ts";
import { relabelled } from "./drawing-labels.ts";
import { eventsFor, sse } from "./provider-streams.ts";
import type { ProviderReply } from "./provider-streams.ts";
import { testBinding } from "./test-env.ts";

export type {
  Answer,
  ProviderReply,
  ScriptedToolCall,
} from "./provider-streams.ts";

/** One request that reached the provider, as the test read it. */
export interface SentRequest {
  url: string;
  headers: Headers;
  body: unknown;
  /** Its signal: aborted once its caller went away. */
  signal: AbortSignal;
}

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The Worker standing in for the internet behind connect. */
const internet = (): Fetcher => {
  const binding = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(binding)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return binding;
};

/** Tells the fake how to answer the bridged request `id`. */
const command = async (
  id: string,
  commands: BridgeCommand[]
): Promise<void> => {
  const response = await internet().fetch(bridgeUrl, {
    method: "POST",
    body: JSON.stringify({ id, commands }),
  });
  await response.body?.cancel();
};

/** The model a JSON request body asked for, if it named one. */
const requestedModel = (body: unknown): string | undefined =>
  typeof body === "object" &&
  body !== null &&
  "model" in body &&
  typeof body.model === "string"
    ? body.model
    : undefined;

/**
 * Answers the bridged request `id`, which asked at `url`, with `reply`:
 * whether that was an answer, rather than a refusal or none.
 */
const answerOrNot = async (
  id: string,
  url: string,
  reply: ProviderReply,
  model?: string
): Promise<boolean> => {
  if ("hang" in reply) {
    // No answer: the request waits until its caller goes away.
    return false;
  }
  if ("status" in reply) {
    // As Anthropic words it; pi quotes OpenAI's inner `error` the same way.
    await command(id, [
      {
        status: reply.status,
        headers: reply.headers ?? {},
        body: reply.body ?? {
          type: "error",
          error: {
            type: reply.errorType ?? "api_error",
            message: "Refused by the fake provider",
          },
        },
      },
    ]);
    return false;
  }
  const events = eventsFor(url, reply, model);
  if (events === undefined) {
    await command(id, [{ status: 404, body: { error: "No such route" } }]);
    return false;
  }
  const decoder = new TextDecoder();
  let pending: BridgeCommand[] = [{ open: {} }];
  let text = "";
  const flush = async () => {
    if (text !== "") {
      pending.push({ write: text });
      text = "";
    }
    if (pending.length > 0) {
      await command(id, pending);
      pending = [];
    }
  };
  for (const item of events) {
    if ("until" in item) {
      // oxlint-disable-next-line no-await-in-loop -- what came before is sent first
      await flush();
      item.reached?.();
      // oxlint-disable-next-line no-await-in-loop -- paused where told
      await item.until;
    } else {
      text += decoder.decode(sse(item));
    }
  }
  pending.push(...(text === "" ? [] : [{ write: text }]), { end: true });
  text = "";
  await flush();
  return true;
};

/** What a look at the bridge finds: new requests, and those gone. */
const lookSchema = z.object({
  requests: z.array(
    z.object({
      id: z.string(),
      host: z.string(),
      method: z.string(),
      path: z.string(),
      headers: z.record(z.string(), z.string()),
      body: z.string(),
    })
  ),
  gone: z.array(z.string()),
});

/** How often the test looks for requests that reached the provider. */
const pollMs = 10;

/** The bridges still looking, stopped when the next starts or the file ends. */
const running = new Set<() => Promise<void>>();

/** The provider started last (`answeringProvider`): the one answering now, if any. */
let latest: FakeProvider | undefined;

/** The provider started last, which answers until another starts. */
export const latestProvider = (): FakeProvider | undefined => latest;

/**
 * Stops every bridge still looking: when a provider starts
 * (`answeringProvider`), and at a file's end (test/start-each-file.ts).
 */
export const stopModelProviders = async (): Promise<void> => {
  const stops = [...running];
  running.clear();
  await Promise.all(
    stops.map(async (stop) => {
      await stop();
    })
  );
};

/**
 * Each request a test's provider got after its script ran out, as its
 * URL: answered as a provider that failed, and read by the network guard
 * (test/network-guard.ts) as a call nobody scripted.
 */
export const unscriptedRequests: string[] = [];

/** The model the tests use unless they choose others. */
export const testModel = "anthropic/claude-sonnet-4-5";

/** The organization's admin the tests name as changing its keys in connect. */
export const keyChanger = { type: "person", userId: "test-admin" } as const;

/** Where an organization's OpenAI-compatible endpoint is in the tests. */
export const compatibleBaseUrl = `https://${compatibleHost}/v1`;

/**
 * Sets the organization's models, the first its default, the rest its
 * fallbacks, as an admin's choice does: the next model call goes to them.
 */
export const chooseModels = async (
  models: readonly string[]
): Promise<void> => {
  const [defaultModel, ...fallbacks] = models;
  if (defaultModel === undefined) {
    return;
  }
  const value = JSON.stringify({ defaultModel, fallbacks });
  await drizzle(env.DB)
    .insert(orgSettings)
    .values({ kind: aiModelsKind, value, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: orgSettings.kind,
      set: { value, updatedAt: new Date() },
    });
};

/** Has the organization's AI run on `source`, as its admin's choice does. */
export const setAiSource = async (source: AiSource): Promise<void> => {
  const value = JSON.stringify({ source });
  await drizzle(env.DB)
    .insert(orgSettings)
    .values({ kind: aiSourceKind, value, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: orgSettings.kind,
      set: { value, updatedAt: new Date() },
    });
};

/**
 * Has the organization's calls go to its own models on a hosted
 * deployment too, which starts on Grasp's AI: staff allow its keys, then
 * its admin chooses them.
 */
export const chooseOwnAi = async (): Promise<void> => {
  await adminCommands().setAiAccess("organization", true);
  await setAiSource("own");
};

/**
 * Connects every provider of `models` with `key`, as an organization's
 * admin adds its keys (connect seals them), and chooses `models`: the
 * first the default, the rest its fallbacks, in order.
 */
export const connectModels = async (
  key: string,
  models: readonly string[]
): Promise<string[]> => {
  const providers = new Set(
    models.map((model) =>
      aiProviderIdSchema.parse(model.slice(0, model.indexOf("/")))
    )
  );
  const resolved: string[] = [...models];
  const organization = { scope: "organization" } as const;
  for (const provider of providers) {
    if (provider === "elevenlabs") {
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- one key at a time, as an admin adds them
    const stored = await env.CONNECT.aiProviderKeys(organization);
    const replaced = stored.find(
      (each) => each.provider === provider && provider !== "openai-compatible"
    );
    // oxlint-disable-next-line no-await-in-loop -- as above
    const saved = await env.CONNECT.saveAiProviderKey(
      organization,
      provider === "openai-compatible"
        ? { provider, label: "Acme LLM", key, baseUrl: compatibleBaseUrl }
        : { provider, key },
      keyChanger,
      replaced?.revision ?? null
    );
    if (provider === "openai-compatible") {
      for (let i = 0; i < resolved.length; i += 1) {
        const entry = resolved[i];
        if (
          entry !== undefined &&
          entry.startsWith("openai-compatible/") &&
          parseCompatibleModelRef(entry) === undefined
        ) {
          resolved[i] =
            `openai-compatible/${saved.id}/${entry.slice("openai-compatible/".length)}`;
        }
      }
    }
  }
  await chooseModels(resolved);
  return resolved;
};

/**
 * Replies to core's own calls naming Stephen's requests
 * (src/channels/request-sorting.ts), in the order a test queued them, apart from every provider's script;
 * once none is left, a sorting that sorts nothing.
 */
export const stephenRequestReplies: ProviderReply[] = [];

/**
 * Replies to the call judging whether Stephen answered a request
 * (src/channels/request-sorting.ts), in the order a test queued them;
 * once none is left, that he answered.
 */
export const stephenJudgeReplies: ProviderReply[] = [];

/**
 * What each of core's calls about Stephen's requests sent the provider,
 * oldest first, naming and judging alike: the tests read what reached a
 * model, as they do a provider's `requests`.
 */
export const stephenRequestCalls: unknown[] = [];

const sortsNothing: ProviderReply = {
  text: JSON.stringify({
    topic: null,
    newTopic: null,
    question: null,
    newQuestion: null,
    role: null,
  }),
  inputTokens: 10,
  outputTokens: 10,
};

const answeredIt: ProviderReply = {
  text: JSON.stringify({ answered: true }),
  inputTokens: 10,
  outputTokens: 5,
};

/** How the call judging whether he answered begins its instructions. */
const judgeOpening = "You judge whether Stephen";

/**
 * How core's calls about Stephen's requests begin their instructions: the
 * provider sees no purpose, only the request, so the fake knows them by
 * what they ask.
 */
const stephenRequestsOpenings = [
  judgeOpening,
  "You sort one message a person sent to Stephen",
];

/** Whether a request's body is one of core's own about Stephen's requests. */
const isStephenRequests = (body: unknown): boolean => {
  const text = JSON.stringify(body) ?? "";
  return stephenRequestsOpenings.some((opening) => text.includes(opening));
};

/**
 * Replies to Grasp arranging the Brain's teams into regions
 * (src/brain/team-groups.ts), in the order a test queued them, apart from
 * every provider's script. The onboarding's alarm asks it after any test
 * saves a staff list, and again a minute and five later when it fails,
 * so it would take a reply another call was scripted for, or a later
 * test's. A function is called as the request comes, before its reply.
 * Once none is left, an arrangement that places no team, which ends it.
 */
export const arrangementReplies: (
  | ProviderReply
  | (() => Promise<ProviderReply>)
)[] = [];

/** What each arrangement sent the provider, oldest first. */
export const arrangementCalls: unknown[] = [];

const arrangesNothing: ProviderReply = {
  text: JSON.stringify({ groups: [] }),
  inputTokens: 10,
  outputTokens: 5,
};

/** How the arrangement's instructions begin: the provider sees no purpose. */
const arrangementOpening = "You group a company's teams into its departments";

/** Whether a request's body is Grasp arranging the Brain's teams. */
const isArrangement = (body: unknown): boolean =>
  (JSON.stringify(body) ?? "").includes(arrangementOpening);

/** Script the gateway decision separately from the chat's response. */
export const recallDecision = (
  action: "search" | "subject" | "skip",
  query: string | null = null
): ProviderReply => ({
  text: JSON.stringify({ action, query }),
  inputTokens: 40,
  outputTokens: 10,
});

const literalSearch = recallDecision("search");

/** How the analysis's instructions begin: the provider sees no purpose. */
const recallAnalysisOpening =
  "Decide whether the latest request needs stored knowledge.";

/** Whether a request's body is a recall's analysis. */
export const isRecallAnalysis = (body: unknown): boolean =>
  (JSON.stringify(body) ?? "").includes(recallAnalysisOpening);

/** How a chat title's instructions begin: the provider sees no purpose. */
const titleOpening = "You name a chat.";

/** Whether a request's body is core asking for a chat's title. */
const isTitle = (body: unknown): boolean =>
  (JSON.stringify(body) ?? "").includes(titleOpening);

/** No title: the chat keeps its seed (src/chat/titles.ts). */
const noTitle: ProviderReply = { text: "", inputTokens: 10, outputTokens: 1 };

/** How the question whether a message gives a new Soul its work begins its instructions. */
const workCheckOpening = "You decide whether one message gives ";

/** Whether a request's body asks that (src/chat/teammate-work.ts). */
const isWorkCheck = (body: unknown): boolean =>
  (JSON.stringify(body) ?? "").includes(workCheckOpening);

/** What is seen in a message to a Soul without work: in most, none for it. */
export const decides = (
  seen: Partial<
    Record<"beside" | "role" | "starter" | "theirs" | "work", unknown>
  > = {}
): ProviderReply => ({
  text: JSON.stringify({
    theirs: true,
    work: false,
    beside: "",
    role: "",
    starter: "answers",
    ...seen,
  }),
  inputTokens: 10,
  outputTokens: 5,
});

/** A provider the tests answer for, and what reached it. */
export interface FakeProvider {
  /** The key the organization connected it with. */
  key: string;
  /** The models the organization chose, the default first. */
  models: readonly string[];
  /** Every request that reached it, oldest first, as they come. */
  requests: SentRequest[];
  /**
   * Its replies to the analysis alongside a chat's recall before its
   * question (src/chat/assistant/turn-recall.ts), in the order a test queues
   * them, apart from its script. Without a scripted decision, search as
   * written.
   */
  analysisReplies: ProviderReply[];
  /** Every request of a recall's analysis that reached it, oldest first. */
  analyses: SentRequest[];
  /**
   * Its replies to core asking for a new chat's title as its first turn
   * begins (src/chat/titles.ts), in the order a test queues them, apart
   * from its script; once none is left, no title, so the chat keeps its
   * seed.
   */
  titleReplies: ProviderReply[];
  /** Every request for a chat's title that reached it, oldest first. */
  titles: SentRequest[];
  /**
   * Its decisions on what a Soul without work is for, one for each message
   * to it (src/chat/teammate-work.ts), in the order a test queues them, apart
   * from its script; once none is left, a message gives it none.
   */
  workCheckReplies: (ProviderReply | (() => Promise<ProviderReply>))[];
  /** Every request for such a decision that reached it, oldest first. */
  workChecks: SentRequest[];
  /**
   * The requests it answered in full, rather than refused, by the ID the
   * gateway sent each under (`x-request-id`; none where a request came
   * without one): the gateway records each as the usage row of that ID, in
   * the background after the answer (model-usage.ts, `answersRecorded`).
   */
  answered: () => readonly (string | undefined)[];
}

/**
 * Connects a provider for `models` (`connectModels`), with a key no other
 * test uses, and answers each request that reaches it with what `respond`
 * makes of it, given the requests so far, this one last: at once, or once
 * whatever it waits for has come. Answers until another starts, or the
 * test file ends.
 */
export const answeringProvider = async (
  respond: (
    requests: readonly SentRequest[]
  ) => ProviderReply | undefined | Promise<ProviderReply | undefined>,
  {
    models = [testModel],
    platformKeys = [],
    answerAnalysis,
  }: {
    models?: readonly string[];
    /**
     * Keys of Grasp's own (test/connect-providers.ts) whose text requests
     * it answers too, in the same script: the onboarding interview runs
     * on Grasp's Mistral key whatever the organization connected.
     */
    platformKeys?: readonly string[];
    /** Paid chat trials also exercise the search rewrite on follow-ups. */
    answerAnalysis?: (request: SentRequest) => Promise<ProviderReply>;
  } = {}
): Promise<FakeProvider> => {
  await stopModelProviders();
  const key = `test-model-key-${crypto.randomUUID()}`;
  for (const each of [key, ...platformKeys]) {
    // oxlint-disable-next-line no-await-in-loop -- one key at a time
    const bridged = await internet().fetch(bridgeUrl, {
      method: "POST",
      body: JSON.stringify({ key: each }),
    });
    // oxlint-disable-next-line no-await-in-loop -- as above
    await bridged.body?.cancel();
  }
  // A key of Grasp's is every test's: a request an earlier test left
  // unanswered is taken here, and answered by no script.
  for (const each of platformKeys) {
    // oxlint-disable-next-line no-await-in-loop -- one key at a time
    const left = await internet().fetch(
      `${bridgeUrl}?key=${encodeURIComponent(each)}`
    );
    // oxlint-disable-next-line no-await-in-loop -- as above
    await left.body?.cancel();
  }
  const resolvedModels = await connectModels(key, models);
  const requests: SentRequest[] = [];
  const analysisReplies: ProviderReply[] = [];
  const analyses: SentRequest[] = [];
  const titleReplies: ProviderReply[] = [];
  const titles: SentRequest[] = [];
  const workCheckReplies: FakeProvider["workCheckReplies"] = [];
  const workChecks: SentRequest[] = [];
  const cutOff = new Map<string, AbortController>();
  // Cancelled before its answer began, as one look can report a request
  // both new and gone: its controller is aborted as it is made.
  const cancelled = new Set<string>();
  const state = { stopped: false };
  // Stopped, the organization's key is refused from then on: a call still
  // on its way with it (an object's alarm a restart freed from a test's
  // hold, say) failed at once, where it had waited out its own timeout,
  // with whatever it holds up, into the next test. Grasp's keys go on:
  // the next provider takes what is left on them.
  const stop = async (): Promise<void> => {
    state.stopped = true;
    const response = await internet().fetch(bridgeUrl, {
      method: "POST",
      body: JSON.stringify({ stop: key }),
    });
    await response.body?.cancel();
  };
  running.add(stop);
  const answered: (string | undefined)[] = [];
  const answerWith = async (
    taken: BridgedRequest,
    reply: ProviderReply,
    model?: string
  ): Promise<void> => {
    if (
      await answerOrNot(
        taken.id,
        `https://${taken.host}${taken.path}`,
        reply,
        model
      )
    ) {
      answered.push(
        new Headers(taken.headers).get("x-request-id") ?? undefined
      );
    }
  };
  /** The answer to what core asks beside a turn's script; undefined for the script's own. */
  const answeredApart = async (
    sent: SentRequest
  ): Promise<ProviderReply | undefined> => {
    // A new chat's title, as it is asked for beside the turn.
    if (isTitle(sent.body)) {
      titles.push(sent);
      return titleReplies.shift() ?? noTitle;
    }
    // What a Soul without work is for, decided before its model is asked.
    if (isWorkCheck(sent.body)) {
      workChecks.push(sent);
      const queued = workCheckReplies.shift() ?? decides();
      return typeof queued === "function" ? await queued() : queued;
    }
    return undefined;
  };
  const answer = async (taken: BridgedRequest): Promise<void> => {
    let body: unknown;
    try {
      body = JSON.parse(taken.body);
    } catch {
      ({ body } = taken);
    }
    const model = requestedModel(body);
    // Stephen's request sorting answers apart from the test's script, as
    // it isn't part of the turn the script is written for.
    if (isStephenRequests(body)) {
      stephenRequestCalls.push(body);
      const judging = (JSON.stringify(body) ?? "").includes(judgeOpening);
      await answerWith(
        taken,
        judging
          ? (stephenJudgeReplies.shift() ?? answeredIt)
          : (stephenRequestReplies.shift() ?? sortsNothing),
        model
      );
      return;
    }
    if (isArrangement(body)) {
      arrangementCalls.push(body);
      const queued = arrangementReplies.shift() ?? arrangesNothing;
      const reply = typeof queued === "function" ? await queued() : queued;
      await answerWith(taken, reply, model);
      return;
    }
    const controller = new AbortController();
    cutOff.set(taken.id, controller);
    if (cancelled.has(taken.id)) {
      controller.abort(new Error("The request was aborted"));
    }
    // A chat's recall analysis too, as it runs alongside the turn's script.
    if (isRecallAnalysis(body)) {
      const analysis = {
        url: `https://${taken.host}${taken.path}`,
        headers: new Headers(taken.headers),
        body,
        signal: controller.signal,
      };
      analyses.push(analysis);
      await answerWith(
        taken,
        answerAnalysis === undefined
          ? (analysisReplies.shift() ?? literalSearch)
          : await answerAnalysis(analysis),
        model
      );
      return;
    }
    const sent = {
      url: `https://${taken.host}${taken.path}`,
      headers: new Headers(taken.headers),
      body,
      signal: controller.signal,
    };
    const apart = await answeredApart(sent);
    if (apart !== undefined) {
      await answerWith(taken, apart, model);
      return;
    }
    requests.push(sent);
    const reply = await relabelled(await respond(requests), body);
    if (reply === undefined) {
      unscriptedRequests.push(`https://${taken.host}${taken.path}`);
    }
    // None left: refused, as a provider that failed (the call fails).
    await answerWith(
      taken,
      reply ?? {
        status: 500,
        body: { error: "The fake provider has no reply left" },
      },
      model
    );
  };
  /** Answers `taken`, or refuses it when its scripted reply failed to come. */
  const answerOrRefuse = async (taken: BridgedRequest): Promise<void> => {
    try {
      await answer(taken);
    } catch {
      try {
        await command(taken.id, [{ status: 500 }]);
      } catch {
        // The request is gone already.
      }
    }
  };
  const look = async (looked: string): Promise<void> => {
    while (!state.stopped) {
      // oxlint-disable-next-line no-await-in-loop -- one look at a time
      const response = await internet().fetch(
        `${bridgeUrl}?key=${encodeURIComponent(looked)}`
      );
      const { requests: fresh, gone } = lookSchema.parse(
        // oxlint-disable-next-line no-await-in-loop -- one look at a time
        await response.json()
      );
      for (const id of gone) {
        cancelled.add(id);
        cutOff.get(id)?.abort(new Error("The request was aborted"));
      }
      // In order, each answered on its own: a paused answer holds up no other.
      for (const taken of fresh) {
        void answerOrRefuse(taken);
      }
      // oxlint-disable-next-line no-await-in-loop -- between looks
      await scheduler.wait(pollMs);
    }
  };
  for (const each of [key, ...platformKeys]) {
    void look(each);
  }
  latest = {
    key,
    models: resolvedModels,
    requests,
    analysisReplies,
    analyses,
    titleReplies,
    titles,
    workCheckReplies,
    workChecks,
    answered: () => [...answered],
  };
  return latest;
};

/**
 * A provider for `models` (`answeringProvider`) that answers with
 * `replies`, in order.
 */
export const fakeProvider = async (
  ...replies: ProviderReply[]
): Promise<FakeProvider> => await answeringProvider(() => replies.shift());

/**
 * A provider for `models` that answers with `replies`, in order: the
 * models chosen first.
 */
export const fakeProviderFor = async (
  models: readonly string[],
  ...replies: ProviderReply[]
): Promise<FakeProvider> =>
  await answeringProvider(() => replies.shift(), { models });

/**
 * `base` with what a request sends core's database and connect counted:
 * the statements reading the organization's settings, and each call to
 * connect, by its name.
 */
export const countingEnv = (base: Env) => {
  const connectCalls: string[] = [];
  const count = { settings: 0, connect: connectCalls };
  const database = new Proxy(base.DB, {
    get: (target, key): unknown => {
      if (key === "prepare") {
        return (query: string) => {
          count.settings += query.includes("org_settings") ? 1 : 0;
          return target.prepare(query);
        };
      }
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const connect = new Proxy(base.CONNECT, {
    get: (target, key): unknown => {
      const value: unknown = Reflect.get(target, key);
      if (typeof value !== "function") {
        return value;
      }
      return (...args: unknown[]): unknown => {
        count.connect.push(String(key));
        return Reflect.apply(value, target, args);
      };
    },
  });
  return { count, countedEnv: { ...base, DB: database, CONNECT: connect } };
};
