import { AsyncLocalStorage } from "node:async_hooks";

// What each stage of a build took, for the line it logs (`build.gate`,
// apps/drafts/drafts.ts; `preview.prepare`, apps/drafts/preview.ts): noted by the code that
// runs each stage, however deep (the tidy, the compiler's call, the type
// check), into the line under way, if one is; outside one, noting does
// nothing. Milliseconds are wall time as the stage is awaited: an
// isolate's clock stands still while it computes, so the stages inside
// one call of the compiler (transform, imports, route tree, CSS) are one.

/** A line's fields: milliseconds, counts and words, never anything of the App's. */
export type StageFields = Record<string, string | number>;

const lines = new AsyncLocalStorage<{ fields: StageFields; from: number }>();

/** `work`, run with what its stages take noted into `fields`. */
export const withStages = async <T>(
  fields: StageFields,
  work: () => Promise<T>
): Promise<T> => await lines.run({ fields, from: Date.now() }, work);

/** The line under way, if one is: its fields so far, and how long since it began. */
export const stagesSoFar = ():
  | { fields: StageFields; ms: number }
  | undefined => {
  const line = lines.getStore();
  return line === undefined
    ? undefined
    : { fields: line.fields, ms: Date.now() - line.from };
};

/**
 * `work`, its milliseconds added to `name` of the line under way: a stage
 * that runs twice adds up.
 */
export const timedStage = async <T>(
  name: string,
  work: () => Promise<T>
): Promise<T> => {
  const line = lines.getStore();
  if (line === undefined) {
    return await work();
  }
  const from = Date.now();
  try {
    return await work();
  } finally {
    line.fields[name] = Number(line.fields[name] ?? 0) + Date.now() - from;
  }
};

/** Notes `fields` on the line under way. */
export const noteStages = (fields: StageFields): void => {
  const line = lines.getStore();
  if (line !== undefined) {
    Object.assign(line.fields, fields);
  }
};

/**
 * Adds `counts` to the line of the build under way, if one is: what a
 * stage that runs more than once (each batch of a lint) counts in all.
 */
export const countStages = (counts: Readonly<Record<string, number>>): void => {
  const line = lines.getStore();
  if (line !== undefined) {
    for (const [name, count] of Object.entries(counts)) {
      line.fields[name] = Number(line.fields[name] ?? 0) + count;
    }
  }
};
