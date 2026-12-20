import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";

import type { FrameFacts } from "../pages/page-frame.tsx";
import type { WorkspaceEnv } from "./app-workspace.tsx";

// Fix with Grasp, wherever the App's workspace offers it (the Publish
// panel, an App that doesn't work, the bar's status and its menu): a
// question to the App's chat, which its agent answers by fixing the draft.
// The question is the person's own to the agent, so it says only what Grasp
// itself words: Draft or Live, a number, a code of the platform's. Never
// what whoever wrote the App chose, however short or name-like (a
// function, a file, a page's route, an error's text, an address), which
// could tell the agent anything at all. The agent finds those with its own
// check, as data.

/** What Grasp knows of the App the person asks it to fix. */
export interface FixFacts extends FrameFacts {
  /** The version of it shown: the builders' draft, or the live App. */
  env: WorkspaceEnv;
}

/** What is wrong, in one sentence, and what is asked of the agent. */
const introOf = (i18n: I18n, { env, reason, code }: FixFacts): string => {
  if (
    env === "draft" &&
    (code === "app.preview_no_sample" || code === "app.preview_side_effect")
  ) {
    return i18n._(
      msg`Part of my version of the app asks for something a draft can't do. Make the rest work without it, say plainly in the app that this part only works on Live, and add no made-up data to the code:`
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
  return reason === undefined && code === undefined
    ? i18n._(
        msg`Something in my version of the App isn't working as it should. Find out why and fix it:`
      )
    : i18n._(msg`My version of the App didn't work. Find out why and fix it:`);
};

/** The question that asks the App's chat to fix what `facts` tell of it. */
export const fixQuestion = (i18n: I18n, facts: FixFacts): string => {
  const { env, at, reason, code } = facts;
  const draft =
    at === undefined ? msg`Shown: Draft` : msg`Shown: Draft, revision ${at}`;
  const live =
    at === undefined ? msg`Shown: Live` : msg`Shown: Live, version ${at}`;
  const lines = [
    env === "live" ? live : draft,
    ...(code === undefined ? [] : [msg`Error code: ${code}`]),
    ...(code === undefined && reason !== undefined
      ? [msg`What failed: ${reason}`]
      : []),
  ];
  return [
    introOf(i18n, facts),
    ...lines.map((line) => `- ${i18n._(line)}`),
    i18n._(
      msg`Inspect the App's build, code and diagnostics with your own check tools.`
    ),
  ].join("\n");
};

/**
 * The question that asks to fix what stops the draft from being published.
 * It names none of the problems: each is a file's name and words that may
 * quote the draft's code, which the agent reads with its own check.
 */
export const publishFixQuestion = (i18n: I18n): string =>
  [
    i18n._(
      msg`The check found problems in the draft. Fix them, so it can be published.`
    ),
    i18n._(msg`Read the details with your check of the draft.`),
  ].join("\n");
