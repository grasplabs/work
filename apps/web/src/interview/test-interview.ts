import { internalErrors } from "@grasp-os/shared/errors";
import {
  interviewLeavePath,
  interviewLeaveSchema,
} from "@grasp-os/shared/interview-leave";
import type { InterviewLeave } from "@grasp-os/shared/interview-leave";
import { interviewErrors } from "@grasp-os/shared/interview-links";
import type {
  InterviewApi,
  InterviewErrorCode,
} from "@grasp-os/shared/interview-links";
import { vi } from "vite-plus/test";

import type { CoreConnection } from "../core/core-connection.ts";
import { reachInterview } from "./api.ts";

// One fake of core's interview (`InterviewApi`, core's
// onboarding/interview-rpc.ts) as the page reaches it over the tab's
// connection (api.ts), for every interview test: what each call answers is
// the test's, and every call is noted, in order, with what it was given.
// The page's farewell (api.ts `sendLeave`) reaches it as core's endpoint
// takes it: as the same calls.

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
  cards: "cards",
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
 * call `answers` leaves out fails as one that never reached core. How
 * often the page let go of it: `released.count`.
 */
export const fakeInterview = (
  answers: Partial<InterviewApi>
): { api: InterviewApi; asked: Asked[]; released: { count: number } } => {
  const asked: Asked[] = [];
  const released = { count: 0 };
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
  Reflect.set(api, Symbol.dispose, () => {
    released.count += 1;
  });
  // SAFETY: every method of `InterviewApi`, each calling what the test gave.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
  return { api: api as unknown as InterviewApi, asked, released };
};

/** A farewell the page sent (api.ts `sendLeave`): what it held, and whether it was kept alive. */
export interface Farewell {
  leave: InterviewLeave;
  keepalive: boolean;
}

/**
 * Core's farewell endpoint (`POST /api/interviews/leave`) in `fetch`, as
 * core takes one: the conversation closed and the save made on `api`, a
 * refusal answered, never thrown. Each farewell noted in `farewells`;
 * every other request goes on to the `fetch` there was.
 */
const takeFarewells = (api: InterviewApi): Farewell[] => {
  const farewells: Farewell[] = [];
  const before = globalThis.fetch;
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (input !== interviewLeavePath) {
        return await before(input, init);
      }
      const body = typeof init?.body === "string" ? init.body : "";
      const leave = interviewLeaveSchema.parse(JSON.parse(body));
      farewells.push({ leave, keepalive: init?.keepalive === true });
      const done = await Promise.allSettled([
        leave.pass === undefined ? undefined : api.closeVoice(leave.pass),
        leave.save === undefined ? undefined : api.save(leave.save),
      ]);
      return new Response(null, {
        status: done.some(({ status }) => status === "rejected") ? 409 : 204,
      });
    }
  );
  return farewells;
};

/**
 * From now on the page's calls (api.ts `reachInterview`) go to a fake of
 * core's interview answering as `answers` does, on a connection that is
 * always there, and so do its farewells: every call it was asked, in order
 * (`asked`), its farewells (`farewells`), and how often it was let go of
 * (`released`).
 */
export const reachFakeInterview = (
  answers: Partial<InterviewApi>
): {
  asked: Asked[];
  farewells: Farewell[];
  released: { count: number };
} => {
  const { api, asked, released } = fakeInterview(answers);
  const farewells = takeFarewells(api);
  const coreApi = { interview: () => api };
  const core = { api: async () => await Promise.resolve(coreApi) };
  // SAFETY: the page's interview calls reach only `api()` and its `interview`.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion, anti-slop/no-chained-type-assertions -- see SAFETY
  reachInterview(core as unknown as CoreConnection);
  return { asked, farewells, released };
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

/**
 * The browser's hashing (`crypto.subtle.digest`, what an approval hashes
 * its facts with) answering at once, in the test's own time: the real one
 * takes time a faked clock doesn't wait for. Undone with the test's spies.
 */
export const hashingAtOnce = (): void => {
  vi.spyOn(crypto.subtle, "digest").mockResolvedValue(new ArrayBuffer(32));
};
