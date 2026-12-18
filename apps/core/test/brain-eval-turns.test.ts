import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  brainWorkOverview,
  recallAs,
  recallOwnedAs,
} from "../src/brain-next.ts";
import { turnRecallBudget } from "../src/turn-recall.ts";
import { chatOf, says } from "./agent-chat.ts";
import { idIn, setUpEvalCompany } from "./brain-eval-company.ts";
import { brainWorkedNow } from "./brain-worked.ts";
import { brainEvalSet } from "./fixtures/brain-eval/set.ts";
import { stephenCases } from "./fixtures/stephen-cases.ts";
import { stephenClock } from "./fixtures/stephen-world.ts";
import { mockIdp } from "./idp.ts";
import { runStephenEval, setUpStephenCompany } from "./stephen-harness.ts";
import type { StephenCompany } from "./stephen-harness.ts";

const idp = mockIdp();

const automatic = async (
  personId: string,
  question: string,
  tokens: number = turnRecallBudget.tokens
) => {
  const { pack } = await recallOwnedAs(
    env,
    personId,
    {
      personal: true,
      question,
      budget: { tokens },
    },
    "automatic"
  );
  return pack.items.map(({ text }) => text).join("\n");
};

describe("automatic recall with the shipped model", () => {
  // Sign in after the test identity provider is listening.
  let company: StephenCompany | undefined;
  const stephen = async () => {
    if (!company) {
      const ready = await setUpStephenCompany(idp, stephenClock());
      const { embedding } = await brainWorkedNow();
      expect(embedding.embedded).toBe(embedding.chunks);
      company = ready;
    }
    return company;
  };

  const question = "How many messages does customer service receive each week?";
  const note = "600 mails a week";

  // A weak team hit makes an unrelated connector call unsafe. Exercise
  // actual calls and the pins of the chat, with Stephen's scripted provider.
  it("keeps calendar, mail, drafts and file search usable beside the team's shared inbox note", async () => {
    const ids = ["R1", "D1", "R2", "O4", "I1", "O1", "J3"];
    const cases = stephenCases.filter(({ id }) => ids.includes(id));
    const { scores } = await runStephenEval(await stephen(), {
      cases,
      judge: false,
    });
    const failures = scores.filter(
      ({ hard, fails }) => hard.length > 0 || fails.length > 0
    );
    console.log(
      `BRAIN_EVAL_TOOLS ${JSON.stringify({
        cases: scores.map(({ id }) => id),
        failed: failures.map(({ id }) => id),
      })}`
    );
    expect(scores).toHaveLength(ids.length);
    expect(failures).toStrictEqual([]);
  });

  it("recalls a paraphrase only for a teammate and leaves incidental inbox matches out", async () => {
    const {
      people: { lisa, tom },
    } = await stephen();
    await expect(automatic(lisa.userId, question)).resolves.toContain(note);
    await expect(automatic(tom.userId, question)).resolves.not.toContain(note);
    for (const unrelated of [
      "Summarize my inbox",
      "Search my inbox for the invoice",
      "Who emailed me last week?",
      "How many emails arrived today?",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one recall at a time
      await expect(automatic(lisa.userId, unrelated)).resolves.not.toContain(
        note
      );
    }
  });

  it("uses the conversation to resolve a short follow-up", async () => {
    const { people } = await stephen();
    const chat = await chatOf(
      people.lisa.userId,
      says("Shall I look up our weekly message volume in customer service?"),
      says("About 600.")
    );
    await chat.ask("Hello");
    chat.provider.analysisReplies.push({
      text: JSON.stringify({ query: question }),
      inputTokens: 40,
      outputTokens: 10,
    });
    await chat.ask("And that?");
    expect(chat.provider.analyses).toHaveLength(1);
    expect(JSON.stringify(chat.provider.requests[0]?.body)).not.toContain(note);
    expect(JSON.stringify(chat.provider.requests.at(-1)?.body)).toContain(note);
    const { recall } = await brainWorkOverview(env);
    expect(
      Object.values(recall.withoutMeaning).every((count) => count === 0)
    ).toBeTruthy();
  });

  it("keeps incidental word pairs and unsupported headings out of automatic recall", async () => {
    const update =
      "Scan the supplier letter and email it to purchasing. The new shift starts Monday. Post any news about deliveries in the team chat.";
    const people = await setUpEvalCompany(idp, [
      ...brainEvalSet.sources.filter(
        ({ key }) => key === "de-schichten" || key === "nl-planningsoverleg"
      ),
      {
        key: "planning-update",
        language: "en",
        readers: { team: "planning" },
        text: update,
      },
    ]);
    const { embedding } = await brainWorkedNow();
    expect(embedding.embedded).toBe(embedding.chunks);
    const planner = idIn(people, "daan");
    const search = async (
      asked: string,
      tokens: number = turnRecallBudget.tokens
    ) =>
      await recallAs(env, planner, {
        personal: true,
        question: asked,
        budget: { tokens },
      });

    // A real semantic candidate, but the letter and the news are unrelated.
    const newsletter = "Search inbox: newsletter";
    const candidates = await search(newsletter);
    expect(candidates.items).toContainEqual(
      expect.objectContaining({ text: update, found: "meaning" })
    );
    await expect(automatic(planner, newsletter)).resolves.toBe("");

    // A rewrite can spend only what the first pass left. At 40 tokens
    // the German note fits its heading but neither word of the compound.
    const remaining = 40;
    const checkCompound = async (id: string) => {
      const fixture = brainEvalSet.questions.find((entry) => entry.id === id);
      if (fixture?.expects.kind !== "answer") {
        throw new Error(`Expected an answer for ${id}`);
      }
      const { question: asked, expects } = fixture;
      const full = await search(asked);
      expect(full.items.map(({ text }) => text).join("\n")).toContain(
        expects.quote
      );
      await expect(automatic(planner, asked, remaining)).resolves.toBe("");
      await expect(automatic(idIn(people, "anna"), asked)).resolves.toBe("");
      return asked;
    };
    await checkCompound("nl-zaterdagrooster");
    const german = await checkCompound("de-samstagszuschlag");
    const limited = await search(german, remaining);
    expect(limited.items).toContainEqual(
      expect.objectContaining({
        text: "Schichtplan Lager Duisburg",
        whole: false,
      })
    );
  });
});
