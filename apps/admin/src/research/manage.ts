import { labCommandSchema, isLabService } from "@grasp-os/shared/interview-lab";
import type {
  LabCommand,
  LabResult,
  LabRow,
  LabService,
} from "@grasp-os/shared/interview-lab";
import { createServerFn } from "@tanstack/react-start";
import { env } from "cloudflare:workers";

const unavailable: LabResult = {
  type: "error",
  message: "Interviews are unavailable. Check the service connection.",
};

const labOf = (): LabService | null => {
  const service: unknown = env.INTERVIEW_LAB;
  return isLabService(service) ? service : null;
};

// The only credential travels from Access to the private binding. Even reads
// use POST so no note, invite, address or transcript is ever part of a
// request URL. The binding keeps its Interview Lab name for continuity.
export const manageInterview = createServerFn({ method: "POST" })
  .validator(labCommandSchema)
  .handler(async ({ context, data }): Promise<LabResult> => {
    const lab = labOf();
    return lab === null
      ? unavailable
      : await lab.manage(context.accessToken, data);
  });

/**
 * Upper bound on list pages fetched in one Worker call (~50,000 interviews at
 * 100 per page), guarding against runaway paging or a stagnant cursor.
 */
const maxInterviewPages = 500;

/**
 * Reads every page from `readPage` (newest first) up to `maxPages`, failing
 * closed on stagnant cursors, empty non-terminal pages, or runaway paging.
 */
export const readAllInterviews = async (
  readPage: (before?: number) => Promise<LabResult>,
  maxPages = maxInterviewPages
): Promise<LabResult> => {
  const rows: LabRow[] = [];
  let before: number | undefined;
  for (let pages = 0; pages < maxPages; pages += 1) {
    // oxlint-disable-next-line no-await-in-loop -- each page depends on the previous cursor
    const page = await readPage(before);
    if (page.type !== "list") {
      return page;
    }
    rows.push(...page.rows);
    if (page.before === null) {
      return { type: "list", rows, before: null };
    }
    if (
      page.rows.length === 0 ||
      (before !== undefined && page.before >= before)
    ) {
      return {
        type: "error",
        message: "Couldn’t load the full interview list. Try again.",
      };
    }
    ({ before } = page);
  }
  return {
    type: "error",
    message: "Couldn’t load the full interview list. Try again.",
  };
};

/**
 * Every interview, newest first: each page of the lab's list read here, in
 * the Worker, so the page waits on one call however many pages there are.
 */
export const readInterviews = createServerFn({ method: "POST" }).handler(
  async ({ context }): Promise<LabResult> => {
    const lab = labOf();
    if (lab === null) {
      return unavailable;
    }
    return await readAllInterviews(
      async (before) =>
        await lab.manage(context.accessToken, { action: "list", before })
    );
  }
);

/** What the page says when Access no longer lets it through. */
export const signInAgain = "Sign in again. Reload the page to continue.";

/**
 * A command whose answer never came back: it may have reached Research and
 * been carried out, or not. A page that creates something says so, rather
 * than offer to send it again; a read only says Research couldn't be reached.
 */
export interface Unconfirmed {
  type: "unconfirmed";
}

const unreachable: LabResult = {
  type: "error",
  message: "Couldn’t reach Interviews. Check your connection and try again.",
};

// Access answers a request whose sign-in expired with its sign-in page
// instead of the admin: a redirect, or a refusal (401, 403) for one its
// session cookie no longer covers. Server functions never redirect
// themselves (Start sends its redirects as data), so either means sign in
// again, not a lost connection, and the request never reached Research.
// Any other failure (the connection dropped, the Worker failed) may have
// come after Research carried the command out: it is unconfirmed.
const reach = async (
  call: (fetch: typeof globalThis.fetch) => Promise<LabResult>
): Promise<LabResult | Unconfirmed> => {
  let signedOut = false;
  const watched: typeof globalThis.fetch = async (input, init) => {
    const response = await globalThis.fetch(input, {
      ...init,
      redirect: "manual",
    });
    signedOut ||=
      response.type === "opaqueredirect" ||
      (response.status >= 300 && response.status < 400) ||
      response.status === 401 ||
      response.status === 403;
    return response;
  };
  const signIn: LabResult = { type: "error", message: signInAgain };
  try {
    const result = await call(watched);
    return signedOut ? signIn : result;
  } catch {
    return signedOut ? signIn : { type: "unconfirmed" };
  }
};

/**
 * Sends Research a command that creates something, once: its answer, or
 * `unconfirmed` when none came back, so the page never reads a lost answer
 * as a refusal and offers to send it again.
 */
export const sendLab = async (
  data: LabCommand
): Promise<LabResult | Unconfirmed> =>
  await reach(async (fetch) => await manageInterview({ data, fetch }));

/** Sends Research one command, saying in words when it can't be reached. */
export const requestLab = async (data: LabCommand): Promise<LabResult> => {
  const result = await sendLab(data);
  return result.type === "unconfirmed" ? unreachable : result;
};

/** Every interview in one call, saying in words when Research can't be reached. */
export const requestInterviews = async (): Promise<LabResult> => {
  const result = await reach(async (fetch) => await readInterviews({ fetch }));
  return result.type === "unconfirmed" ? unreachable : result;
};
