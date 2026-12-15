import type {
  LabRow,
  PersonaVariant,
  PersonaVersion,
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
    cue: "Shares freely, volunteers detail, and stays on topic.",
  },
  reserved: {
    label: "Reserved",
    cue: "Gives short answers and shares detail only when asked directly.",
  },
  distracted: {
    label: "Distracted",
    cue: "Drifts to side topics and needs gentle steering back.",
  },
};

/**
 * The role-play review's words. Every one is an AI estimate from the
 * transcript, for staff only: people play a role in their own way, so it
 * is a sign to check, never a judgment of the participant.
 */
export const estimateNote =
  "AI estimates from the transcript, for staff only. People play roles in their own way — use these as prompts to inspect, never to judge a participant.";

/** Whether the participant's manner matched the variant they were given. */
export const adherenceWords: Record<RoleFit, string> = {
  consistent: "Matched style",
  mixed: "Partly matched",
  different: "Different style",
  unclear: "Unclear",
};
/** Whether what the participant said fits the persona's background and facts. */
export const consistencyWords: Record<RoleFit, string> = {
  consistent: "Stayed in role",
  mixed: "Partly in role",
  different: "Contradicted persona",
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
/** The filter value of interviews without a persona: participants' own work. */
export const ownWork = "none";
/** The filter value that keeps every interview: no filter. */
export const anyValue = "all";

export const kindWords = { own: "Own work", lead: "Team lead" } as const;

export const languages = {
  en: "English",
  nl: "Dutch",
  de: "German",
  fr: "French",
  es: "Spanish",
};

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

/** A revision's name where room is short: in a select's options. */
export const shortRevisionLabel = (
  persona: Pick<PersonaVersion, "name" | "version">
) => `${persona.name} · rev ${persona.version}`;

/** The choice of participants' own work, where a persona revision could be chosen. */
export const ownWorkLabel = "Own work (no persona)";

/** Interviews that used exactly this persona revision. */
export const usedRevision = <Row extends Pick<LabRow, "persona">>(
  rows: readonly Row[],
  revision: Pick<PersonaVersion, "id" | "version">
): Row[] =>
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
    : `None checked (${uncertain} uncertain excluded)`;
