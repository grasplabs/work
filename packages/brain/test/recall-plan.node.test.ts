import { createBrainClient, searchedPartsOf } from "@grasp-os/brain";
import type { RecallModel } from "@grasp-os/brain";
import { describe, expect, it, vi } from "vite-plus/test";

import { decide } from "./recall-decision.ts";

describe("planning recall with a host's model", () => {
  it.each(["", "  \t\n "])(
    "skips blank input %j even after the decision deadline",
    async (question) => {
      const unexpected = vi.fn<() => never>(() => {
        throw new Error("Blank input cannot start a decision or search");
      });
      const client = createBrainClient(unexpected);
      await expect(
        client.recall({
          question,
          decisionDeadline: 0,
          model: unexpected,
          beforeSearch: unexpected,
          scope: unexpected,
          fallbackOnDefer: true,
          budget: { tokens: 1000 },
        })
      ).resolves.toStrictEqual({ action: "skip" });
      expect(unexpected).not.toHaveBeenCalled();
    }
  );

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
      await decide({ question, history: [{ role: "user", content }] }, model);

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
    const plan = await decide(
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

  it.each([
    ["under", (mail: string, ask: string) => `${mail}\n\n${ask}`],
    ["above", (mail: string, ask: string) => `${ask}\n\n${mail}`],
  ])(
    "reads and searches what is asked %s a long pasted mail",
    async (_place, message) => {
      const ask = "What did we agree with them about storage?";
      const mail = `Dear all, ${"the crane comes later. ".repeat(200)}Regards, Ana`;
      const read: string[] = [];
      const plan = await decide(
        { question: message(mail, ask) },
        async ({ input }) => {
          read.push(input.latest);
          return await Promise.resolve({ action: "search", query: null });
        }
      );
      if (plan.action !== "search") {
        throw new Error("Expected a search");
      }
      expect(read).toHaveLength(1);
      for (const part of [ask, "Dear all", "Regards, Ana"]) {
        expect(read[0]).toContain(part);
      }
      // Each search asks for its first words only, so each end has its own.
      expect(
        [plan.query, plan.resolved ?? ""].some((text) =>
          text.slice(0, 200).includes(ask)
        )
      ).toBeTruthy();
    }
  );

  it.each([
    [
      "the cut falls inside an ID",
      `ORDER-2026-778812 ${"=".repeat(480)} Regards, Ana`,
      `${"=".repeat(480)} Regards, Ana`,
    ],
    ["it is a file's bytes", "QUJD".repeat(750), undefined],
  ])(
    "searches a long message's closing by whole words when %s",
    async (_how, end, closing) => {
      const plan = await decide(
        { question: `${"the crane comes later. ".repeat(100)}${end}` },
        async () => await Promise.resolve({ action: "search", query: null })
      );
      expect(plan).toMatchObject({ action: "search" });
      expect("resolved" in plan ? plan.resolved : undefined).toBe(closing);
    }
  );

  it("defers to explicit retrieval if the model fails before deciding", async () => {
    await expect(
      decide(
        { question: "Thanks!" },
        async () => await Promise.reject(new Error("offline"))
      )
    ).resolves.toStrictEqual({ action: "defer", reason: "unavailable" });
  });

  it("bounds the visible request even when showing hidden characters expands it", async () => {
    const question = `Thanks! ${"\u{E0041}".repeat(250)} Bye!`;
    const read: string[] = [];
    const plan = await decide({ question }, async ({ input }) => {
      read.push(input.latest);
      return await Promise.resolve({ action: "skip", query: null });
    });
    expect(plan).toStrictEqual({ action: "skip" });
    expect(read).toStrictEqual([
      expect.stringMatching(/^Thanks! \\u\{E0041\}.*Bye!$/u),
    ]);
    expect(read[0]?.length).toBeLessThanOrEqual(2000);
  });

  it("preserves exact phrases and identifiers across changes of case and quotation marks", async () => {
    const question = "What about “early delivery” for inv-2231?";
    const history = [
      { role: "assistant" as const, content: "Check the supplier agreement?" },
    ];
    const resolved = 'Supplier agreement "Early Delivery" INV-2231';
    const plan = await decide(
      { question, history },
      async () => await Promise.resolve({ action: "search", query: resolved })
    );
    expect(plan).toStrictEqual({ action: "search", query: question, resolved });
  });

  it("keeps a phrase search when a proposed subject drops its quotes", async () => {
    const question = "What about “early delivery”?";
    const plan = await decide(
      {
        question,
        history: [
          { role: "assistant", content: "Check the supplier agreement?" },
        ],
      },
      async () =>
        await Promise.resolve({
          action: "subject",
          query: "supplier agreement early delivery",
        })
    );
    expect(plan).toStrictEqual({ action: "search", query: question });
  });

  it.each([
    "And on 15 March?",
    "Yes, and INV-2231?",
    "What about “early delivery”?",
  ])(
    "retains a reference missing from the proposed subject of %s",
    async (question) => {
      const plan = await decide(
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

  it.each([
    ["literal escape", "Yes \\u{1234}", "Look up the order?", "Yes \\u{1234}"],
    ["direction mark", "Yes\u202Eplease", "Look up the order?", "Yes please"],
    ["symbols only", "Yes please", "Look up the order?", "👍"],
    [
      "shown tag",
      "Yes please\u{E0041}",
      "Look up the order?",
      "Yes please\\u{E0041}",
    ],
    ["blank history", "Yes please!", "   ", "invented"],
    ["punctuation", "Yes please!", "Look up the order?", "Yes, PLEASE"],
    ["emoji", "Yes please 👍", "Look up the order?", "Yes please"],
    [
      "tag character",
      "Yes please\u{E0041}",
      "Look up the order?",
      "Yes please",
    ],
    [
      "zero-width space",
      "Yes pl\u200Bease",
      "Look up the order?",
      "Yes please",
    ],
  ])(
    "defers an unresolved subject (%s)",
    async (_case, question, content, query) => {
      await expect(
        decide(
          {
            question,
            history: [{ role: "assistant", content }],
          },
          async () => await Promise.resolve({ action: "subject", query })
        )
      ).resolves.toStrictEqual({ action: "defer", reason: "invalid" });
    }
  );

  it("refuses a decision carrying a reader or dropping the original subject without context", async () => {
    const question = "この記録の期限は？";
    const plan = await decide(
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
      decide(
        { question },
        async () =>
          await Promise.resolve({
            action: "subject",
            query: "invented",
          })
      )
    ).resolves.toStrictEqual({ action: "defer", reason: "invalid" });
  });
});

describe("the parts a long text is searched in", () => {
  it("fills each part with what a search counts, from the end, and loses no word", () => {
    const words = Array.from({ length: 40 }, (_, i) => `pallet${i}`);
    expect(searchedPartsOf(`${words.join(" ")}\n`)).toStrictEqual([
      words.slice(0, 8).join(" "),
      words.slice(8, 24).join(" "),
      words.slice(24).join(" "),
    ]);
  });

  it("keeps a short text whole", () => {
    expect(
      searchedPartsOf("The grinder keeps rattling, warranty?")
    ).toStrictEqual(["The grinder keeps rattling, warranty?"]);
  });

  it("returns no parts for blank input and stays linear on repeated stop words and CJK", () => {
    expect(searchedPartsOf("   \n\t ")).toStrictEqual([]);
    const start = performance.now();
    const stop = searchedPartsOf("a ".repeat(5000));
    const mixed = searchedPartsOf(`${"à ".repeat(999)}中`);
    expect({
      stopParts: stop.length,
      mixedParts: mixed.length,
      fast: performance.now() - start < 250,
    }).toStrictEqual({ stopParts: 1, mixedParts: 1, fast: true });
  });
});
