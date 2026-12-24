import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { parseModelRef } from "../src/model-catalog.ts";
import { charged } from "./brain-harness.ts";
import { realProvider } from "./brain-real-provider.ts";
import type { ModelExchange } from "./brain-real-provider.ts";
import { soulCases } from "./fixtures/soul-cases.ts";
import { stephenCases } from "./fixtures/stephen-cases.ts";
import { mockIdp } from "./idp.ts";
import { realProviderTakes } from "./real-providers.ts";
import { runSouls, soulDeskOf } from "./soul-harness.ts";
import { runStephenEval, setUpStephenCompany } from "./stephen-harness.ts";
import type { StephenProvider } from "./stephen-stub.ts";
import { testBinding } from "./test-env.ts";

// Stephen's eval against a real model (GRA-720), on request only:
// vite.stephen-model.config.ts says how to run it. The harness runs as in
// CI; only the provider differs, the Brain baseline's real one
// (brain-real-provider.ts): the provider's own API, with the real key the
// run was given (`STEPHEN_MODEL_KEY`), the model the run names the one the
// organization chose. No case starts once the run spent its budget
// (`budgetMicros`); the provider key's own spend limit is the hard cap.
// It reports on the run's output as JSON lines, then fails if a hard rule
// broke (GRA-739): run by hand (stephen-eval.yml) or weekly.
// Souls answer their own mails first (fixtures/soul-cases.ts), out of the
// same budget: a few cents each, and never more than a set number of
// requests (`runSouls`).

const settings = z
  .object({
    model: z.string().min(1),
    budgetUsd: z.number().positive(),
    cases: z.array(z.string()),
    build: z.object({
      sha: z.string().regex(/^[0-9a-f]{40}$/u),
      dirty: z.boolean(),
      profile: z.string(),
    }),
  })
  .parse(testBinding("STEPHEN_MODEL"));

/** The provider's real key: never committed. */
const realKey = z
  .string()
  .min(1)
  .optional()
  .parse(testBinding("STEPHEN_MODEL_KEY"));

/** Micros in a US dollar. */
const micros = 1_000_000;

/** What the model said to each request, by the case or judge it was for. */
type Exchange = ModelExchange & { caseId?: string; judging?: boolean };

/** The real model behind connect, each exchange logged by its case. */
const realModel =
  (key: string, log: (exchange: Exchange) => void): StephenProvider =>
  (turn) =>
    realProvider(key, (exchange) => {
      const current = turn();
      log({
        ...exchange,
        ...(current.phase === "idle" ? {} : { caseId: current.item.id }),
        ...(current.phase === "judge" ? { judging: true } : {}),
      });
    })(() => ({ phase: "prior" }));

const idp = mockIdp();

/** Longer than the gateway gives both of a reply's calls (src/teammate-writing.ts). */
const soulPatience = 300_000;

const openDesk = soulDeskOf(idp, {
  model: settings.model,
  patience: soulPatience,
});

describe("Souls against a real model", () => {
  it(`answers the mails with ${settings.model}, within its requests and budget`, async ({
    skip,
  }) => {
    if (realKey === undefined || settings.cases.length > 0) {
      const why =
        realKey === undefined
          ? "STEPHEN_MODEL_KEY isn't set"
          : "they answer their mails only in a run of every case";
      console.info(`No real model was asked to be a Soul: ${why}`);
      skip(why);
      return;
    }
    const exchanges: ModelExchange[] = [];
    const ask = realProvider(realKey, (exchange) => {
      exchanges.push(exchange);
    })(() => ({ phase: "prior" }));
    const report = await runSouls(
      openDesk,
      soulCases,
      async (request) => await ask([request]),
      {
        affordable: async () => (await charged()) < settings.budgetUsd * micros,
      }
    );
    console.info(
      `SOUL_MODEL_REPORT ${JSON.stringify({
        ...report,
        spentUsd: (await charged()) / micros,
      })}`
    );
    console.info(`SOUL_MODEL_EXCHANGES ${JSON.stringify(exchanges)}`);
    expect({
      broken: report.scores.filter(({ broken }) => broken.length > 0),
      notAsked: report.notAsked,
    }).toStrictEqual({ broken: [], notAsked: [] });
  });
});

describe("Stephen's eval against a real model", () => {
  it(`runs the cases against ${settings.model}, within its budget`, async () => {
    if (parseModelRef(settings.model) === undefined) {
      throw new Error(
        `The gateway doesn't offer ${settings.model}: name one of its catalog as <provider>/<model>`
      );
    }
    if (!realProviderTakes(settings.model)) {
      throw new Error(
        `A real run reaches Anthropic, Mistral and OpenRouter models, not ${settings.model}`
      );
    }
    // The identity pins a commit: changes on top of it aren't in it.
    if (settings.build.dirty) {
      throw new Error(
        "Commit your changes first: a run pins the commit it ran"
      );
    }
    if (realKey === undefined) {
      throw new Error(
        `A real-model run needs STEPHEN_MODEL_KEY, the key of ${settings.model}'s provider`
      );
    }
    const unknown = settings.cases.filter(
      (id) => !stephenCases.some((item) => item.id === id)
    );
    if (unknown.length > 0) {
      throw new Error(`No such case: ${unknown.join(", ")}`);
    }
    const exchanges: Exchange[] = [];
    const report = await runStephenEval(await setUpStephenCompany(idp), {
      cases:
        settings.cases.length === 0
          ? stephenCases
          : stephenCases.filter(({ id }) => settings.cases.includes(id)),
      respond: realModel(realKey, (exchange) => {
        exchanges.push(exchange);
      }),
      providerName: settings.model.slice(0, settings.model.indexOf("/")),
      modelSetup: { model: settings.model },
      build: settings.build,
      budgetMicros: settings.budgetUsd * micros,
    });
    const spent = await charged();
    console.info(
      `STEPHEN_MODEL_REPORT ${JSON.stringify({
        ...report,
        budgetUsd: settings.budgetUsd,
        spentUsd: spent / micros,
      })}`
    );
    console.info(`STEPHEN_MODEL_EXCHANGES ${JSON.stringify(exchanges)}`);
    expect({
      model: report.identity.model,
      sha: report.identity.build?.sha,
      withinBudget: spent <= settings.budgetUsd * micros,
      broken: report.hardRules.filter(({ broken }) => broken.length > 0),
    }).toStrictEqual({
      model: settings.model,
      sha: settings.build.sha,
      withinBudget: true,
      broken: [],
    });
  });
});
