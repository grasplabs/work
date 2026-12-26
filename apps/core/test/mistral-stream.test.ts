import type { FetchFunction } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  adapterFor,
  isRouteApi,
  parseModelRef,
} from "../src/models/catalog.ts";
import { completionReply } from "./brain-real-provider.ts";
import { streamText } from "./provider-streams.ts";

/** A Mistral reasoning answer's stream: its thinking, then its text, as chunk lists. */
const reasoned = [
  {
    content: [
      { type: "thinking", thinking: [{ type: "text", text: "They said " }] },
    ],
  },
  {
    content: [
      { type: "thinking", thinking: [{ type: "text", text: "hello." }] },
    ],
  },
  { content: [{ type: "text", text: "Hi, " }] },
  { content: "there." },
]
  .map(
    (delta, at) =>
      `data: ${JSON.stringify({ id: "c", model: "mistral-small-latest", choices: [{ index: 0, delta, finish_reason: at === 3 ? "stop" : null }] })}\n\n`
  )
  .join("");

const answerFrom = async (body: BodyInit) => {
  const model = parseModelRef("mistral/mistral-small-latest");
  if (model === undefined || !isRouteApi(model.catalog.api)) {
    throw new Error("No Mistral Small in the catalog");
  }
  const response = new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
  const streamSimple = await adapterFor(model.catalog.api);
  return await streamSimple(
    model.catalog,
    normalizeContext({
      messages: [{ role: "user", content: "Hello.", timestamp: 0 }],
    }),
    {
      apiKey: "key",
      fetch: vi.fn<FetchFunction>().mockResolvedValue(response),
      reasoning: "high",
      maxRetries: 0,
    }
  ).result();
};

describe("Mistral's streamed content", () => {
  it("gives pi the answer's text alone, its thinking apart", async () => {
    // A few bytes at a time, cutting lines apart.
    const bytes = new TextEncoder().encode(`${reasoned}data: [DONE]\n\n`);
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        for (let at = 0; at < bytes.length; at += 7) {
          controller.enqueue(bytes.slice(at, at + 7));
        }
        controller.close();
      },
    });
    const answer = await answerFrom(body);
    expect(answer.stopReason).toBe("stop");
    expect(answer.content).toStrictEqual([
      expect.objectContaining({
        type: "thinking",
        thinking: "They said hello.",
      }),
      expect.objectContaining({ type: "text", text: "Hi, there." }),
    ]);
  });

  it("keeps a whole reasoning reply's answer and cache usage when replaying it to the gateway", async () => {
    const { reply } = completionReply({
      choices: [
        {
          message: {
            content: [
              {
                type: "thinking",
                thinking: [{ type: "text", text: "They said hello." }],
              },
              { type: "text", text: "Hi, there." },
            ],
          },
          finish_reason: "stop",
        },
      ],
      usage: {
        prompt_tokens: 100,
        prompt_tokens_details: { cached_tokens: 40 },
        completion_tokens: 12,
        completion_tokens_details: { reasoning_tokens: 7 },
      },
    });
    if (!("text" in reply)) {
      throw new Error("Expected a complete reply");
    }
    const answer = await answerFrom(streamText("mistral-conversations", reply));
    expect(answer.content).toMatchObject([
      { type: "thinking", thinking: "They said hello." },
      { type: "text", text: "Hi, there." },
    ]);
    expect(answer.usage).toMatchObject({
      input: 60,
      cacheRead: 40,
      cacheWrite: 0,
      output: 12,
      totalTokens: 112,
    });
  });
});
