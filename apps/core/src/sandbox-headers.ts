// The headers core and the on-prem sandbox supervisor speak in
// (scripts/workerd-sandbox.ts imports them as they are): one name each,
// so neither side can drift from the other.

/** A call's or session's deadline, and how long it may wait, in milliseconds. */
export const sandboxDeadlineHeader = "x-grasp-sandbox-deadline-ms";
export const sandboxWaitHeader = "x-grasp-sandbox-wait-ms";

/** A session's CPU-time budget, which the supervisor echoes as it takes it. */
export const sandboxCpuHeader = "x-grasp-sandbox-cpu-ms";

/**
 * The resident memory a session may use, in MiB, where it needs more than
 * the supervisor gives App code: core's own platform code (the page
 * compiler, the bundler), never an App's. The supervisor holds it
 * to its most.
 */
export const sandboxMemoryHeader = "x-grasp-sandbox-memory-mib";

/** A session's ID, which its verdict is asked by. */
export const sandboxCallIdHeader = "x-grasp-sandbox-call";

/** The session (its call ID) a session is the child of (`SessionCall.parent`). */
export const sandboxParentHeader = "x-grasp-sandbox-parent";

/** Whose session it is, for the per-owner cap. */
export const sandboxOwnerHeader = "x-grasp-sandbox-owner";

/**
 * Whose work a session of a shared owner is (`platform:builder`'s builds
 * of one App), for the per-sub-owner cap inside that owner's share. Only
 * core sets it, from its own record of the call, never from App code.
 */
export const sandboxSubOwnerHeader = "x-grasp-sandbox-sub-owner";

/**
 * Marks the supervisor's refusal of a call as one before the call started:
 * nothing of the App's code ran for it. Any other answer but its own may
 * come after.
 */
export const sandboxUnstartedHeader = "x-grasp-sandbox-unstarted";

/** Marks a call's answer as the supervisor's verdict on the App's code. */
export const sandboxVerdictHeader = "x-grasp-sandbox-verdict";

/**
 * The platform program a session of a platform owner runs, by its key
 * (the program and the hash of its code: `programKey`,
 * platform-sandbox.ts): the supervisor runs it on a process that holds
 * that program loaded, kept between calls, never on one that ran
 * anything else, and the sandbox host refuses a call whose own key isn't
 * this one. Only core sets it, and only for its own programs.
 */
export const sandboxProgramHeader = "x-grasp-sandbox-program";

/**
 * The App release a top-level session runs a function of, by its key (its
 * App, what it runs for, and the hash of its server code and core's
 * modules: apps/functions/release-runner.ts `releaseKeyOf`): the supervisor
 * runs it on a process kept loaded for that owner's release between its calls,
 * never on one that ran anything else, and the sandbox host refuses a call
 * whose own key isn't this one, as Cloudflare keeps an isolate warm per
 * App, kind and code. Only core sets it, from the release it verified.
 */
export const sandboxReleaseHeader = "x-grasp-sandbox-release";
