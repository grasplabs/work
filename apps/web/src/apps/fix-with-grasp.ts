import type { DraftProblem } from "@grasp-os/shared/drafts";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { FrameFacts } from "../pages/page-frame.tsx";
import type { WorkspaceEnv } from "./app-workspace.tsx";

// Fix with Grasp, wherever the App's workspace offers it (the Publish
// panel, an App that doesn't work, the bar's status and its menu): a
// question to the App's chat, which its agent answers by fixing the draft.
// The question is the person's own to the agent, so it says only what Grasp
// itself knows: never a word the App wrote (an error's text, a log), nor an
// address's values or a call's arguments, which could tell the agent
// anything at all. The agent reads those with its check, as data.

/** What Grasp knows of the App the person asks it to fix. */
export interface FixFacts extends Omit<FrameFacts, "path"> {
  /** The version of it shown: the builders' draft, or the live App. */
  env: WorkspaceEnv;
  /** The draft's revision, or the live version, that is shown. */
  at?: number | undefined;
  /** The App's page shown, as its build names it (`/orders/$orderId`), never its address. */
  page?: string | undefined;
}

/** What is wrong, in one sentence, and what is asked of the agent. */
const introOf = (i18n: I18n, { env, reason, code, call }: FixFacts): string => {
  if (env === "draft" && code === "app.preview_side_effect") {
    return i18n._(
      msg`My version of the App asks for data a preview can't reach. Add sample data for the preview, and keep the real data for the live App:`
    );
  }
  if (env === "live" && code === "permission.unavailable") {
    return i18n._(
      msg`The live App can't reach something it needs. Find out which access is missing, and fix it or tell me what to connect:`
    );
  }
  if (env === "live") {
    return i18n._(
      msg`The live App isn't working as it should. Find out why and fix it in my version:`
    );
  }
  return reason === undefined && code === undefined && call === undefined
    ? i18n._(
        msg`Something in my version of the App isn't working as it should. Find out why and fix it:`
      )
    : i18n._(msg`My version of the App didn't work. Find out why and fix it:`);
};

/** The question that asks the App's chat to fix what `facts` tell of it. */
export const fixQuestion = (i18n: I18n, facts: FixFacts): string => {
  const { env, at, page, reason, code, call } = facts;
  const draft =
    at === undefined ? msg`Shown: Draft` : msg`Shown: Draft, revision ${at}`;
  const live =
    at === undefined ? msg`Shown: Live` : msg`Shown: Live, version ${at}`;
  const lines = [
    env === "live" ? live : draft,
    ...(page === undefined ? [] : [msg`Page: ${page}`]),
    ...(call === undefined ? [] : [msg`Function: ${call}`]),
    ...(code === undefined ? [] : [msg`Error code: ${code}`]),
    ...(code === undefined && reason !== undefined
      ? [msg`What failed: ${reason}`]
      : []),
  ];
  return [
    introOf(i18n, facts),
    ...lines.map((line) => `- ${i18n._(line)}`),
    i18n._(msg`Read the details with your check of the App.`),
  ].join("\n");
};

/**
 * The question that asks to fix what stops the draft from being published:
 * where the check found each problem in a file. What it says of each may
 * quote the App's code or what its preview ran into, so the agent reads
 * that with its own check, as it does the problems of no file's line.
 */
export const publishFixQuestion = (
  i18n: I18n,
  problems: readonly DraftProblem[]
): string => {
  const found = problems.filter(({ line }) => line !== null);
  return [
    i18n._(msg`Fix these problems the check found, so it can be published:`),
    ...found.map(({ at, line }) => `- ${at ?? ""}:${line ?? ""}`),
    i18n._(msg`Read the details with your check of the draft.`),
  ].join("\n");
};
