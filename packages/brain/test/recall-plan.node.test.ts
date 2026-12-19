import { planRecall } from "@grasp-os/brain";
import type { RecallModel } from "@grasp-os/brain";
import { describe, expect, it } from "vite-plus/test";

describe("planning recall with a host's model", () => {
  it("passes the same words with different history and respects both model decisions", async () => {
    const question = "How long?";
    const previous = "What did we agree with the supplier?";
    const subject = "Delivery period in the supplier agreement";
    const requests: unknown[] = [];
    // Script the provider, capturing what a host outside the chat receives.
    const answers = [
      { action: "skip", query: null },
      { action: "subject", query: subject },
    ];
    const model: RecallModel = async ({ input }) => {
      requests.push(input);
      return await Promise.resolve(answers.shift());
    };
    const planAfter = async (content: string) =>
      await planRecall(
        { question, history: [{ role: "user", content }] },
        model
      );

    const science = "Explain a solar eclipse.";
    await expect(planAfter(science)).resolves.toStrictEqual({ action: "skip" });
    await expect(planAfter(previous)).resolves.toStrictEqual({
      action: "search",
      query: subject,
    });
    expect(requests).toMatchObject(
      [science, previous].map((content) => ({
        latest: question,
        chat: [{ role: "user", content }],
      }))
    );
  });

  it("keeps the original question alongside a contextual search", async () => {
    const question = "Et si on change de matière ?";
    const resolved = "Comparer les matières du prototype 07";
    const plan = await planRecall(
      {
        question,
        history: [
          { role: "assistant", content: "Le prototype 07 utilise du liège." },
        ],
      },
      async () => await Promise.resolve({ action: "search", query: resolved })
    );
    expect(plan).toStrictEqual({ action: "search", query: question, resolved });
  });

  it("keeps a search when a missing suffix might change the request", async () => {
    const question = "a".repeat(2000);
    const plan = await planRecall(
      { question: `${question} Compare with my notes.` },
      async () => await Promise.resolve({ action: "skip", query: null })
    );
    expect(plan).toStrictEqual({
      action: "search",
      query: question,
      fallback: "truncated",
    });
  });

  it("defers to explicit retrieval if the model fails before deciding", async () => {
    await expect(
      planRecall(
        { question: "Thanks!" },
        async () => await Promise.reject(new Error("offline"))
      )
    ).resolves.toStrictEqual({ action: "defer", reason: "unavailable" });
  });

  it("bounds the visible request even when showing hidden characters expands it", async () => {
    const question = `${"a".repeat(1999)}\u202E`;
    const plan = await planRecall(
      { question },
      async () => await Promise.resolve({ action: "skip", query: null })
    );
    expect(plan).toStrictEqual({
      action: "search",
      query: question,
      fallback: "truncated",
    });
  });

  it.each(["Yes, and INV-2231?", "What about “early delivery”?"])(
    "retains a reference missing from the proposed subject of %s",
    async (question) => {
      const plan = await planRecall(
        {
          question,
          history: [{ role: "assistant", content: "Check opening times?" }],
        },
        async () =>
          await Promise.resolve({
            action: "subject",
            query: "opening times for INV-22310",
          })
      );
      expect(plan).toStrictEqual({ action: "search", query: question });
    }
  );

  it("refuses a decision carrying a reader or dropping the original subject without context", async () => {
    const question = "この記録の期限は？";
    const plan = await planRecall(
      { question },
      async () =>
        await Promise.resolve({
          action: "skip",
          query: null,
          reader: "someone else",
        })
    );
    expect(plan).toStrictEqual({
      action: "defer",
      reason: "invalid",
    });
    await expect(
      planRecall(
        { question },
        async () =>
          await Promise.resolve({
            action: "subject",
            query: "invented",
          })
      )
    ).resolves.toStrictEqual({ action: "search", query: question });
  });
});
