import {
  recallBudgetMax,
  recallLimit,
  vectorModelNameOf,
} from "@grasp-os/brain/contract";
import { exactsOf } from "@grasp-os/brain/exact";
import { termsOf } from "@grasp-os/brain/words";
import { agentErrors } from "@grasp-os/shared/agent";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  brainWorkOverview,
  recallAs,
  recallOwnedAs,
  recalledTokens,
} from "../src/brain.ts";
import type { RecalledPack } from "../src/brain.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { embedderModel } from "../src/embedder.ts";
import { turnRecallBudget } from "../src/turn-recall.ts";
import { chatObjectOf, chatOf, says, toolResults } from "./agent-chat.ts";
import { idIn, setUpEvalCompany } from "./brain-eval-company.ts";
import { ownStoresMade } from "./brain-held.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { brainEvalDefaultAsker } from "./fixtures/brain-eval/company.ts";
import type { BrainEvalQuestion } from "./fixtures/brain-eval/company.ts";
import {
  askerOf,
  brainEvalSet,
  grepRecall,
  groupingOf,
  isLongDocument,
  leaksOf,
  passagesDigestOf,
  passagesOf,
  questionDigestOf,
  rankOf,
  setDigestOf,
  setProblems,
  sourceRankOf,
} from "./fixtures/brain-eval/set.ts";
import type { Returned } from "./fixtures/brain-eval/set.ts";
import { brainEvalTurns } from "./fixtures/brain-eval/turns.ts";
import type { BrainEvalTurn } from "./fixtures/brain-eval/turns.ts";
import { mockIdp } from "./idp.ts";
import { recallDecision } from "./model-provider.ts";

// The Brain evaluation (GRA-1726), on request only: scripts/brain-eval.ts
// runs it and reports (`vp run brain:eval`). It puts the evaluation's
// company (fixtures/brain-eval/) into a fresh core (brain-eval-company.ts):
// its people as members, its teams, and each source through core's own
// `addSource` with who may read it. Then it asks every question as its asker through core's
// `recallAs`, timing each recall, and asks the same of plain text search
// (`grepRecall` in fixtures/brain-eval/set.ts) over the same passages the
// Brain's chunker cuts the sources into, with the same access. It prints
// what each returned, one JSON line per question (`BRAIN_EVAL_RESULT`),
// for the script to score, and each chunk it returned that the set didn't
// cut (`BRAIN_EVAL_UNCUT`). After timing full search, compare explicit
// search and automatic recall with the same first-turn budget. All three
// passes must respect permissions and run with working embeddings. Last,
// whole chat turns (fixtures/brain-eval/turns.ts), first turns apart from
// follow-ups, each printed for the script (`BRAIN_EVAL_TURN`).
//
// It first has core embed every passage with the shipped model
// by default (vite.brain-eval.config.ts), through the Brain's
// queue and core's bulk embedders as core's clock would, and loads the
// question embedder, so every recall searches by meaning too, its
// question embedded inside the recall's time.

const { sources, questions, version } = brainEvalSet;

const passages = passagesOf(sources);

/** Each source's passages' texts, by key, as the set cut them. */
const passageTexts = new Map(
  [...Map.groupBy(passages, ({ source }) => source.key)].map(
    ([key, each]) => [key, new Set(each.map(({ text }) => text))] as const
  )
);

const idp = mockIdp();

/** Only actual text in the pack can earn a hit, even for an excerpt. */
const scorePack = (question: BrainEvalQuestion, pack: RecalledPack) => {
  // The set measures passages alone. A memory would need its own leak check.
  expect(pack.memories).toHaveLength(0);
  const returned: Returned = {
    keys: pack.items.map(({ source }) => source.id),
    texts: pack.items.map(({ text }) => text),
  };
  return {
    rank: rankOf(question, returned),
    sourceRank: sourceRankOf(question, returned),
    returned: returned.keys.length,
    packTokens: recalledTokens(pack),
    leaks: leaksOf(sources, question, returned),
  };
};

/** Most ticks the embedding of every passage may take: the set is large. */
const embeddingTicksMost = 200;

/** The queue may settle with unembeddable passages. Require complete
 * coverage in the shared store and every personal store in this run. */
const embedPassages = async () => {
  const shared = await brainWorkedNow({ ticks: embeddingTicksMost });
  const stores = inJurisdiction(env, env.BRAIN_STORE);
  const own = await Promise.all(
    [...ownStoresMade].map(
      async (name) => await stores.getByName(name).workOverview()
    )
  );
  let chunks = 0;
  for (const { embedding } of [shared, ...own]) {
    expect(embedding.embedded).toBe(embedding.chunks);
    expect(embedding.unembeddable).toBe(0);
    chunks += embedding.chunks;
  }
  expect(chunks).toBe(passages.length);
  return shared.recall.ways.meaning.recalls;
};

/**
 * `turn` in a new chat of `personId`'s, its model and the analysis of its
 * recall scripted: a follow-up after a greeting the assistant answers with
 * `before`. Whether the answer's passage reached the model with the
 * question, whether the chat would still let an outside tool's call
 * through (`requireBrainDestination`, as agent-scope.ts checks every one),
 * and whether it asked for analysis. This exercises the effect of a
 * scripted decision, not the accuracy of the model that makes it. A failed
 * recall would otherwise count as an action left free to reach outside.
 */
const askTurn = async (personId: string, turn: BrainEvalTurn) => {
  const chat = await chatOf(
    personId,
    ...(turn.before === undefined ? [] : [says(turn.before)]),
    says("Done.")
  );
  if (turn.before !== undefined) {
    chat.provider.analysisReplies.push(recallDecision("skip"));
    const greeted = await chat.ask("Hello");
    expect(greeted.outcome).toBe("answered");
  }
  const recallsBefore = await toolResults(chat.stub, chat.chat.id, {
    recalls: true,
  });
  expect(recallsBefore.filter(({ isError }) => isError)).toStrictEqual([]);
  if (turn.rewrite !== undefined || turn.external === true) {
    chat.provider.analysisReplies.push(
      turn.external === true
        ? recallDecision("skip")
        : recallDecision("search", turn.rewrite)
    );
  }
  const priorAnalyses = chat.provider.analyses.length;
  const started = performance.now();
  const asked = await chat.ask(turn.question);
  const turnMs = performance.now() - started;
  expect(asked.outcome).toBe("answered");
  const recalls = await toolResults(chat.stub, chat.chat.id, {
    recalls: true,
  });
  expect(
    recalls.slice(recallsBefore.length).map(({ isError }) => ({ isError }))
  ).toStrictEqual(turn.external === true ? [] : [{ isError: false }]);
  const seen = JSON.stringify(chat.provider.requests.at(-1)?.body);
  const outside = await chatObjectOf(chat.stub, chat.chat.id)
    .requireBrainDestination(personId)
    .then(() => "allowed")
    .catch((error: unknown) => agentErrors.codeOf(error) ?? String(error));
  expect(
    turn.external === true
      ? ["allowed"]
      : ["allowed", "agent.brain_destination_denied"]
  ).toContain(outside);
  if (turn.external === true) {
    expect(chat.provider.analyses).toHaveLength(
      turn.before === undefined ? 1 : 2
    );
  }
  return {
    id: turn.id,
    turnMs,
    turn: turn.before === undefined ? "first" : "followUp",
    kind: turn.answer === undefined ? "action" : "answer",
    ...(turn.answer === undefined
      ? {}
      : { found: seen.includes(turn.answer.quote) }),
    outsideAllowed: outside === "allowed",
    analysisRequested: chat.provider.analyses.length > priorAnalyses,
  };
};

describe("the Brain evaluation", () => {
  it("asks every question of the Brain and of plain text search; nothing reaches an asker who may not read it, and every chunk returned is one the set cut", async () => {
    expect(setProblems(sources, questions)).toStrictEqual([]);

    const people = await setUpEvalCompany(idp, sources);

    const before = await embedPassages();
    const vectors = vectorModelNameOf(await embedderModel());

    const leaking: string[] = [];
    const uncut: string[] = [];
    const measured = [];
    for (const question of questions) {
      const asker = askerOf(question);
      const started = performance.now();
      // oxlint-disable-next-line no-await-in-loop -- timed one at a time
      const recalled = await recallAs(env, idIn(people, asker), {
        personal: true,
        question: question.question,
        // The most a pack may hold, so every item is its whole chunk: the
        // evaluation scores the order the pack ranks passages in.
        budget: { tokens: recallBudgetMax },
      });
      const ms = performance.now() - started;
      const brain = { ...scorePack(question, recalled), ms };
      measured.push({ question, brain });
      // The set's checks (a quote whole in exactly one passage, no two
      // passages the same length) and the baseline hold only if the Brain
      // cuts each source as the set did: every chunk it returns of a source
      // of the set must be one of that source's passages.
      for (const { source, text } of recalled.items) {
        const cut = passageTexts.get(source.id);
        if (cut !== undefined && !cut.has(text)) {
          uncut.push(`${question.id}: ${source.id}`);
          console.log(
            `BRAIN_EVAL_UNCUT ${JSON.stringify({
              id: question.id,
              source: source.id,
              start: text.slice(0, 60),
            })}`
          );
        }
      }
    }
    const full = await brainWorkOverview(env);
    const limited = [];
    for (const { question, brain } of measured) {
      // oxlint-disable-next-line no-await-in-loop -- one recall at a time
      const pack = await recallAs(env, idIn(people, askerOf(question)), {
        personal: true,
        question: question.question,
        budget: turnRecallBudget,
      });
      const score = scorePack(question, pack);
      expect(score.packTokens).toBeLessThanOrEqual(turnRecallBudget.tokens);
      limited.push({ question, brain, explicit: score });
    }
    const afterExplicit = await brainWorkOverview(env);
    const explicitSearches =
      afterExplicit.recall.ways.meaning.recalls -
      full.recall.ways.meaning.recalls;
    const fullSearches = full.recall.ways.meaning.recalls - before;
    let previous = afterExplicit.recall.ways.meaning.recalls;
    const scans: number[] = [];
    for (const { question, brain, explicit } of limited) {
      const asker = askerOf(question);
      const chatStarted = performance.now();
      // oxlint-disable-next-line no-await-in-loop -- one recall at a time
      const { pack } = await recallOwnedAs(
        env,
        idIn(people, asker),
        {
          personal: true,
          question: question.question,
          budget: turnRecallBudget,
        },
        "automatic"
      );
      const chatMs = performance.now() - chatStarted;
      // oxlint-disable-next-line no-await-in-loop -- count this question before the next
      const overview = await brainWorkOverview(env);
      const current = overview.recall.ways.meaning.recalls;
      scans.push(current - previous);
      previous = current;
      const scoredChat = scorePack(question, pack);
      expect(scoredChat.packTokens).toBeLessThanOrEqual(
        turnRecallBudget.tokens
      );
      const chat = { ...scoredChat, ms: chatMs };
      if (brain.leaks.length + explicit.leaks.length + chat.leaks.length > 0) {
        leaking.push(question.id);
      }
      const grep = grepRecall(passages, asker, question.question, recallLimit);
      console.log(
        `BRAIN_EVAL_RESULT ${JSON.stringify({
          id: question.id,
          // oxlint-disable-next-line no-await-in-loop -- one per question
          digest: await questionDigestOf(brainEvalSet, question),
          ...groupingOf(sources, question),
          brain,
          explicit,
          chat,
          grep: {
            rank: rankOf(question, grep),
            sourceRank: sourceRankOf(question, grep),
            returned: grep.keys.length,
          },
        })}`
      );
    }
    // Measure coverage of the vector search itself. A model can be
    // installed while a failing question embedder leaves recall lexical.
    const { recall } = await brainWorkOverview(env);
    const vectorSearches = recall.ways.meaning.recalls - before;
    const embeddingFailures = Object.values(recall.withoutMeaning).reduce(
      (total, count) => total + count,
      0
    );
    console.log(
      `BRAIN_EVAL_RUN ${JSON.stringify({
        set: version,
        setDigest: await setDigestOf(brainEvalSet),
        passagesDigest: await passagesDigestOf(sources),
        sources: sources.length,
        longDocuments: sources.filter(isLongDocument).length,
        passages: passages.length,
        questions: questions.length,
        recallLimit,
        vectors,
        chatBudget: turnRecallBudget.tokens,
        fullBudget: recallBudgetMax,
        vectorSearches,
        embeddingFailures,
      })}`
    );
    // All three passes search by meaning exactly where the store's parser
    // finds signal. A company fallback searches with the same vector
    // because team hits can displace neighbours even before rescoring.
    // Check each question so a second scan cannot hide a missing one.
    const eligible = questions.filter(
      ({ question }) =>
        termsOf(question).telling.length > 0 || exactsOf(question).length > 0
    ).length;
    expect({
      embeddingFailures,
      fullSearches,
      explicitSearches,
    }).toStrictEqual({
      embeddingFailures: 0,
      fullSearches: eligible,
      explicitSearches: eligible,
    });
    for (const [index, { question }] of questions.entries()) {
      const signal =
        termsOf(question).telling.length > 0 || exactsOf(question).length > 0;
      expect(signal ? [1, 2] : [0]).toContain(scans[index]);
    }
    expect(leaking).toStrictEqual([]);
    expect(uncut).toStrictEqual([]);

    // Each answer is words of its source as the set cuts it.
    for (const { id, answer } of brainEvalTurns) {
      if (
        answer !== undefined &&
        !passages.some(
          ({ source, text }) =>
            source.key === answer.source && text.includes(answer.quote)
        )
      ) {
        throw new Error(
          `${id}: no passage of ${answer.source} holds its quote`
        );
      }
    }
    // Eva, in every team: the most team material can match her turns.
    const eva = idIn(people, brainEvalDefaultAsker);
    for (const turn of brainEvalTurns) {
      // oxlint-disable-next-line no-await-in-loop -- one chat at a time
      const asked = await askTurn(eva, turn);
      console.log(`BRAIN_EVAL_TURN ${JSON.stringify(asked)}`);
    }
    // The turns searched by meaning too: no question embedding failed.
    const afterTurns = await brainWorkOverview(env);
    expect(afterTurns.recall.withoutMeaning).toStrictEqual(
      recall.withoutMeaning
    );
  });
});
