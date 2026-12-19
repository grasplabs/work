import { msg } from "@lingui/core/macro";

/**
 * What tells a draft from the live App, said in the same words wherever a
 * draft runs: on Draft in the workspace's switch (apps/app-workspace.tsx)
 * and over the draft's full page (page-frame.tsx).
 */
export const draftRule = msg`Draft runs on made-up data, Live on your own.`;
