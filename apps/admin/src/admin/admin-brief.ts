import "@tanstack/react-start/server-only";
import type { AdminView } from "@grasp-os/shared/admin/admin-view";
import type {
  Need,
  OnboardingStage,
} from "@grasp-os/shared/admin/onboarding-admin";

import { phaseOf } from "./admin-health.ts";
import type { AdminPhase } from "./admin-health.ts";
import { todoOf } from "./admin-todo.ts";
import type { Todo } from "./admin-todo.ts";

/**
 * What a person at Grasp takes into the next conversation with a company: where it stands, what
 * to bring up, and the next steps. Worked out from the view on its
 * day, so it is the same brief in the admin, in its chat and through its MCP. Pure.
 */
export interface Brief {
  phase: AdminPhase;
  stage: OnboardingStage;
  percent: number;
  threshold: number;
  /** What needs Grasp there that is worth saying to the company, the most pressing first. */
  bringUp: Need[];
  /** What the step the company is at still asks, before the next one; none once Grasp is open. */
  next: Todo[];
  /** Once open: the work with the most hours, the most first. */
  opportunities: { id: string; name: string; hours: number }[];
}

/** At most this many of each, so the brief fits in one look. */
export const BRIEF_ITEMS = 3;

/** What is worth saying to the company itself; the rest is Grasp's own to do. */
export const WITH_COMPANY: readonly Need["kind"][] = [
  "paused",
  "go",
  "short",
  "blocked",
  "lead",
  "quiet",
  "agreement",
  "overdue",
  "split",
];

export const briefOf = (view: AdminView): Brief => {
  const todo = todoOf(view);
  const opportunities = view.value.works
    .filter((work) => work.hours !== null && work.hours > 0)
    .map((work) => ({
      id: work.evidence.id,
      name: work.evidence.work.name,
      hours: work.hours ?? 0,
    }))
    .toSorted((a, b) => b.hours - a.hours);
  return {
    phase: phaseOf(view),
    stage: view.stage,
    percent: view.knowledge.percent,
    threshold: view.knowledge.threshold,
    bringUp: view.needs
      .filter((need) => WITH_COMPANY.includes(need.kind))
      .slice(0, BRIEF_ITEMS),
    next: view.open
      ? []
      : todo.todos.filter((each) => !each.done).slice(0, BRIEF_ITEMS),
    opportunities: view.open ? opportunities.slice(0, BRIEF_ITEMS) : [],
  };
};
