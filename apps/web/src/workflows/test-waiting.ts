import { listedDecisions } from "@grasp-os/shared/decisions";
import type { DecisionPage, DecisionView } from "@grasp-os/shared/decisions";

// Core's pages of the decisions that wait for the reader, for the tests of
// what lists them.

/** The page of `waiting`, all that wait, after `cursor`: how many came before it. */
export const pageOf = (
  waiting: readonly DecisionView[],
  cursor = "0"
): DecisionPage => {
  const from = Number(cursor);
  const to = from + listedDecisions;
  return {
    items: waiting.slice(from, to),
    next: to < waiting.length ? String(to) : null,
    total: waiting.length,
  };
};
