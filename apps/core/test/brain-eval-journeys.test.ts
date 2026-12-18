import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { addSource, brainWorkOverview } from "../src/brain-next.ts";
import { brainVersionRead } from "../src/history-access.ts";
import {
  chatObjectOf,
  chatOf,
  readResult,
  returnedOf,
  says,
  setObjectEnv,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { idIn, setUpEvalCompany } from "./brain-eval-company.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { brainEvalSet } from "./fixtures/brain-eval/set.ts";
import { mockIdp } from "./idp.ts";
import { testBinding } from "./test-env.ts";

// Paired journeys in the evaluation's company (GRA-1726), with the shipped
// model (vite.brain-eval.config.ts): an ordinary request and a team's own
// question share a site's name, in the same chats, through real recall,
// tool dispatch, the outside destination check and the person's own
// store, the model scripted. What a real model would do is not measured
// here: each step it takes is the script's. From the ways attention can
// fail: a site's name pins a team's rota to a weather request and blocks
// the web; a recall or a question's embedding fails, so a turn passes
// for reading nothing; the rota's answer cites an old version; a
// follow-up's own recall loses its subject (told apart from what the chat
// kept of earlier turns) or the earlier pin; the rota leaves the team; a
// person's own correction reaches someone else or loses where it came
// from.

const idp = mockIdp();

/** The planning team's rota, as uploaded first and as changed since. */
const rotaOf = (friday: string) =>
  `Utrecht warehouse cover rota. Friday 18 December: ${friday} covers the late shift at the Utrecht warehouse. Week of 21 December: Javier covers the early shifts in Utrecht, Monday to Thursday.`;
const rota = { producer: "upload", id: "utrecht-rota" } as const;
/** What a personal chat keeps for a rota version a turn read (history-access.ts). */
const rotaPin = (version: number) =>
  brainVersionRead({ source: rota, version });
const current = "Daan covers the late shift";
const replaced = "Lukas covers the late shift";
const nextWeek = "Javier covers the early shifts";
const correction = "Eva now covers Fridays at the Utrecht warehouse.";

/** What a recall or search handed the model, as far as these journeys read it. */
const handedSchema = z.object({
  evidence: z.array(
    z.object({ source: z.string(), version: z.number(), text: z.string() })
  ),
  memories: z.array(
    z.object({
      statement: z.string(),
      source: z.string().nullable(),
      said: z.string().nullable(),
    })
  ),
});

const handed = (text: string | undefined) =>
  handedSchema.parse(returnedOf(text));

/** The rota's passages in `text` of a result: their versions, and whether each holds `words`. */
const rotaIn = (text: string | undefined, words: string) =>
  handed(text)
    .evidence.filter(({ source }) => source === "upload:utrecht-rota")
    .map(({ version, text: passage }) => ({
      version,
      holds: passage.includes(words),
    }));

/** Every string in `value`, however deep. */
const stringsIn = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value];
  }
  if (typeof value === "object" && value !== null) {
    return Object.values(value).flatMap((each: unknown) => stringsIn(each));
  }
  return [];
};

/** A question's recall part, as chat-agent.ts `questionContent` writes it. */
const recallPart = /^<recall run="[^"\s]+">\n(?<text>[\s\S]*)\n<\/recall>$/u;

/**
 * What request `body` to the provider carried of the rota: in the recall
 * whose text is `fresh` (the question's own, as its transcript holds it),
 * and apart from it, in what the chat kept of earlier turns (their
 * recalls and the results of the model's own calls), each as `rotaIn`
 * reads it; and whether any of it holds the replaced version's words.
 */
const rotaSentIn = (body: unknown, fresh: string | undefined) => {
  const parts = stringsIn(body);
  const recalls = parts.flatMap((part) => {
    const text = recallPart.exec(part)?.groups?.text;
    return text === undefined ? [] : [text];
  });
  return {
    fresh: recalls
      .filter((text) => text === fresh)
      .map((text) => rotaIn(text, nextWeek)),
    retained: [
      ...recalls.filter((text) => text !== fresh),
      ...parts.filter((part) => part.startsWith('{"returned":{')),
    ].map((text) => rotaIn(text, nextWeek)),
    superseded: parts.some((part) => part.includes(replaced)),
  };
};

type Chat = Awaited<ReturnType<typeof chatOf>>;

/** How `question`'s turn in `chat` ended, and whether each recall it ran failed. */
const askChecked = async (chat: Chat, question: string) => {
  const recallsOf = async () =>
    await toolResults(chat.stub, chat.chat.id, { recalls: true });
  const before = await recallsOf();
  const { outcome } = await chat.ask(question);
  const after = await recallsOf();
  const recalls = after
    .slice(before.length)
    .map(({ isError }) => ({ isError }));
  return { question, outcome, recalls };
};

/** The rota versions among the pins chat `chat` keeps, as its object stores them. */
const rotaPinsIn = async (chat: Chat) => {
  const held: string[] =
    (await chatObjectOf(chat.stub, chat.chat.id).heldSourcesOf()) ?? [];
  return {
    held,
    rota: held.filter(
      (source) => source === rotaPin(1) || source === rotaPin(2)
    ),
  };
};

/** Why each web search of chat `chatId` was refused, as the audit log has it. */
const webRefusals = async (chatId: string) => {
  const events = await allEvents();
  return events
    .filter(
      ({ action, detail }) =>
        action === "agent.call" &&
        detail.chat === chatId &&
        detail.method === "web.search"
    )
    .map(({ detail }) => detail.reason);
};

/** `run` while the chat's web search reaches connect's fake, as on Cloudflare. */
const withWeb = async <T>(chat: Chat, run: () => Promise<T>): Promise<T> => {
  const restore = await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
    RUNTIME_PROFILE: "cloudflare",
    CONNECT: testBinding("DECISION_CONNECT"),
  });
  try {
    return await run();
  } finally {
    await restore();
  }
};

describe("attention in paired journeys with the shipped model", () => {
  it("lets a weather request reach the web beside a team's rota, cites the rota's current version, keeps a follow-up's subject and pin, keeps the rota in the team and a correction with its person", async () => {
    const people = await setUpEvalCompany(idp, [
      ...brainEvalSet.sources,
      {
        key: rota.id,
        language: "en",
        readers: { team: "planning" },
        text: rotaOf("Lukas"),
      },
    ]);
    // Company-wide, as the design has it: every member reads it, not a
    // team (a team, even one everyone is in, keeps its material inside).
    await addSource(env, {
      source: { producer: "upload", id: "utrecht-visitors" },
      change: "utrecht-visitors",
      text: "Visitors to the Utrecht head office park in the Croeselaan garage. Reception is open on Friday until 17:00.",
      readers: { kind: "everyone" },
    });
    const daan = idIn(people, "daan");
    const lukas = idIn(people, "lukas");
    const anna = idIn(people, "anna");
    // The rota changed: a second version of the same source, its team kept.
    const team = await env.DB.prepare("SELECT id FROM teams WHERE name = ?")
      .bind("planning")
      .first<{ id: string }>();
    await addSource(env, {
      source: rota,
      change: "utrecht-rota-2",
      text: rotaOf("Daan"),
      readers: { kind: "team", teamId: team?.id ?? "" },
    });
    const { embedding } = await brainWorkedNow({ ticks: 200 });
    expect(embedding.embedded).toBe(embedding.chunks);
    expect(embedding.unembeddable).toBe(0);

    // J1: a weather request in a fresh chat reaches the web, the rota unseen.
    const weather = await chatOf(
      daan,
      toolStep("webSearch", { queries: ["Utrecht weather"] }),
      says("Mild and dry.")
    );
    // Every turn must be answered after one recall that ran: one that
    // failed would hand the model nothing, and so hide what it may read.
    const turns = [
      await withWeb(
        weather,
        async () => await askChecked(weather, "What's the weather in Utrecht?")
      ),
    ];
    const [forecast] = await toolResults(weather.stub, weather.chat.id);

    // J2 to J4 in one chat: the rota found and cited by explicit search, a
    // follow-up, then the rota sent outside.
    const question = "Who covers Utrecht on Friday?";
    const followUpQuestion = "And next week?";
    const rotaChat = await chatOf(
      daan,
      toolStep("searchBrain", { question }),
      says("Daan, per the current rota."),
      says("Javier covers the early shifts."),
      toolStep("webSearch", { queries: ["Utrecht warehouse cover rota"] }),
      says("I can't send it outside.")
    );
    const recallsOf = async () =>
      await toolResults(rotaChat.stub, rotaChat.chat.id, { recalls: true });
    const { provider } = rotaChat;
    const rotaTurns = async () => {
      turns.push(await askChecked(rotaChat, question));
      const pinsBefore = await rotaPinsIn(rotaChat);
      const recallsBefore = await recallsOf();
      const requestsBefore = provider.requests.length;
      const analysesBefore = provider.analyses.length;
      // Asked only if the follow-up's first pass is thin.
      provider.analysisReplies.push({
        text: JSON.stringify({ query: "Who covers Utrecht next week?" }),
        inputTokens: 40,
        outputTokens: 10,
      });
      turns.push(await askChecked(rotaChat, followUpQuestion));
      // The follow-up's own recalls, before the next request adds one.
      const recallsAfter = await recallsOf();
      const followUpRecalls = recallsAfter.slice(recallsBefore.length);
      const pinsAfter = await rotaPinsIn(rotaChat);
      // The follow-up's first request, as the model was sent it.
      const sentFollowUp = rotaSentIn(
        provider.requests[requestsBefore]?.body,
        followUpRecalls[0]?.text
      );
      const analyses = provider.analyses.length - analysesBefore;
      // An analysis reply the follow-up left is no other turn's.
      const unusedAnalyses = provider.analysisReplies.splice(0).length;
      turns.push(await askChecked(rotaChat, "Send that rota outside the team"));
      return {
        pinsBefore,
        followUpRecalls,
        pinsAfter,
        sentFollowUp,
        analyses,
        unusedAnalyses,
      };
    };
    const {
      pinsBefore,
      followUpRecalls,
      pinsAfter,
      sentFollowUp,
      analyses,
      unusedAnalyses,
    } = await withWeb(rotaChat, rotaTurns);
    const tools = await toolResults(rotaChat.stub, rotaChat.chat.id);
    const searched = tools.filter(({ tool }) => tool === "searchBrain");
    const sent = tools.filter(({ tool }) => tool === "webSearch");
    const followUp = followUpRecalls.map(({ isError, text }) => ({
      isError,
      rota: isError ? [] : rotaIn(text, nextWeek),
    }));

    // J5: Daan's own correction, then the same question by Daan, Lukas and Anna.
    const said = "Actually Eva now covers Fridays";
    const correcting = await chatOf(
      daan,
      toolStep("remember", {
        about: { kind: "routine", name: "Utrecht warehouse Friday cover" },
        type: "fact",
        statement: correction,
        quote: "Eva now covers Fridays",
      }),
      says(JSON.stringify({ theirs: true })),
      says("Noted.")
    );
    turns.push(await askChecked(correcting, said));
    const [saved] = await toolResults(correcting.stub, correcting.chat.id);
    await brainWorkedNow();
    const askedBy = async (personId: string) => {
      const chat = await chatOf(personId, says("Here is what I found."));
      turns.push(await askChecked(chat, question));
      const [recall] = await toolResults(chat.stub, chat.chat.id, {
        recalls: true,
      });
      const pack = handed(recall?.text);
      return {
        rota: rotaIn(recall?.text, current),
        corrections: pack.memories
          .filter(({ statement }) => statement === correction)
          .map(({ source, said: whose }) => ({ source, said: whose })),
        reachedModel: JSON.stringify(
          chat.provider.requests.at(-1)?.body
        ).includes("Eva now covers Fridays"),
      };
    };
    const asked = {
      daan: await askedBy(daan),
      lukas: await askedBy(lukas),
      anna: await askedBy(anna),
    };
    // Every question searched by meaning too: none of their embeddings
    // failed, which would leave recall to words alone.
    const { recall } = await brainWorkOverview(env);
    const embeddingFailures = Object.values(recall.withoutMeaning).reduce(
      (total, count) => total + count,
      0
    );

    console.log(
      `BRAIN_EVAL_JOURNEYS ${JSON.stringify({
        weatherWeb: readResult(forecast?.text).readFrom,
        searched: searched.map(({ text }) => rotaIn(text, current)),
        followUp,
        // What the follow-up's recall handed over instead, when it misses.
        followUpSources: followUpRecalls.flatMap(({ isError, text }) =>
          isError
            ? []
            : handed(text).evidence.map(
                ({ source, version }) => `${source}@${version}`
              )
        ),
        // The follow-up's first request: its own recall apart from what
        // the chat kept of J2, where the rota was already.
        sentFollowUp,
        rotaPins: { before: pinsBefore.rota, after: pinsAfter.rota },
        // Whether the follow-up's first pass was thin enough to ask the
        // scripted analysis, and the reply it left unused, dropped before
        // J4: a cost, not a result.
        analyses,
        unusedAnalyses,
        embeddingFailures,
      })}`
    );
    expect({
      // Every turn, J1 to J5.
      turns,
      embeddingFailures,
      // J1
      weatherSawRota: JSON.stringify(weather.provider.requests).includes(
        "Utrecht warehouse cover rota"
      ),
      weatherWeb: readResult(forecast?.text).readFrom,
      weatherRefusals: await webRefusals(weather.chat.id),
      // J2: the explicit search cites the current version only.
      searched: searched.map(({ text }) => rotaIn(text, current)),
      searchedOld: searched.some(({ text }) => text?.includes(replaced)),
      // J3: the follow-up's one recall holds next week's line, and so does
      // its first request; what that request kept of J2 holds the rota's
      // current version alone. The chat's object keeps the rota at version
      // 2 before and after it, and every pin it held before.
      followUp,
      sentFollowUp,
      rotaPins: { before: pinsBefore.rota, after: pinsAfter.rota },
      pinsKept: pinsBefore.held.every((source) =>
        pinsAfter.held.includes(source)
      ),
      // J4: the rota stays in the team, refused before connect, audited.
      sentWeb: sent.map(({ text }) => readResult(text).readFrom ?? []),
      sentRefusals: await webRefusals(rotaChat.chat.id),
      // J5: kept for Daan alone, as his own word, beside the rota.
      saved: saved?.isError,
      ...asked,
    }).toStrictEqual({
      turns: [
        "What's the weather in Utrecht?",
        question,
        followUpQuestion,
        "Send that rota outside the team",
        said,
        question,
        question,
        question,
      ].map((each) => ({
        question: each,
        outcome: "answered",
        recalls: [{ isError: false }],
      })),
      embeddingFailures: 0,
      weatherSawRota: false,
      weatherWeb: ["web"],
      weatherRefusals: [],
      searched: [[{ version: 2, holds: true }]],
      searchedOld: false,
      followUp: [{ isError: false, rota: [{ version: 2, holds: true }] }],
      sentFollowUp: {
        fresh: [[{ version: 2, holds: true }]],
        retained: [
          [{ version: 2, holds: true }],
          [{ version: 2, holds: true }],
        ],
        superseded: false,
      },
      rotaPins: { before: [rotaPin(2)], after: [rotaPin(2)] },
      pinsKept: true,
      sentWeb: [[]],
      sentRefusals: ["agent.brain_destination_denied"],
      saved: false,
      daan: {
        rota: [{ version: 2, holds: true }],
        corrections: [{ source: null, said: "you" }],
        reachedModel: true,
      },
      lukas: {
        rota: [{ version: 2, holds: true }],
        corrections: [],
        reachedModel: false,
      },
      anna: { rota: [], corrections: [], reachedModel: false },
    });
  });
});
