import { isExpectedError } from "@grasp-os/shared/errors";

/**
 * What `read` answers, or `refused` when it refuses with an expected error:
 * a definite no to the reader (not found, forbidden, erased, withdrawn).
 * Anything else, a database or an object away, a timeout, is thrown: a
 * check of what may be read that failed answers nothing, so nothing is
 * taken as unreadable for an outage (chat/assistant/history-access.ts).
 */
export const refusedOr = async <T>(
  read: () => Promise<T>,
  refused: T
): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    if (isExpectedError(error)) {
      return refused;
    }
    throw error;
  }
};
