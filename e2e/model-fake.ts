/**
 * The AI providers, as the e2e stack reaches them: a local server that
 * stands in for Mistral, Anthropic and ElevenLabs, so no request of a
 * test leaves the machine. Connect sends every fixed provider's request here instead of
 * the provider's own host (its `AI_PROVIDER_ORIGIN`, set by
 * e2e/connect-config.ts), its path unchanged and the provider's host in
 * `x-forwarded-host`. It answers an agent's turn in a chat a script opens
 * (e2e/model-scripts.ts) and an App card's sample records,
 * streamed as the provider's API streams it, and
 * refuses every other request's key, as a provider refuses one it doesn't
 * know (401, in the provider's own error shape), which the chat tests show
 * as the model failing to answer (e2e/chat.e2e.ts). For Grasp's
 * ElevenLabs key it opens an interview's conversation with Grasp's agent
 * and says how one went, as ElevenLabs does (`agentAnswer`); the
 * conversation itself is the browser's, where a journey plays the agent
 * (e2e/interview-agent.ts). The global setup
 * proves the stack's requests land here (`expectModelRequestsHere`).
 *
 * Started by Playwright beside the stack (playwright.config.ts), on the
 * checkout's port for it (e2e/stack.ts):
 *
 *   node e2e/model-fake.ts
 */
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";

import { streamParts } from "../apps/core/test/provider-streams.ts";
import type { Answer } from "../apps/core/test/provider-streams.ts";
import {
  letGoOn,
  pictureSamples,
  scriptedAnswer,
  workCheck,
} from "./model-scripts.ts";
import { e2eModelKey, modelFakeOrigin, modelFakePort } from "./stack.ts";

/** Where the fake lists the requests it got: GET, as JSON. */
const requestsPath = "/requests";

/** Where a test lets an answer held half written go on: POST. */
const goesOnPath = "/goes-on";

/** One request the fake got, as it lists it. */
export interface FakeModelRequest {
  method: string;
  path: string;
  /** The provider's own host, as connect named it. */
  forwardedHost: string | null;
}

/**
 * Streams `answer` as `api` does to `response`: each part of it between
 * its pauses as soon as the pause before it is over, so a script's answer
 * can be caught while it is still being written.
 */
const streamTo = async (
  response: ServerResponse,
  api: Parameters<typeof streamParts>[0],
  answer: Answer
): Promise<void> => {
  // In the stream's order: its thinking's pause, its text's, then its call's.
  const pauses = [
    answer.thinking?.pause,
    answer.pause ?? [],
    answer.toolPause ?? [],
  ]
    .flat()
    .flatMap((pause) => (pause === undefined ? [] : [pause]));
  for (const [index, part] of streamParts(api, answer).entries()) {
    // oxlint-disable-next-line no-await-in-loop -- each part after its pause
    await pauses[index - 1]?.until;
    response.write(part);
  }
  response.end();
};

/** A provider's refusal of a key it doesn't know, in its own shape. */
const refusalOf = (path: string): unknown =>
  path.startsWith("/v1/messages")
    ? {
        type: "error",
        error: { type: "authentication_error", message: "invalid x-api-key" },
      }
    : { message: "Unauthorized", type: "invalid_request_error" };

/** The API a request's path names, of those a script answers through. */
const apiOf = (
  path: string
): "anthropic-messages" | "openai-completions" | undefined => {
  if (path.startsWith("/v1/messages")) {
    return "anthropic-messages";
  }
  return path.startsWith("/v1/chat/completions")
    ? "openai-completions"
    : undefined;
};

/** The host Grasp's ElevenLabs key goes to (`platformRouteOf`), as connect names it. */
const elevenLabsHost = "api.elevenlabs.io";

/** Each conversation opened, by its ID: the agent it was opened with, and when. */
const conversations = new Map<string, { agent: string; at: number }>();

/** A new conversation's ID, in ElevenLabs's shape (`agentConversationId`). */
const conversationIdOf = (): string =>
  `conv_${crypto.randomUUID().replaceAll("-", "")}`;

/**
 * ElevenLabs's answer to `path` on Grasp's key, as its API gives it, or
 * `undefined` for a path it isn't asked here: a conversation token, a
 * typed conversation's signed address (with its conversation's ID, as
 * core asks it), and how a conversation went, over as soon as it is
 * asked, after as long as it has been open. The address is at
 * ElevenLabs's usual host, as ElevenLabs answers it; core puts the host
 * it asked at in its place. The key must be the stack's.
 */
const agentAnswer = (
  path: string,
  key: string | undefined
): { status: number; body: unknown } | undefined => {
  const url = new URL(path, "https://elevenlabs.invalid");
  if (key !== e2eModelKey) {
    return {
      status: 401,
      body: { detail: { status: "invalid_api_key", message: "Invalid key" } },
    };
  }
  const agent = url.searchParams.get("agent_id") ?? "";
  if (
    url.pathname === "/v1/convai/conversation/token" ||
    url.pathname === "/v1/convai/conversation/get-signed-url"
  ) {
    const id = conversationIdOf();
    conversations.set(id, { agent, at: Date.now() });
    if (url.pathname.endsWith("/token")) {
      return { status: 200, body: { token: `e2e-${id}`, conversation_id: id } };
    }
    const signed = new URL("wss://api.elevenlabs.io/v1/convai/conversation");
    signed.searchParams.set("agent_id", agent);
    signed.searchParams.set("conversation_signature", `e2e-${id}`);
    signed.searchParams.set("conversation_id", id);
    return {
      status: 200,
      body: { signed_url: signed.href, conversation_id: id },
    };
  }
  const read = /^\/v1\/convai\/conversations\/(?<id>conv_\w+)$/u.exec(
    url.pathname
  )?.groups?.id;
  const opened = read === undefined ? undefined : conversations.get(read);
  if (opened === undefined) {
    return read === undefined
      ? undefined
      : { status: 404, body: { detail: "Conversation not found" } };
  }
  return {
    status: 200,
    body: {
      conversation_id: read,
      agent_id: opened.agent,
      status: "done",
      metadata: {
        call_duration_secs: Math.round((Date.now() - opened.at) / 1000),
      },
    },
  };
};

/** A request's body as JSON, or `undefined` if it isn't any. */
const parsed = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
};

const serve = (): void => {
  const got: FakeModelRequest[] = [];
  const answer = (request: IncomingMessage, response: ServerResponse) => {
    const path = request.url ?? "/";
    if (request.method === "GET" && path === requestsPath) {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(got));
      return;
    }
    if (request.method === "POST" && path === goesOnPath) {
      letGoOn();
      response.writeHead(204).end();
      return;
    }
    const forwarded = request.headers["x-forwarded-host"];
    got.push({
      method: request.method ?? "",
      path,
      forwardedHost: typeof forwarded === "string" ? forwarded : null,
    });
    // Read whole first: a refusal mid-upload resets the connection.
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
    });
    request.on("end", () => {
      const key = request.headers["xi-api-key"];
      const agent =
        forwarded === elevenLabsHost
          ? agentAnswer(path, typeof key === "string" ? key : undefined)
          : undefined;
      if (agent !== undefined) {
        response.writeHead(agent.status, {
          "content-type": "application/json",
        });
        response.end(JSON.stringify(agent.body));
        return;
      }
      // A key check (connect's `checkAiProviderKey`): the stack's key lists
      // a model, as a provider answers a key it knows.
      // OpenRouter lists models publicly, so it is asked for the key itself.
      const currentKey = path === "/api/v1/key";
      if (
        request.method === "GET" &&
        (currentKey || path.endsWith("/models"))
      ) {
        const known =
          request.headers["x-api-key"] === e2eModelKey ||
          request.headers.authorization === `Bearer ${e2eModelKey}`;
        response.writeHead(known ? 200 : 401, {
          "content-type": "application/json",
        });
        const proof = currentKey
          ? { data: { label: "e2e-key" } }
          : { object: "list", data: [{ id: "e2e-model", object: "model" }] };
        response.end(JSON.stringify(known ? proof : refusalOf(path)));
        return;
      }
      const api = apiOf(path);
      const body = parsed(Buffer.concat(chunks).toString("utf-8"));
      const scripted =
        api === undefined
          ? undefined
          : (scriptedAnswer(body) ?? pictureSamples(body) ?? workCheck(body));
      if (api !== undefined && scripted !== undefined) {
        response.writeHead(200, { "content-type": "text/event-stream" });
        void streamTo(response, api, scripted);
        return;
      }
      response.writeHead(401, { "content-type": "application/json" });
      response.end(JSON.stringify(refusalOf(path)));
    });
  };
  // On the loopback addresses only, whichever `localhost` resolves to.
  createServer(answer).listen(modelFakePort, "127.0.0.1");
  createServer(answer)
    .on("error", () => {
      // No IPv6 loopback here: `localhost` is 127.0.0.1 alone.
    })
    .listen(modelFakePort, "::1");
};

/** Every request the fake got so far, in order. */
export const fakeModelRequests = async (): Promise<FakeModelRequest[]> => {
  const response = await fetch(`${modelFakeOrigin}${requestsPath}`);
  // SAFETY: the fake answers with its own list (`serve`).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return (await response.json()) as FakeModelRequest[];
};

/** Lets the answers the fake holds half written go on (model-scripts.ts `heldAfter`). */
export const fakeModelGoesOn = async (): Promise<void> => {
  await fetch(`${modelFakeOrigin}${goesOnPath}`, { method: "POST" });
};

/**
 * Fails unless a request for each of `hosts` reached the fake: what the
 * stack sends a provider lands here, never at the provider. Each host's
 * request is one the setup just made (an admin's test of the provider),
 * so had connect sent it to the provider itself, the fake wouldn't have it.
 */
export const expectModelRequestsHere = async (
  hosts: readonly string[]
): Promise<void> => {
  const got = await fakeModelRequests();
  const reached = new Set(got.map(({ forwardedHost }) => forwardedHost));
  const missing = hosts.filter((host) => !reached.has(host));
  if (missing.length > 0) {
    throw new Error(
      `No request for ${missing.join(", ")} reached the fake providers at ${modelFakeOrigin}: the stack sent it elsewhere, maybe to the provider itself. Connect sends them here only with AI_PROVIDER_ORIGIN (e2e/connect-config.ts).`
    );
  }
};

if (import.meta.main) {
  serve();
}
