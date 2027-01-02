import { mapConcurrently } from "@grasp-os/shared/map-concurrently";

/** How many changes a page sends at once: each answers only once it is kept. */
const atOnce = 6;

/**
 * Sends `send` for each of `items`, a few at once. The first refused is
 * thrown, once every one on its way was answered and no more are sent: what
 * is read after it shows all that went through.
 */
export const fewAtOnce = async <T>(
  items: readonly T[],
  send: (item: T) => Promise<unknown>
): Promise<void> => {
  const refused: unknown[] = [];
  await mapConcurrently(items, atOnce, async (item) => {
    if (refused.length > 0) {
      return;
    }
    try {
      await send(item);
    } catch (error) {
      refused.push(error);
    }
  });
  if (refused.length > 0) {
    throw refused[0];
  }
};
