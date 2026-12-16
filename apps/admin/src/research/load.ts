import type {
  AnonymousBenchmark,
  InterviewerVersion,
  LabResult,
  LabRow,
  PersonaVersion,
  ResearchSettings,
} from "@grasp-os/shared/interview-lab";
import { useRouter } from "@tanstack/react-router";

import { requestInterviews, requestLab } from "./manage.ts";

/** How Research is set up: everything but the interviews, read in one call. */
export interface ResearchSetup {
  /** The labels of the interviewer versions new interviews may use, oldest first. */
  versions: string[];
  /** Every interviewer version staff added, archived ones included, oldest first. */
  interviewers: InterviewerVersion[];
  /** Whether public sign-ups could open: verification, mail, voice and storage. */
  enrollmentConfigured: boolean;
  /** Which services this environment has for staff invitations: voice, audio storage and mail. */
  invitationSetup: Extract<LabResult, { type: "research" }>["invitationSetup"];
  /** Every persona revision, archived ones included, newest first per persona. */
  personas: PersonaVersion[];
  settings: ResearchSettings;
  /** What expired interviews left for comparisons: never an interview of the list. */
  benchmarks: AnonymousBenchmark[];
}

/** Everything the Research pages with interviews show: the setup and every interview. */
export interface ResearchData extends ResearchSetup {
  rows: LabRow[];
}

export type Loaded<Data = ResearchData> =
  | { type: "ready"; data: Data }
  | { type: "error"; message: string };

const failure = (result: LabResult): { type: "error"; message: string } => ({
  type: "error",
  message:
    result.type === "error" ? result.message : "Couldn’t load Interviews.",
});

/** How Research is set up, for the Settings page: no interview is read. */
export const loadSetup = async (): Promise<Loaded<ResearchSetup>> => {
  const research = await requestLab({ action: "research" });
  if (research.type !== "research") {
    return failure(research);
  }
  return {
    type: "ready",
    data: {
      versions: research.versions
        .filter(({ archivedAt }) => archivedAt === null)
        .map(({ label }) => label),
      interviewers: research.versions,
      enrollmentConfigured: research.enrollmentConfigured,
      invitationSetup: research.invitationSetup,
      personas: research.personas,
      settings: research.settings,
      benchmarks: research.benchmarks,
    },
  };
};

/**
 * Research's setup and every interview, older invites too, so results
 * count them all: for the pages that list or compare interviews.
 */
export const loadResearch = async (): Promise<Loaded> => {
  const [list, setup] = await Promise.all([requestInterviews(), loadSetup()]);
  if (list.type !== "list") {
    return failure(list);
  }
  return setup.type === "ready"
    ? { type: "ready", data: { ...setup.data, rows: list.rows } }
    : setup;
};

/** Reads the page's data again, after a change. */
export const useRefresh = (): (() => void) => {
  const router = useRouter();
  return () => {
    void router.invalidate({ sync: true });
  };
};
