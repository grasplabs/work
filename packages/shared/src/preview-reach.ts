// What an App's preview of its draft can't reach: it runs on a store of
// test data and reads sample mail and calendars, with no connection, Brain
// or model bound (core's apps/drafts/runs.ts, apps/drafts/sample-resources.ts).

/** The preview's own limits, which nothing lifts but publishing. */
const limits: ReadonlySet<unknown> = new Set([
  "app.preview_side_effect",
  "app.preview_no_sample",
]);

/**
 * The refusals of what a draft's code asked for past the preview's own
 * store: the preview's limits, or a permission nobody gave. The draft's
 * check shows them as warnings and never fails on them, as code that uses a
 * connection is no mistake.
 */
const codes: ReadonlySet<unknown> = new Set([
  ...limits,
  "permission.unavailable",
]);

/** Whether `code` refuses what a draft never does: trying again can't help. */
export const isPreviewLimit = (code: unknown): boolean => limits.has(code);

/** Whether `code` refuses what a preview can't reach. */
export const isOutOfReach = (code: unknown): boolean => codes.has(code);
