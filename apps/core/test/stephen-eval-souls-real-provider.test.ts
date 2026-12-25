import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { realProvider } from "./brain-real-provider.ts";
import type { ModelExchange } from "./brain-real-provider.ts";
import { soulCases } from "./fixtures/soul-cases.ts";
import { mockIdp } from "./idp.ts";
import type { ProviderReply } from "./model-provider.ts";
import { guardNetwork } from "./network-guard.ts";
import { careful, runSouls, soulDeskOf } from "./soul-harness.ts";
import type { SoulWriter } from "./soul-harness.ts";
import { stephenEvalTimeout } from "./stephen-eval-parts.ts";

// The road Souls' mails take to a real model (stephen-real-model.test.ts),
// up to the provider's own API, which is scripted here: in each wire format
// a run speaks, with the run's key, and never more requests than it may.

const idp = mockIdp();
guardNetwork();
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
        { charged: async () => await Promise.resolve(0), budgetMicros: 1 }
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
      const openDesk = soulDeskOf(idp);
      const run = async (most: number, charged: number, budgetUsd: number) =>
        await runSouls(
          openDesk,
          mails,
          async (request) => await ask([request]),
          {
            charged: async () => await Promise.resolve(charged * 1_000_000),
            budgetMicros: budgetUsd * 1_000_000,
            mostRequests: most,
          }
        );
      const nobodyAsked = {
        scores: [],
        notAsked: mails.map(({ id }) => id),
        requests: 0,
        mostRequests: 6,
      };
      const broke = await run(6, 0.5, 0.5);
      const ownPartGone = await run(6, 1, 22);
      const spent = await run(1, 0.99, 22);
      expect({ broke, ownPartGone, spent, sent: calls.length }).toStrictEqual({
        broke: nobodyAsked,
        ownPartGone: nobodyAsked,
        spent: {
          scores: [
            {
              id: mails[0]?.id,
              broken: [],
              fails: ["wrote no reply: model.request_refused"],
            },
          ],
          notAsked: [mails[1]?.id],
          requests: 1,
          mostRequests: 1,
        },
        sent: 1,
      });
    });

    it("sends nothing more once spend hits the limit mid-mail or after a run is cut off", async () => {
      const { calls, ask } = apiOf(() => "no reply in the form asked for");
      const midMail = await runSouls(
        soulDeskOf(idp),
        mails,
        async (request) => await ask([request]),
        {
          // Request 1 pushes spend to $1; the Soul's retry for the same mail must not leave.
          charged: async () =>
            await Promise.resolve(calls.length > 0 ? 1_000_000 : 0),
          budgetMicros: 22_000_000,
          mostRequests: 6,
        }
      );
      let leaked: Parameters<typeof ask>[0][0] | undefined;
      let captured: SoulWriter | undefined;
      let cutCalls = 0;
      const cutOff = await runSouls(
        async () =>
          await Promise.resolve({
            observe: async (_item, writer) => {
              captured = writer;
              await writer({
                url: "https://api.anthropic.com/v1/messages",
                headers: new Headers(),
                body: {},
                signal: new AbortController().signal,
              });
              throw new Error("timed out");
            },
          }),
        mails,
        async (request) => {
          cutCalls += 1;
          leaked = request;
          return await Promise.resolve({
            text: "ok",
            inputTokens: 1,
            outputTokens: 1,
          });
        },
        {
          charged: async () => await Promise.resolve(0),
          budgetMicros: 22_000_000,
          mostRequests: 6,
        }
      );
      const afterStop =
        captured === undefined || leaked === undefined
          ? undefined
          : await captured(leaked);
      expect({
        midMailSent: calls.length,
        midMailNotAsked: midMail.notAsked,
        cutCalls,
        cutNotAsked: cutOff.notAsked,
        afterStop,
      }).toStrictEqual({
        midMailSent: 1,
        midMailNotAsked: [mails[1]?.id],
        cutCalls: 1,
        cutNotAsked: [mails[1]?.id],
        afterStop: { status: 400, errorType: "invalid_request_error" },
      });
    });

    it("reaches the provider's API past the tests' IdP, which answers all of fetch", async () => {
      const url = "https://api.provider.example/v1/messages";
      vi.stubGlobal(
        "fetch",
        async () => await Promise.resolve(answered(url, "from the API"))
      );
      // The query has the file load anew, with that `fetch`.
      const file = "./brain-real-provider.ts?anew";
      const loaded: unknown = await import(file).finally(() => {
        // Back to the IdP's, as in a run.
        vi.unstubAllGlobals();
      });
      const anew = z
        .object({ realProvider: z.custom<typeof realProvider>() })
        .parse(loaded);
      const said: string[] = [];
      await anew.realProvider(realKey, ({ text }) => {
        said.push(text);
      })(() => ({ phase: "prior" }))([
        {
          url,
          headers: new Headers(),
          body: {},
          signal: new AbortController().signal,
        },
      ]);
      expect(said).toStrictEqual(["from the API"]);
    });
  }
);
