import type {
  AnonymousBenchmark,
  LabResult,
  LabRow,
  PersonaVersion,
  ResearchSettings,
} from "@grasp-os/shared/interview-lab";
import { useRouter } from "@tanstack/react-router";

import { requestLab } from "./manage.ts";

/** Everything the Research pages show, read in one go. */
export interface ResearchData {
  rows: LabRow[];
  /** The labels of the interviewer versions new interviews may use. */
  versions: string[];
  /** Whether public sign-ups could open: verification, mail, voice and storage. */
  enrollmentConfigured: boolean;
  /** Every persona revision, archived ones included, newest first per persona. */
  personas: PersonaVersion[];
  settings: ResearchSettings;
  /** What expired interviews left for comparisons: never an interview of the list. */
  benchmarks: AnonymousBenchmark[];
}
export type Loaded =
  | { type: "ready"; data: ResearchData }
  | { type: "error"; message: string };

const failure = (result: LabResult): Loaded => ({
  type: "error",
  message: result.type === "error" ? result.message : "Couldn’t load Research.",
});

// Read every page before comparing results so older invites count too.
const readRows = async (signal: AbortSignal): Promise<LabResult> => {
  const first = await requestLab({ action: "list" });
  if (first.type !== "list") {
    return first;
  }
  const rows = [...first.rows];
  const append = async (before: number | null): Promise<LabResult> => {
    if (before === null || signal.aborted) {
      return { type: "list", rows, before };
    }
    const page = await requestLab({ action: "list", before });
    if (page.type !== "list") {
      return page;
    }
    rows.push(...page.rows);
    return await append(page.before);
  };
  return await append(first.before);
};

/** Research's data, for a route's loader. */
export const loadResearch = async (signal: AbortSignal): Promise<Loaded> => {
  const [list, research] = await Promise.all([
    readRows(signal),
    requestLab({ action: "research" }),
  ]);
  if (list.type !== "list") {
    return failure(list);
  }
  if (research.type !== "research") {
    return failure(research);
  }
  return {
    type: "ready",
    data: {
      rows: list.rows,
      versions: research.versions
        .filter(({ archivedAt }) => archivedAt === null)
        .map(({ label }) => label),
      enrollmentConfigured: research.enrollmentConfigured,
      personas: research.personas,
      settings: research.settings,
      benchmarks: research.benchmarks,
    },
  };
};

/** Reads the page's data again, after a change. */
export const useRefresh = (): (() => void) => {
  const router = useRouter();
  return () => {
    void router.invalidate({ sync: true });
  };
};
