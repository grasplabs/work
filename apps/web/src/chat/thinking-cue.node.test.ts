import { describe, expect, it } from "vite-plus/test";

import { thinkingCueOf } from "./thinking-cue.ts";
import { latestThoughtTitle } from "./thoughts.ts";

const thought = (text: string, streaming = true) => ({
  kind: "thought" as const,
  text,
  streaming,
});

describe(thinkingCueOf, () => {
  it.each([
    // What something is.
    ["Tell me more about Notion", "about", "Notion"],
    ["Hi Grasp, can you please tell me about Notion?", "about", "Notion"],
    ["Tell me more about @Notion please", "about", "Notion"],
    ["What is Stripe?", "about", "Stripe"],
    ["What is IT support?", "about", "IT support"],
    ["Explain the Q3 report", "about", "the Q3 report"],
    ["Vertel me meer over Notion", "about", "Notion"],
    ["Kun je me vertellen over Notion?", "about", "Notion"],
    ["Vertel me alles over het contract", "about", "het contract"],
    ["Erklär mir Notion", "about", "Notion"],
    ["Kannst du mir mehr über HubSpot erzählen?", "about", "HubSpot"],
    ["Cuéntame sobre Notion", "about", "Notion"],
    ["¿Qué es Stripe?", "about", "Stripe"],
    ["Parle-moi de Notion", "about", "Notion"],
    ["Qu’est-ce que Notion ?", "about", "Notion"],
    // Side by side.
    ["Compare Notion and Confluence", "compare", "Notion and Confluence"],
    ["Notion vs Linear", "compare", "Notion vs Linear"],
    ["Vergelijk Notion met Linear", "compare", "Notion met Linear"],
    [
      "What's the difference between Slack and Teams?",
      "compare",
      "Slack and Teams",
    ],
    // Written for someone.
    ["Draft an email to Sophie", "draft", "Sophie"],
    ["Draft an email to Sophie about the Q3 launch", "draft", "Sophie"],
    ["Write a message to Marc", "draft", "Marc"],
    ["Reply to the team", "draft", "the team"],
    ["Schrijf een mail aan Sophie", "draft", "Sophie"],
    ["Schreib eine E-Mail an Sophie", "draft", "Sophie"],
    ["Escribe un correo a Sofía", "draft", "Sofía"],
    ["Écris un message à Zoé", "draft", "Zoé"],
    ["Draft an email", "draft", undefined],
    ["Write an email to say we are late", "draft", undefined],
    // Made short.
    ["Summarize Q3 financials", "summarize", "Q3 financials"],
    ["Vat de meeting samen", "summarize", "de meeting"],
    ["Fasse den Bericht zusammen", "summarize", "Bericht"],
    ["Résume le rapport", "summarize", "le rapport"],
    ["Summarize this", "summarize", undefined],
    // Looked up.
    ["Find Kenneth's email", "find", "Kenneth's email"],
    ["Check our Notion onboarding", "find", "Notion onboarding"],
    [
      "Zoek het contract van Brightwater",
      "find",
      "het contract van Brightwater",
    ],
    ["Such nach dem Vertrag", "find", "Vertrag"],
    ["Find the one Kenneth signed last year in March", "find", undefined],
    // The one name a question holds.
    ["When did the company start with HubSpot?", "genericTopic", "HubSpot"],
    ["Tell me more about how HubSpot works", "genericTopic", "HubSpot"],
  ])("reads %j as %s of %j", (question, intent, topic) => {
    expect(thinkingCueOf(question)).toStrictEqual({ intent, topic });
  });

  it.each([
    undefined,
    "",
    "hi",
    "ok",
    "yes",
    "ja graag",
    "thanks",
    "go deeper",
    // Said of something else, or of who asks.
    "tell me more about it",
    "Vertel me meer over dit",
    "Erklär mir das",
    "Explique-moi ça",
    "Tell me about me",
    "What is going on?",
    "What is 2 + 2?",
    "TELL ME ABOUT IT",
    "Can you plan a call on Monday?",
    "Did Acme ever sign with Brightwater?",
    // Pasted or private.
    "Summarize https://example.com/report",
    "What is www.example.com",
    "Find sophie@example.com",
    "Explain `useEffect`",
    'Explain {"a": 1}',
    "Check token a1b2c3d4e5f6a7b8c9d0",
    "Check sk_live_abc",
    "Summarize Notion\nand everything under it",
    `Tell me about Notion ${"and more ".repeat(30)}`,
  ])("says nothing of %j", (question) => {
    expect(thinkingCueOf(question)).toBeUndefined();
  });
});

describe(latestThoughtTitle, () => {
  it("gives the newest whole title of the thought still arriving, as plain words", () => {
    expect([
      latestThoughtTitle([
        thought(
          "**Reading the question**\n\nFirst.\n\n**Comparing `options`:**"
        ),
      ]),
      // The next one, its end not here yet.
      latestThoughtTitle([thought("**Comparing options**\n\nSo.\n\n**Writ")]),
      latestThoughtTitle([
        thought("**Comparing options**\n\n```md\n**Not a title**\n```\n"),
      ]),
      latestThoughtTitle([
        thought(
          "**Considering how each of the workspace tools handles permissions**"
        ),
      ]),
    ]).toStrictEqual([
      "Comparing options",
      "Comparing options",
      "Comparing options",
      "Considering how each of the workspace tools handles…",
    ]);
  });

  it("gives none without a title, nor once the thought is whole", () => {
    expect([
      latestThoughtTitle([]),
      latestThoughtTitle([thought("Two and **two** make four.")]),
      latestThoughtTitle([thought("**Comparing options**", false)]),
    ]).toStrictEqual([undefined, undefined, undefined]);
  });
});
