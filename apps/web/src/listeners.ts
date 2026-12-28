import { reportError } from "./errors/error-reports.ts";

/**
 * Tells each of `listeners` that what they show changed: one that throws
 * is reported, and the rest are told all the same.
 */
export const tellEach = (listeners: Iterable<() => void>): void => {
  for (const listener of listeners) {
    try {
      listener();
    } catch (error) {
      void reportError("uncaught", error);
    }
  }
};
