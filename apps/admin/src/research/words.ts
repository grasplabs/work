import type {
  LabRow,
  PersonaVariant,
  PersonaVersion,
  ResearchContent,
  RoleFit,
  RoleReview,
} from "@grasp-os/shared/interview-lab";

/** How each variant of a persona behaves. All three share the same data. */
export const variantWords: Record<
  PersonaVariant,
  { label: string; cue: string }
> = {
  open: {
    label: "Open",
    cue: "Shares freely, offers detail without being asked and stays on topic.",
  },
  reserved: {
    label: "Reserved",
    cue: "Gives short answers and shares detail only when asked directly.",
  },
  distracted: {
    label: "Distracted",
    cue: "Drifts to side topics and needs help coming back to the question.",
  },
};

/**
 * The role-play review's words. Every one is an AI estimate from the
 * transcript, for staff only: people play a role in their own way, so it
 * is a sign to check, never a judgment of the participant.
 */
export const estimateNote =
  "AI estimates from the transcript, for staff only. People play a role in their own way: read these as signs to check, never as a judgment of the participant.";

/** Whether the participant's manner matched the variant they were given. */
export const adherenceWords: Record<RoleFit, string> = {
  consistent: "Matched style",
  mixed: "Partly as assigned",
  different: "Played differently",
  unclear: "Unclear",
};
/** Whether what the participant said fits the persona's background and facts. */
export const consistencyWords: Record<RoleFit, string> = {
  consistent: "Stayed in role",
  mixed: "Partly in role",
  different: "Contradicted the persona",
  unclear: "Unclear",
};

export const reveals = [
  "volunteered",
  "prompted",
  "probed",
  "unclassified",
] as const satisfies readonly (keyof RoleReview)[];
export type Reveal = (typeof reveals)[number];
/** How a found fact first came up. */
export const revealWords: Record<Reveal, string> = {
  volunteered: "Volunteered",
  prompted: "On first question",
  probed: "On follow-up",
  unclassified: "Unclassified",
};

/**
 * How an interview's role play went, by the estimate: as assigned (the
 * manner and facts both matched the persona), off script (a
 * different manner, or the persona contradicted), unsure in between, or
 * unreviewed. Off-script interviews stay in every figure.
 */
export type RolePlay = "assigned" | "off" | "unsure" | "unreviewed";
export const rolePlayOf = ({
  roleReview,
}: Pick<LabRow, "roleReview">): RolePlay => {
  if (roleReview === undefined) {
    return "unreviewed";
  }
  const { adherence, consistency } = roleReview;
  if (adherence === "different" || consistency === "different") {
    return "off";
  }
  return adherence === "consistent" && consistency === "consistent"
    ? "assigned"
    : "unsure";
};

/** The filter value that keeps only interviews played as assigned. */
export const playedAsAssigned = "assigned";

export const kindWords = { own: "Own work", lead: "Team lead" } as const;

export const languages = {
  en: "English",
  nl: "Dutch",
  de: "German",
  fr: "French",
  es: "Spanish",
};

export const contentKinds: Record<
  ResearchContent["kind"],
  { label: string; path: string }
> = {
  experiment: { label: "Experiment", path: "experiments" },
  paper: { label: "Paper", path: "papers" },
  study: { label: "Study", path: "studies" },
  benchmark: { label: "Benchmark", path: "benchmarks" },
  demo: { label: "Demo", path: "demos" },
  survey: { label: "Survey", path: "surveys" },
  dataset: { label: "Dataset", path: "datasets" },
};

/** Where published content appears on the public Research site. */
export const contentPath = (content: Pick<ResearchContent, "kind" | "slug">) =>
  `/${contentKinds[content.kind].path}/${content.slug}`;

/** The slug the voice interview experiment keeps. */
export const interviewSlug = "interview";

/** One persona: its current revision, then every earlier one. */
export interface Persona {
  current: PersonaVersion;
  history: PersonaVersion[];
}

/** Revisions grouped by persona, newest revision first, archived ones last. */
export const personasOf = (revisions: readonly PersonaVersion[]): Persona[] =>
  [...Map.groupBy(revisions, (revision) => revision.id).values()]
    .map((group) => {
      const history = group.toSorted((a, b) => b.version - a.version);
      const [current] = history;
      return current === undefined ? null : { current, history };
    })
    .filter((persona) => persona !== null)
    .toSorted(
      (a, b) =>
        Number(a.current.archived) - Number(b.current.archived) ||
        a.current.name.localeCompare(b.current.name)
    );

export const revisionLabel = (
  persona: Pick<PersonaVersion, "name" | "version">
) => `${persona.name} · revision ${persona.version}`;

/** Interviews that used exactly this persona revision. */
export const usedRevision = (
  rows: readonly LabRow[],
  revision: Pick<PersonaVersion, "id" | "version">
) =>
  rows.filter(
    (row) =>
      row.persona?.id === revision.id &&
      row.persona.version === revision.version
  );

export const average = (values: readonly number[]): number | null =>
  values.length === 0
    ? null
    : values.reduce((sum, value) => sum + value, 0) / values.length;

/** A form field's text; a file is none. */
export const textOf = (value: FormDataEntryValue | null | undefined): string =>
  typeof value === "string" ? value : "";

export const uncheckedNotes = (uncertain: number) =>
  uncertain === 0
    ? "None checked"
    : `None checked, ${uncertain} uncertain left out`;
