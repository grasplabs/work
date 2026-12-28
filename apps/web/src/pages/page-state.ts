import { versionErrors } from "@grasp-os/shared/app-releases";
import { appErrors } from "@grasp-os/shared/apps";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import {
  authErrors,
  isExpectedCode,
  requestErrors,
} from "@grasp-os/shared/errors";
import { pageErrors } from "@grasp-os/shared/pages";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { roleErrors } from "@grasp-os/shared/roles";

import type { PreviewReset } from "./preview-updates.ts";

// What a page's frame shows around it: how it runs, and why it doesn't
// (page-host.ts).

/** What the page shows about a page besides the page itself. */
export type PageState =
  | { status: "loading" }
  | { status: "running" }
  /** The App's preview whose page runs and ran into a problem. */
  | { status: "problem" }
  /**
   * The App's preview showing the last version that worked: the draft's
   * newest doesn't build, or its page doesn't run.
   */
  | { status: "fallback" }
  /**
   * The App's preview showing an earlier build of its draft while the
   * newest change is on its way: it comes in place once built.
   */
  | { status: "behind" }
  /**
   * Another version to show, or the App's preview starting afresh, for
   * `why` (preview-updates.ts, or `"retried"` when the person clicked
   * Try again on an outdated preview): `full` once its frame took what
   * one frame takes.
   */
  | { status: "updated"; full?: true; why?: PreviewReset | "retried" }
  | { status: "signed-out" }
  /**
   * `detail`: what core or the browser said of it, for the technical
   * details a builder may open (`FrameFailure`), when there was more
   * than the reason; `code`: the code of core's refusal, if that was it.
   */
  | { status: "failed"; reason: FailureReason; detail?: string; code?: string };

/** Whether the page runs: as it is, or with something to say of its preview. */
export const runs = ({ status }: PageState): boolean =>
  status === "running" ||
  status === "behind" ||
  status === "problem" ||
  status === "fallback";

export type FailureReason =
  | "forbidden"
  | "unreadable"
  | "not-found"
  | "not-running"
  | "broken"
  /** The frame wasn't ready, or its page hadn't rendered, in time. */
  | "timed-out"
  /** The frame went to another address, and was stopped. */
  | "left"
  /** The frame's channel to the page ended: over a limit, or closed. */
  | "disconnected"
  /** Core didn't confirm the frame's build: it served it none. */
  | "unreviewed"
  /** The release the page's build runs was revoked. */
  | "revoked"
  /** A code package the page's App uses was found harmful and blocked. */
  | "blocked"
  /** Someone else signed in on the browser since the frame was opened. */
  | "principal-changed"
  /** The version's sealed code no longer matches what was sealed. */
  | "corrupt"
  /** The version running has no sealed release to open the page from. */
  | "not-sealed"
  /** The version running was revoked, and no longer runs. */
  | "version-revoked"
  /**
   * The version running was sealed in a release format this platform no
   * longer reads, before a Grasp update: a new version replaces it.
   */
  | "outdated"
  /** The browser doesn't enforce what keeps a page in its frame. */
  | "unsupported"
  /** The browser keeps no cookie of the App's own address. */
  | "no-cookie"
  /** The deployment has no address for its Apps set up. */
  | "no-address"
  | "unknown";

const failures: Readonly<Record<string, FailureReason>> = {
  "role.forbidden": "forbidden",
  "app.unreadable": "unreadable",
  "permission.person_inactive": "forbidden",
  "app.not_found": "not-found",
  "page.not_found": "not-found",
  "page.invalid": "not-found",
  "app.not_running": "not-running",
  "page.build_failed": "broken",
  "page.build_slow": "timed-out",
  "page.unreviewed": "unreviewed",
  "page.revoked": "revoked",
  "dependency.revoked": "blocked",
  "page.no_address": "no-address",
  "auth.principal_changed": "principal-changed",
  // Refused at the App's own address: someone who may not use the App
  // (core's apps/pages/address-route.ts, a socket closed 4403).
  "request.forbidden": "forbidden",
  // A sealed version's page, refused as it is opened (`sealedPages`).
  "version.artifact_corrupt": "corrupt",
  "version.manifest_corrupt": "corrupt",
  "version.not_sealed": "not-sealed",
  "version.revoked": "version-revoked",
  "version.outdated": "outdated",
};

/** Why opening a page failed, as the page says it. */
export const failureOf = (error: unknown): FailureReason => {
  const code =
    roleErrors.codeOf(error) ??
    appErrors.codeOf(error) ??
    pageErrors.codeOf(error) ??
    versionErrors.codeOf(error) ??
    dependencyErrors.codeOf(error) ??
    authErrors.codeOf(error) ??
    permissionErrors.codeOf(error) ??
    requestErrors.codeOf(error);
  return (code === undefined ? undefined : failures[code]) ?? "unknown";
};

/**
 * The refusals that end a running page: the person lost the App (their
 * role, its share, the App itself, their being active, or core refused
 * them at its address), or is no longer who opened it, or signed out.
 * Anything else, a token not to hand now among it, may pass.
 */
const endingCodes: ReadonlySet<string> = new Set([
  "role.forbidden",
  "app.not_found",
  "app.unreadable",
  "permission.person_inactive",
  "request.forbidden",
  "auth.principal_changed",
  "auth.unauthenticated",
]);

/**
 * Why a refusal with `code` ends a frame (`endingCodes`), if it does: none
 * for a session that ended, which the tab's link stops every frame for
 * (`tabLink`).
 */
export const endingReason = (
  code: string | undefined
): FailureReason | undefined =>
  code !== undefined && endingCodes.has(code) ? failures[code] : undefined;

/** The code a refusal carries, whichever family it is of. */
export const refusalCode = (error: unknown): string | undefined => {
  const code: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : undefined;
  return typeof code === "string" ? code : undefined;
};

/** The failed state `error` leaves a frame in, with what it said. */
export const failedWith = (
  error: unknown
): Extract<PageState, { status: "failed" }> => {
  const code = refusalCode(error);
  const message = error instanceof Error ? error.message : undefined;
  const detail = [code, message]
    .filter((part) => part !== undefined && part !== "")
    .join(": ");
  return {
    status: "failed",
    reason: failureOf(error),
    ...(detail === "" ? {} : { detail }),
    ...(isExpectedCode(code) ? { code } : {}),
  };
};
