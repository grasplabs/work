import { readContractSchema } from "@grasp-os/runtime/connector";
import type { AppManifest } from "@grasp-os/runtime/host";
import { appErrors } from "@grasp-os/shared/apps";
import { functionErrors } from "@grasp-os/shared/functions";
import type { Json } from "@grasp-os/shared/json";

import { companyDayZone } from "./company-day.ts";
import type { BoundResource, ResourceBindings } from "./function-host.ts";
import { checked, contractOf } from "./resource-connector.ts";
import type { SampleAnswer } from "./sample-answers.ts";
import { googleAnswers } from "./sample-google.ts";
import { sampleMailbox } from "./sample-mailbox.ts";
import { microsoftAnswers } from "./sample-microsoft.ts";

// What a draft App's connections answer (draft-runs.ts): never an outside
// system, always sample data this release ships (sample-mailbox.ts). A draft
// is code nobody reviewed, so it gets no one's mail; its builder still sees
// the App work. Threat model, and how each is closed:
//
// - A draft reads someone's mail: nothing here holds a connection, a
//   permission or a token. Connect is asked for one thing, the native
//   contract as this release describes it, naming no connection
//   (`contractOf`), and never called.
// - A sample is taken for the real thing: only `invocationOf` in
//   draft-runs.ts binds these, so no version of the App, no workflow, Home,
//   Brain or chat can be answered one. Nothing is noted as read of a
//   connection or written to the audit log. The preview says it shows
//   sample data (`readsSamples`), the agent's call says so
//   (`onSample`), and every name and address in them is an example's.
// - Something private stands in them: they are code, the same for every
//   client, made from the clock and the request alone.
// - A write seems to have happened: an action its contract says writes is
//   refused before anything is made up (`app.preview_side_effect`).
// - A draft works on answers the live App never gets: each request and each
//   answer is checked against the contract as the live App's are
//   (`checked`), and an answer that doesn't fit is refused as a provider's
//   is (`contract.invalid_permission_result`).
//
// Only mail and calendars have samples: a made-up answer of the model or
// the Brain would tell the builder the App is better, or worse, than it is.
// What has none is refused saying so (`app.preview_no_sample`).

const samples: Readonly<
  Record<string, Readonly<Record<string, unknown>> | undefined>
> = { ...googleAnswers, ...microsoftAnswers };

/** The sample answer of `action` of `contract`, if it has one. */
const sampleOf = (
  contract: string,
  action: string
): SampleAnswer | undefined => {
  const actions = Object.hasOwn(samples, contract)
    ? samples[contract]
    : undefined;
  if (actions === undefined || !Object.hasOwn(actions, action)) {
    return undefined;
  }
  // SAFETY: each answer is typed by its own contract and action where it is
  // written (`SampleAnswersOf`), and is only ever handed arguments that very
  // contract's schema took.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return actions[action] as SampleAnswer;
};

/** Whether an App of `manifest` declares a read sample data stands in for. */
export const readsSamples = ({
  bindings,
}: Pick<AppManifest, "bindings">): boolean =>
  Object.values(bindings).some(
    (declaration) =>
      declaration["~binding"] === "connectors" &&
      declaration.actions.some(
        (action) => sampleOf(declaration.contract, action) !== undefined
      )
  );

/** One request of `contract`, answered from the samples. */
const sampleCall = async (
  env: Env,
  contract: string,
  served: NonNullable<Awaited<ReturnType<typeof contractOf>>>,
  [name, input]: readonly Json[]
): Promise<Json> => {
  const asked = typeof name === "string" ? name : "";
  const action = Object.hasOwn(served.actions, asked)
    ? served.actions[asked]
    : undefined;
  const takes =
    action === undefined ? undefined : readContractSchema(action.input);
  const returns =
    action === undefined ? undefined : readContractSchema(action.output);
  if (action === undefined || takes === undefined || returns === undefined) {
    throw functionErrors.create("permission.unavailable");
  }
  const args = checked(takes, input, false);
  if (args === undefined) {
    throw functionErrors.create("permission.invalid_args");
  }
  if (!action.readOnly) {
    throw appErrors.create("app.preview_side_effect");
  }
  const sample = sampleOf(contract, asked);
  if (sample === undefined) {
    throw appErrors.create("app.preview_no_sample");
  }
  const now = Date.now();
  const timeZone = await companyDayZone(env.DB);
  const answer = checked(
    returns,
    sample(args, { now, ...sampleMailbox({ now, timeZone }) }),
    true
  );
  if (answer === undefined) {
    throw functionErrors.create("contract.invalid_permission_result");
  }
  return answer;
};

/**
 * What a draft's connections are bound to (`Invocation.resources`): a
 * native contract to its samples; nothing for a client's own connector, the
 * model or the Brain, which the function host then refuses as having no
 * sample data. `onSample` is told once one was answered.
 */
export const sampleResources =
  (env: Env, onSample?: () => void): ResourceBindings =>
  async (declaration): Promise<BoundResource | undefined> => {
    if (declaration["~binding"] !== "connectors") {
      return undefined;
    }
    const { contract } = declaration;
    const served = await contractOf(env, contract);
    return served === undefined
      ? undefined
      : {
          kind: "connectors",
          contract,
          call: async (_method, args) => {
            const answer = await sampleCall(env, contract, served, args);
            onSample?.();
            return answer;
          },
        };
  };
