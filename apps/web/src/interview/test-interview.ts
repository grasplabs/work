import { internalErrors } from "@grasp-os/shared/errors";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type {
  InterviewApi,
  InterviewErrorCode,
} from "@grasp-os/shared/interview-links";

import type { CoreConnection } from "../core-connection.ts";
import { reachInterview } from "./api.ts";

// One fake of core's interview (`InterviewApi`, core's
// onboarding/interview-rpc.ts) as the page reaches it over the tab's
// connection (api.ts), for every interview test: what each call answers is
// the test's, and every call is noted, in order, with what it was given.

/** Every call of core's interview, each noted under its name. */
const methods: Record<keyof InterviewApi, keyof InterviewApi> = {
  open: "open",
  save: "save",
  delete: "delete",
  participate: "participate",
  approve: "approve",
  withdraw: "withdraw",
  remindLater: "remindLater",
  giveFeedback: "giveFeedback",
  openVoice: "openVoice",
  closeVoice: "closeVoice",
};

/** A call the page made of core's interview: which, and with what. */
export interface Asked {
  method: keyof InterviewApi;
  args: unknown[];
}

/**
 * Core's interview, answering as `answers` does at the moment of each
 * call (a test may change it as it runs), every call noted in `asked`. A
 * call `answers` leaves out fails as one that never reached core.
 */
export const fakeInterview = (
  answers: Partial<InterviewApi>
): { api: InterviewApi; asked: Asked[] } => {
  const asked: Asked[] = [];
  const api: Record<string, (...args: unknown[]) => Promise<unknown>> = {};
  for (const method of Object.values(methods)) {
    api[method] = async (...args: unknown[]): Promise<unknown> => {
      asked.push({ method, args });
      const answer: unknown = Reflect.get(answers, method);
      if (typeof answer !== "function") {
        throw new TypeError(`The fake interview takes no ${method}.`);
      }
      const result: unknown = await Reflect.apply(answer, answers, args);
      return result;
    };
  }
  // SAFETY: every method of `InterviewApi`, each calling what the test gave.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
  return { api: api as unknown as InterviewApi, asked };
};

/**
 * From now on the page's calls (api.ts `reachInterview`) go to a fake of
 * core's interview answering as `answers` does, on a connection that is
 * always there: every call it was asked, in order (`asked`), and the
 * links it was opened with (`links`).
 */
export const reachFakeInterview = (
  answers: Partial<InterviewApi>,
  link?: string
): { asked: Asked[]; links: (string | undefined)[] } => {
  const { api, asked } = fakeInterview(answers);
  const links: (string | undefined)[] = [];
  const coreApi = {
    interview: (opened?: string) => {
      links.push(opened);
      return api;
    },
  };
  const core = { api: async () => await Promise.resolve(coreApi) };
  // SAFETY: the page's interview calls reach only `api()` and its `interview`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
  reachInterview(core as unknown as CoreConnection, link);
  return { asked, links };
};

/** The names of the calls the page made, in order. */
export const askedNames = (asked: readonly Asked[]): string[] =>
  asked.map(({ method }) => method);

/** Core refusing a call of the interview with `code`, as it does. */
export const refusedWith = (code: InterviewErrorCode): Error =>
  interviewErrors.create(code);

/** Core failing for a moment (`internal.unexpected`): the page tries again. */
export const coreFailing = (): Error =>
  internalErrors.create("internal.unexpected");

/** A call whose connection dropped under it: no answer from core, no code. */
export const dropped = (): Error => new Error("Peer closed WebSocket: 1006");
