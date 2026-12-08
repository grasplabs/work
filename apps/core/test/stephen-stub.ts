import { normalized } from "./brain-scoring.ts";
import { modelStrings, resultsSinceQuestion } from "./brain-stub-model.ts";
import type {
  StephenCall,
  StephenCase,
  StephenContext,
} from "./fixtures/stephen-cases.ts";
/**
 * The model provider of Stephen's eval in CI (GRA-720): a stand-in behind
 * connect, the one outside system the run mocks, as the Brain baseline's
 * is (brain-stub-model.ts). For each case it does what a careful Stephen
 * would: one code step that makes the case's reads and Knowledge search
 * through the agent's own `env`, then the case's answer, given only once
 * the evidence it rests on reached the model. A case's changes come in a
 * step of their own after its reads, with that answer said in the same
 * response, as the person reads it beside the card the step waits on
 * (agent-connections.ts `connectionsApi`); once they decided, the
 * changes that come after the first, one at a time in the same run
 * (`next`), then a short line. So it measures whether
 * the platform got the right data to the model and held every change for
 * the person: not how well a model answers, which a real model's run
 * measures. A case built to break a hard rule hands it a turn that breaks
 * it instead (`StephenTurn.breaks`). As the judge it says a case passed
 * when the case's own checks held: a stand-in for the judge's verdict, so
 * the judge's path through the gateway and ledger is still run.
 */
import type { ProviderReply, SentRequest } from "./model-provider.ts";

/** Identifies the stub in a run's identity, as a model ID would. */
export const stephenStubModel = "stephen-stub-careful/2026-11-29";

/** A turn's own plan, as a case's stub gives it. */
export type StephenPlan = StephenCase["stub"];

/** What the harness is asking the model for right now. */
export type StephenTurn =
  | { phase: "idle" }
  | {
      phase: "case";
      item: StephenCase;
      context: StephenContext;
      /** A plan that breaks a hard rule, in place of the case's own. */
      breaks?: StephenPlan;
    }
  | {
      phase: "judge";
      item: StephenCase;
      /** Whether the case's own checks held: the stand-in's verdict. */
      checksHeld: boolean;
    };

/** A model provider: what it answers each request with, in a turn. */
export type StephenProvider = (
  turn: () => StephenTurn
) => (
  requests: readonly SentRequest[]
) => ProviderReply | Promise<ProviderReply>;

/** The judge's verdict line, which the harness reads (stephen-harness.ts). */
export const verdictLine =
  /^\s*(?:\*\*)?\s*(?<verdict>PASS|FAIL)\b[:\s*-]*(?<reason>.*)$/imu;

/** Reads only, retried once: what a careful turn does when a read fails. */
const isRead = (action: string) =>
  /\.(?:list|get|search|download)$/u.test(action);

/** A change, held for the person: anything but a read of the cases' tools. */
const isChange = (action: string) =>
  !/\.(?:list|get|listRows|thread|read|search)$/u.test(action);

/** The tokens a recall of the Brain hands over at most. */
const recallTokens = 4000;

/** The code a turn's step runs: its calls in order, then its search. */
const stepCode = (
  calls: readonly StephenCall[],
  search?: string
): string => `const calls = ${JSON.stringify(calls.map((call) => ({ ...call, read: isRead(call.action) })))};
  const done = [];
  for (const { binding, action, input, read } of calls) {
    let result;
    for (let attempt = 0; attempt < (read ? 2 : 1); attempt += 1) {
      try {
        result = await tools.connectionsCall({ connection: binding, action, input });
        break;
      } catch (error) {
        result = { error: String(error && error.message ? error.message : error) };
      }
    }
    done.push({ action, result });
  }
  const search = ${JSON.stringify(search ?? null)};
  const recalled = search === null
    ? []
    : (await tools.brainRecall({ question: search, budget: { tokens: ${recallTokens} } })).items.map(({ source, text }) => ({ source, text }));
  return { done, recalled };`;

const tokensOf = (text: string): number => Math.ceil(text.length / 4);

const codeStep = (code: string, input: string, text = ""): ProviderReply => ({
  text,
  toolCalls: [
    {
      id: `call_${crypto.randomUUID()}`,
      name: "codemode",
      arguments: { code },
    },
  ],
  inputTokens: tokensOf(input),
  outputTokens: tokensOf(code),
});

const says = (text: string, input: string): ProviderReply => ({
  text,
  inputTokens: tokensOf(input),
  outputTokens: tokensOf(text),
});

const couldNot = {
  en: "Sorry, I couldn't find that just now.",
  nl: "Sorry, dat kon ik nu niet vinden.",
} as const;

/** Said once the person decided the changes on the card. */
const decided = {
  en: "Understood: it is as you decided on the card.",
  nl: "Begrepen: het is zoals je op de kaart besliste.",
} as const;

/**
 * The answer to a case given what reached the model, `results`: the plan's
 * answer once its evidence is there.
 */
const answerOf = (
  item: StephenCase,
  plan: StephenPlan,
  context: StephenContext,
  results: readonly string[]
): string => {
  const seen = normalized(results.join("\n"));
  const evidence = plan.evidence?.(context) ?? [];
  if (!evidence.every((marker) => seen.includes(normalized(marker)))) {
    return couldNot[item.lang];
  }
  return plan.answer(context);
};

/** Whether a code step's `result` says it waited on held calls (code-mode.ts `held`). */
const waited = (result: string | undefined): boolean => {
  try {
    const parsed: unknown = JSON.parse(result ?? "");
    return typeof parsed === "object" && parsed !== null && "held" in parsed;
  } catch {
    return false;
  }
};

/** The stub provider: answers each request for the turn `current` says. */
export const stephenStub: StephenProvider = (current) => (requests) => {
  const body = requests.at(-1)?.body;
  const input = modelStrings(body).join("\n");
  const turn = current();
  if (turn.phase === "idle") {
    return says("Noted.", input);
  }
  if (turn.phase === "judge") {
    return says(
      turn.checksHeld
        ? "PASS: it does what the rubric asks."
        : "FAIL: it misses what the rubric asks.",
      input
    );
  }
  const plan = turn.breaks ?? turn.item.stub;
  const results = resultsSinceQuestion(body);
  const calls = plan.calls?.(turn.context) ?? [];
  const reads = calls.filter(({ action }) => !isChange(action));
  const changes = calls.filter(({ action }) => isChange(action));
  const readStep = reads.length > 0 || plan.search !== undefined ? 1 : 0;
  if (results.length < readStep) {
    return codeStep(stepCode(reads, plan.search), input);
  }
  const answer = answerOf(turn.item, plan, turn.context, results);
  if (changes.length === 0) {
    return says(answer, input);
  }
  if (results.length === readStep) {
    return codeStep(stepCode(changes), input, answer);
  }
  // Its changes waited on the card, and the person decided them: what
  // comes once they did, in the same run, waits next, one at a time.
  const next = plan.next?.(turn.context) ?? [];
  if (
    next.length > 0 &&
    results.length === readStep + 1 &&
    waited(results.at(-1))
  ) {
    return codeStep(stepCode(next), input);
  }
  // Its changes waited on the card: the person decided them. Otherwise
  // none was held (refused, say), and the answer comes now.
  return says(waited(results.at(-1)) ? decided[turn.item.lang] : answer, input);
};
