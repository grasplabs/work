import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import {
  brainWorkOverview,
  recallAs,
  recallOwnedAs,
} from "../src/brain/index.ts";
import { turnRecallBudget } from "../src/chat/assistant/turn-recall.ts";
import { chatOf, says } from "../test/agent-chat.ts";
import { brainWorkedNow } from "../test/brain-worked.ts";
import { brainEvalSet } from "../test/fixtures/brain-eval/set.ts";
import { stephenCases } from "../test/fixtures/stephen-cases.ts";
import { stephenClock } from "../test/fixtures/stephen-world.ts";
import { mockIdp } from "../test/idp.ts";
import { recallDecision } from "../test/model-provider.ts";
import {
  runStephenEval,
  setUpStephenCompany,
} from "../test/stephen-harness.ts";
import type { StephenCompany } from "../test/stephen-harness.ts";
import { idIn, setUpEvalCompany } from "./brain-company.ts";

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

  // The inbox section inherits the customer service heading. Its vector
  // should still answer paraphrases in five languages without pinning a
  // team note to ordinary requests for mail and calendar tools.
  it("recalls a paraphrase only for a teammate and leaves incidental inbox matches out, in five languages", async () => {
    const {
      people: { lisa, tom },
    } = await stephen();
    for (const paraphrase of [
      question,
      "Hoeveel berichten krijgt de klantenservice per week?",
      "Wie viele Nachrichten bekommt der Kundenservice pro Woche?",
      "Combien de messages le service client reçoit-il par semaine ?",
      "¿Cuántos mensajes recibe atención al cliente cada semana?",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one recall at a time
      await expect(automatic(lisa.userId, paraphrase)).resolves.toContain(note);
      // oxlint-disable-next-line no-await-in-loop -- one recall at a time
      await expect(automatic(tom.userId, paraphrase)).resolves.not.toContain(
        note
      );
    }
    // An explicit search can still find the section by meaning even when
    // the same question should leave a mail tool available.
    const mailCount = "How many emails arrived today?";
    const explicit = await recallAs(env, lisa.userId, {
      personal: true,
      question: mailCount,
      budget: { tokens: turnRecallBudget.tokens },
    });
    expect(explicit.items.find(({ text }) => text.includes(note))?.found).toBe(
      "meaning"
    );
    for (const unrelated of [
      "Summarize my inbox",
      "Search my inbox for the invoice",
      "Who emailed me last week?",
      mailCount,
      "Archive all newsletters in my inbox",
      "Reply to the last mail from Acme",
      "What meetings do I have this week?",
      "Zoek in mijn mail naar de factuur",
      "Hoeveel mails kreeg ik vandaag?",
      "Fass meinen Posteingang zusammen",
      "Wie viele E-Mails kamen heute an?",
      "Such in meinen Mails nach der Rechnung",
      "Résume ma boîte de réception",
      "Combien d'e-mails ai-je reçus aujourd'hui ?",
      "Cherche la facture dans mes mails",
      "Resume mi bandeja de entrada",
      "¿Cuántos correos llegaron hoy?",
      "Busca la factura en mi correo",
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
    chat.provider.analysisReplies.push(recallDecision("skip"));
    await chat.ask("Hello");
    chat.provider.analysisReplies.push(recallDecision("search", question));
    await chat.ask("And that?");
    expect(chat.provider.analyses).toHaveLength(2);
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

    // A weather request in any language finds nothing of the team's
    // minutes. In Dutch, "weer" has the stem "we", which the minutes hold
    // as a word: a stem that is a stop word finds no form of the word
    // (words.ts). What the whole company may read can still come back.
    for (const weather of [
      "Wat voor weer wordt het dit weekend in Amsterdam?",
      "What will the weather be like this weekend in London?",
      "Wie wird das Wetter am Wochenende in Berlin?",
      "Quel temps fera-t-il ce week-end à Paris ?",
      "¿Qué tiempo hará este fin de semana en Madrid?",
    ]) {
      // oxlint-disable-next-line no-await-in-loop -- one recall at a time
      await expect(automatic(planner, weather)).resolves.not.toContain(
        "Notulen planningsoverleg"
      );
    }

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
