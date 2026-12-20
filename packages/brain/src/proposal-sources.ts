/** A hand-over placeholder, never evidence of a repeated request. */
export const oversizedChatQuestion =
  "A question asked in a chat, too large to keep.";

/** Run hand-over and skill drafting share the stored format. Only the result
 * after a success can be an example. Never fetch a withheld result again. */
export const runStatusText = (status: string): string =>
  `Workflow run ${status}.`;
export const oversizedRunResult = "Its result was too large to keep.";

const completedPrefix = `${runStatusText("completed")}\n\n`;
const emptyResults = new Set([
  "",
  "null",
  '""',
  "[]",
  "{}",
  oversizedRunResult,
]);

/** The redacted result kept by hand-over, if any. */
export const completedRunResult = (text: string): string | null => {
  if (!text.startsWith(completedPrefix)) {
    return null;
  }
  const result = text.slice(completedPrefix.length).trim();
  return emptyResults.has(result) ? null : result;
};
