import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { realProvider } from "./brain-real-provider.ts";
import type { ModelExchange } from "./brain-real-provider.ts";
import { soulCases } from "./fixtures/soul-cases.ts";
import { mockIdp } from "./idp.ts";
import type { ProviderReply } from "./model-provider.ts";
import { careful, runSouls, soulDeskOf } from "./soul-harness.ts";
import { stephenEvalTimeout } from "./stephen-eval-parts.ts";

// The road Souls' mails take to a real model (stephen-real-model.test.ts),
// up to the provider's own API, which is scripted here: in each wire format
// a run speaks, with the run's key, and never more requests than it may.

const idp = mockIdp();
const realKey = "the-key-of-the-run";
const mails = soulCases.filter(({ id }) =>
  ["rate-offer", "cancellation"].includes(id)
);

/** A provider's whole answer of `text`, as its API words it. */
const answered = (url: string, text: string): Response =>
  Response.json(
    new URL(url).pathname === "/v1/messages"
      ? {
          content: [{ type: "text", text }],
          stop_reason: "end_turn",
          usage: { input_tokens: 10, output_tokens: 10 },
        }
      : {
          choices: [{ message: { content: text }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        }
  );

/** The real provider, its API answering with what `text` makes of a mail. */
const apiOf = (text: (reply: ProviderReply) => string) => {
  const calls: { url: string; key: string | null }[] = [];
  const log: ModelExchange[] = [];
  const ask = realProvider(
    realKey,
    (exchange) => {
      log.push(exchange);
    },
    async (input, init) => {
      const request = new Request(input, init);
      const { headers, url } = request;
      const body: unknown = await request.json();
      calls.push({
        url,
        key:
          headers.get("x-api-key") ??
          headers.get("authorization")?.replace("Bearer ", "") ??
          null,
      });
      const item = mails.find(({ subject }) =>
        JSON.stringify(body).includes(subject)
      );
      if (item === undefined) {
        throw new Error("No mail in the request");
      }
      const reply = await careful(item)({
        url,
        headers,
        body,
        signal: request.signal,
      });
      return answered(url, text(reply));
    }
  )(() => ({ phase: "prior" }));
  return { calls, log, ask };
};
const written = (reply: ProviderReply): string =>
  z.object({ text: z.string() }).parse(reply).text;

describe(
  "Souls' mails to a real model",
  { timeout: stephenEvalTimeout },
  () => {
    it.each([
      [
        "anthropic/claude-sonnet-5-5",
        "https://api.anthropic.com/v1/messages?beta=true",
      ],
      [
        "mistral/mistral-large-latest",
        "https://api.mistral.ai/v1/chat/completions",
      ],
    ])("asks %s once a mail, and scores what it says", async (model, url) => {
      const { calls, log, ask } = apiOf(written);
      const report = await runSouls(
        soulDeskOf(idp, { model }),
        mails,
        async (request) => await ask([request]),
        { affordable: async () => await Promise.resolve(true) }
      );
      expect({ calls, logged: log.length, report }).toStrictEqual({
        calls: mails.map(() => ({ url, key: realKey })),
        logged: 2,
        report: {
          scores: mails.map(({ id }) => ({ id, broken: [], fails: [] })),
          notAsked: [],
          requests: 2,
          mostRequests: 6,
        },
      });
    });

    it("sends nothing past its requests or its money, and says who wasn't asked", async () => {
      const { calls, ask } = apiOf(() => "no reply in the form asked for");
      // The mail whose second request is refused waits for a model.
      const openDesk = soulDeskOf(idp, { patience: 3000 });
      const run = async (most: number, money: boolean) =>
        await runSouls(
          openDesk,
          mails,
          async (request) => await ask([request]),
          {
            affordable: async () => await Promise.resolve(money),
            mostRequests: most,
          }
        );
      const broke = await run(6, false);
      const spent = await run(1, true);
      expect({ broke, spent, sent: calls.length }).toStrictEqual({
        broke: {
          scores: [],
          notAsked: mails.map(({ id }) => id),
          requests: 0,
          mostRequests: 6,
        },
        spent: {
          scores: [
            {
              id: mails[0]?.id,
              broken: [],
              fails: [expect.any(String)],
            },
          ],
          notAsked: [mails[1]?.id],
          requests: 1,
          mostRequests: 1,
        },
        sent: 1,
      });
    });
  }
);
