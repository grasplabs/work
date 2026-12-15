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
  message: "Research is unavailable. Check the service connection.",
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
 * Every interview, newest first: each page of the lab's list read here, in
 * the Worker, so the page waits on one call however many pages there are.
 */
export const readInterviews = createServerFn({ method: "POST" }).handler(
  async ({ context }): Promise<LabResult> => {
    const lab = labOf();
    if (lab === null) {
      return unavailable;
    }
    const rows: LabRow[] = [];
    const from = async (before?: number): Promise<LabResult> => {
      const page = await lab.manage(context.accessToken, {
        action: "list",
        before,
      });
      if (page.type !== "list") {
        return page;
      }
      rows.push(...page.rows);
      return page.before === null
        ? { type: "list", rows, before: null }
        : await from(page.before);
    };
    return await from();
  }
);

/** What the page says when Access no longer lets it through. */
export const signInAgain = "Sign in again. Reload the page to continue.";

// Access answers a request whose sign-in expired with its sign-in page
// instead of the admin: a redirect, or a refusal (401, 403) for one its
// session cookie no longer covers. Server functions never redirect
// themselves (Start sends its redirects as data), so either means sign in
// again, not a lost connection.
const reach = async (
  call: (fetch: typeof globalThis.fetch) => Promise<LabResult>
): Promise<LabResult> => {
  let signedOut = false;
  const watched: typeof globalThis.fetch = async (input, init) => {
    const response = await globalThis.fetch(input, {
      ...init,
      redirect: "manual",
    });
    signedOut ||=
      response.type === "opaqueredirect" ||
      response.status === 401 ||
      response.status === 403;
    return response;
  };
  try {
    return await call(watched);
  } catch {
    return {
      type: "error",
      message: signedOut
        ? signInAgain
        : "Couldn’t reach Research. Check your connection and try again.",
    };
  }
};

/** Sends Research one command, saying in words when it can't be reached. */
export const requestLab = async (data: LabCommand): Promise<LabResult> =>
  await reach(async (fetch) => await manageInterview({ data, fetch }));

/** Every interview in one call, saying in words when Research can't be reached. */
export const requestInterviews = async (): Promise<LabResult> =>
  await reach(async (fetch) => await readInterviews({ fetch }));
