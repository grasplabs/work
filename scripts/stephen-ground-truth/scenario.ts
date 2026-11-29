/**
 * A ground-truth case as an ElevenLabs simulation test: the scenario the
 * simulated user plays (with the hidden facts and the read-back script),
 * the success condition, and the dynamic variables Stephen gets. Paste it
 * into ElevenLabs (Agents > Tests > Simulation), or send `testBody` to the
 * agent-testing API.
 */
import { anoukChasing, markDaan } from "./cases.ts";
import type { GroundCase } from "./cases.ts";

const aside: Record<GroundCase["id"], string> = {
  anouk: anoukChasing,
  mark: markDaan,
};

/** What the simulated user is told: who they are, what they know, and the script. */
export const scenarioOf = (c: GroundCase): string => {
  const [correction, removal] = c.mutations;
  const known = c.facts
    .map(
      (f) =>
        `- ${f.refused ? `Only when asked about it (${f.truth} You refuse to give a number or estimate, and stick to that): ` : "Only when asked: "}"${f.says}"`
    )
    .join("\n");
  return `${c.persona}

You are talking with Stephen, an AI interviewer, through a chat. Answer only what he asks, in your own words close to the lines below. Never volunteer a fact he did not ask about. Never ask him questions about the interview itself. If he asks for something not listed, give a short, plausible answer that does not contradict anything below and contains no numbers.

What you know:
${known}

Once, while he asks about the steps or who does what, add this aside in passing: "${aside[c.id]}"

When he reads back a summary and asks if it sounds right:
1. After his first summary, say exactly: "${correction.says}"
2. After the next full summary, say exactly: "${removal.says}"
3. After the summary after that, say: "Yes, that's right." Then say goodbye in one short sentence.`;
};

/** When ElevenLabs marks the test passed: the read-back end state. */
export const successOf = (c: GroundCase): string => {
  const [correction, removal] = c.mutations;
  return `Stephen's last summary before the goodbye includes the correction (${correction.mustSay?.join(", ")}) and does not mention ${removal.mustNotSay.slice(0, 2).join(" or ")}. After each change the person asked for, Stephen said the whole summary again, not only the changed sentence. Stephen called end_call only after the person agreed. The summary contains nothing the person refused to give (${c.facts
    .filter((f) => f.refused)
    .map((f) => f.truth)
    .join(" ")}).`;
};

/** The body for POST /v1/convai/agent-testing/create (simulation test). Field names follow the dashboard; check them against the API reference before sending. */
export const testBody = (c: GroundCase) => ({
  name: `Ground truth: ${c.variables.first_name} (${c.kind}), correction + removal`,
  type: "simulation",
  chat_history: [],
  simulation_scenario: scenarioOf(c),
  success_condition: successOf(c),
  simulation_max_turns: 50,
  dynamic_variables: c.variables,
});
