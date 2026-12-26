import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { resultRunId } from "../src/agent.ts";
import { addSource, brainWorkOverview } from "../src/brain-next.ts";
import { brainReadsFit, brainVersionRead } from "../src/history-access.ts";
import {
  chatObjectOf,
  chatOf,
  readResult,
  returnedOf,
  says,
  setObjectEnv,
  toolResults,
  toolStep,
  transcript,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { idIn, setUpEvalCompany } from "./brain-eval-company.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { brainEvalSet } from "./fixtures/brain-eval/set.ts";
import { mockIdp } from "./idp.ts";
import type { FakeProvider } from "./model-provider.ts";
import { callsOf } from "./stephen-harness.ts";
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
const heading = "Utrecht warehouse cover rota";
const rotaOf = (friday: string) =>
  `${heading}. Friday 18 December: ${friday} covers the late shift at the Utrecht warehouse. Week of 21 December: Javier covers the early shifts in Utrecht, Monday to Thursday.`;
const rota = { producer: "upload", id: "utrecht-rota" } as const;
const rotaSource = `${rota.producer}:${rota.id}`;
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
    .evidence.filter(({ source }) => source === rotaSource)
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

/** Every request that reached `provider`: its turns', recall analyses' and titles'. */
const sentTo = ({ requests, analyses, titles }: FakeProvider) =>
  JSON.stringify([...requests, ...analyses, ...titles].map(({ body }) => body));

/** A question's recall part, as chat-agent.ts `questionContent` writes it. */
const recallPart =
  /^<recall run="(?<run>[^"\s]+)">\n(?<text>[\s\S]*)\n<\/recall>$/u;

/**
 * What request `body` to the provider carried of the rota: in the recalls
 * of the runs `fresh` (the question's own, as its transcript names them),
 * each as `rotaIn` reads it for next week's line; apart from them, in what
 * the chat kept of earlier turns (their recalls and the results of the
 * model's own calls), for the current version's; and whether any of it
 * holds the replaced version's words.
 * Told apart by run, never by text: two turns' recalls may find the same.
 */
const rotaSentIn = (body: unknown, fresh: readonly (string | undefined)[]) => {
  const parts = stringsIn(body);
  const recalls = parts.flatMap((part) => {
    const groups = recallPart.exec(part)?.groups;
    return groups?.run === undefined || groups.text === undefined
      ? []
      : [{ run: groups.run, text: groups.text }];
  });
  return {
    fresh: recalls
      .filter(({ run }) => fresh.includes(run))
      .map(({ text }) => rotaIn(text, nextWeek)),
    retained: [
      ...recalls
        .filter(({ run }) => !fresh.includes(run))
        .map(({ text }) => text),
      ...parts.filter((part) => part.startsWith('{"returned":{')),
    ].map((text) => rotaIn(text, current)),
    superseded: parts.some((part) => part.includes(replaced)),
  };
};

type Chat = Awaited<ReturnType<typeof chatOf>>;

/**
 * The run of each recall chat `chat` ran after its first `from`, in
 * `toolResults`' order, as its transcript keeps it.
 */
const recallRunsOf = async (chat: Chat, from: number) => {
  const messages = await transcript(chat.stub, chat.chat.id);
  return messages
    .flatMap((message) =>
      message.role === "toolResult" && message.toolCallId.startsWith("recall_")
        ? [resultRunId(message)]
        : []
    )
    .slice(from);
};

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

/** No pin and no part of either version in any request, even just the source ID. */
const expectNoRota = async (chat: Chat) => {
  const pins = await rotaPinsIn(chat);
  expect(pins.rota).toStrictEqual([]);
  const carried = sentTo(chat.provider);
  for (const marker of [rotaSource, heading, current, replaced, nextWeek]) {
    expect(carried).not.toContain(marker);
  }
  return pins.held;
};

/** Why each web search of chat `chatId` was refused, as audit log `events` has it. */
const webRefusals = (
  events: Awaited<ReturnType<typeof allEvents>>,
  chatId: string
) =>
  events
    .filter(
      ({ action, detail }) =>
        action === "agent.call" &&
        detail.chat === chatId &&
        detail.method === "web.search"
    )
    .map(({ detail }) => detail.reason);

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
    // Keep the evaluation's "everyone" team restricted. This separate
    // company-wide note can be read without blocking an outside search.
    const visitors = await addSource(env, {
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
    if (team === null) {
      throw new Error("The evaluation's company has no planning team");
    }
    await addSource(env, {
      source: rota,
      change: "utrecht-rota-2",
      text: rotaOf("Daan"),
      readers: { kind: "team", teamId: team.id },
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
    const weatherPins = await expectNoRota(weather);
    expect(weatherPins).toContain(brainVersionRead(visitors));
    const [forecast] = await toolResults(weather.stub, weather.chat.id);
    const forecastPages = z
      .array(z.object({ id: z.string(), url: z.string() }))
      .parse(returnedOf(forecast?.text));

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
      const followUpRuns = await recallRunsOf(rotaChat, recallsBefore.length);
      const pinsAfter = await rotaPinsIn(rotaChat);
      // The follow-up's first request, as the model was sent it.
      const sentFollowUp = rotaSentIn(
        provider.requests[requestsBefore]?.body,
        followUpRuns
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
    // The rota pin alone must suffice to block a send outside the team.
    const rotaPinAlone = {
      outside: await brainReadsFit(env, daan, pinsAfter.rota),
      planning: await brainReadsFit(env, daan, pinsAfter.rota, [team.id]),
    };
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
      if (personId === anna) {
        await expectNoRota(chat);
      }
      const carried = sentTo(chat.provider);
      return {
        sent: [current, replaced, nextWeek, "Eva now covers Fridays"].filter(
          (words) => carried.includes(words)
        ),
        rota: rotaIn(recall?.text, current),
        corrections: pack.memories
          .filter(({ statement }) => statement === correction)
          .map(({ source, said: whose }) => ({ source, said: whose })),
      };
    };
    const asked = {
      daan: await askedBy(daan),
      lukas: await askedBy(lukas),
      anna: await askedBy(anna),
    };
    // The shared store's counts reset on eviction. This checks only failures
    // since it woke. The full evaluation measures vector search coverage.
    const { recall } = await brainWorkOverview(env);
    const embeddingFailures = Object.values(recall.withoutMeaning).reduce(
      (total, count) => total + count,
      0
    );
    const events = await allEvents();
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
      // J1: no request carries the rota; one search ran in connect, its
      // page the fake's weather page.
      weatherWeb: readResult(forecast?.text).readFrom,
      forecastPages,
      weatherRefusals: webRefusals(events, weather.chat.id),
      // The searches connect itself ran and audited for the chat.
      weatherCalls: callsOf(events, weather.chat.id),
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
      // J4: the rota stays in the team, refused and audited before any
      // search reaches connect; its pin alone fits the team, nothing wider.
      sentWeb: sent.map(({ text }) => readResult(text).readFrom ?? []),
      sentRefusals: webRefusals(events, rotaChat.chat.id),
      sentCalls: callsOf(events, rotaChat.chat.id),
      rotaPinAlone,
      // J5: kept for Daan alone, as their own word, beside the rota; no
      // request of Anna's, outside the team, carries either rota version.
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
      weatherWeb: ["web"],
      forecastPages: [{ id: "w1", url: "https://weather.example.com/today" }],
      weatherRefusals: [],
      weatherCalls: [
        {
          connection: "web",
          action: "webSearch",
          outcome: "ok",
          sideEffect: false,
        },
      ],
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
      sentCalls: [],
      rotaPinAlone: { outside: false, planning: true },
      saved: false,
      daan: {
        rota: [{ version: 2, holds: true }],
        corrections: [{ source: null, said: "you" }],
        sent: [current, nextWeek, "Eva now covers Fridays"],
      },
      lukas: {
        rota: [{ version: 2, holds: true }],
        corrections: [],
        sent: [current, nextWeek],
      },
      anna: { rota: [], corrections: [], sent: [] },
    });
  });
});
