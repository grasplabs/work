/**
 * Every interview, newest first unless staff sort it otherwise: where each
 * one stands at a glance, then searchable and filtered by stage, persona
 * and version, with the two ways to invite: by email, or by a personal
 * link staff share themselves. Narrow, the menus wait in a Filter
 * interviews dialog behind one Filters button, so a phone shows the
 * interviews right under the search. One interview opens in place, by its
 * id in the address. The filters and the order live in the route's own React
 * state, never storage or history (a search holds names and addresses), so
 * opening an interview and coming back by its crumb or Back finds the list
 * as it was left. The address names at most a stage, one of a fixed few,
 * for a link from the results: the list opens on it, and once the list is
 * changed the address drops it.
 */
import type { LabResult, LabRow } from "@grasp-os/shared/interview-lab";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Combobox } from "@grasp-os/ui/components/combobox";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import {
  Icon,
  LinkIcon,
  MailIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
} from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useRef, useState } from "react";
import type { Dispatch, ReactElement, ReactNode, SetStateAction } from "react";

import { Choice } from "../admin/choice.tsx";
import { DataRows } from "../admin/data-rows.tsx";
import type { DataColumn, RowLook } from "../admin/data-rows.tsx";
import { PageLoading } from "../admin/failure.tsx";
import { EmptyPart } from "../admin/page-part.tsx";
import { AdminPage } from "../admin/page.tsx";
import { formatDate, plural } from "../admin/words.ts";
import { InterviewDetail } from "./detail.tsx";
import { Invite } from "./invite.tsx";
import { loadResearch, loadSetup, useRefresh } from "./load.ts";
import type { Loaded, ResearchData, ResearchSetup } from "./load.ts";
import { requestLab } from "./manage.ts";
import { ResearchLoad, ResearchPage, researchCrumb } from "./page.tsx";
import { clock } from "./recording.ts";
import { emailNeeds, linkNeeds, needsWords } from "./sending.ts";
import type { Sending } from "./sending.ts";
import {
  Delivery,
  failedEmail,
  Status,
  statusWords,
  unconfirmedEmail,
} from "./status.tsx";
import {
  anyValue,
  ownWork,
  personasOf,
  rolePlayOf,
  variantWords,
} from "./words.ts";

// Where the four menus, stage, order, persona and version, would no longer
// sit side by side with their words whole, the list is narrow: they wait
// in a dialog behind one Filters button.
const NARROW = "@container (width < 48rem)";

const styles = stylex.create({
  // The two ways to invite, side by side at every width.
  invite: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  inviteIcon: {
    display: { default: "inline-flex", "@media (width < 23rem)": "none" },
  },
  part: {
    display: "grid",
    gap: space["4"],
    minWidth: 0,
    containerType: "inline-size",
  },
  // Wide, the search with how many are shown and Refresh at its end, the
  // menus in a row under it. Narrow, the search across the whole line, the
  // Filters button and how many are shown under it, then the filters on.
  toolbar: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) auto",
      [NARROW]: "auto minmax(0, 1fr)",
    },
    columnGap: space["2"],
    rowGap: { default: space["3"], [NARROW]: space["2"] },
  },
  search: {
    gridRow: 1,
    gridColumn: { default: 1, [NARROW]: "1 / -1" },
  },
  filtersButton: {
    display: { default: "none", [NARROW]: "inline-flex" },
    gridRow: { default: null, [NARROW]: 2 },
    gridColumn: { default: null, [NARROW]: 1 },
    justifySelf: "start",
    alignSelf: "start",
  },
  // Wide, the menus in a row under the search, in two groups side by
  // side: what stage and in which order, then whose and which version.
  // Narrow, none here: the dialog holds them.
  filters: {
    display: { default: "grid", [NARROW]: "none" },
    gridColumn: "1 / -1",
    gridRow: 2,
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    columnGap: space["2"],
    minWidth: 0,
  },
  group: {
    display: "grid",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: space["2"],
    minWidth: 0,
  },
  // In the dialog, each menu under its label on a row of its own, the
  // width of the dialog.
  rows: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["2"],
  },
  // Narrow, the filters that are on, by name, and an order other than
  // newest first, under the Filters button; wide, the menus show them.
  folded: {
    display: { default: "none", [NARROW]: "flex" },
    gridColumn: "1 / -1",
    gridRow: 3,
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: space["1"],
    minWidth: 0,
  },
  narrowing: {
    display: "flex",
    flexWrap: "wrap",
    gap: space["1"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // Reserve a full line for the count, Clear all and Refresh on small
  // phones.
  compactCount: {
    gridColumn: { default: 2, [NARROW]: "1 / -1" },
    gridRow: { default: 1, [NARROW]: "auto" },
    justifySelf: { default: "end", [NARROW]: "stretch" },
    justifyContent: "space-between",
  },
  shown: {
    display: "flex",
    whiteSpace: "nowrap",
    alignItems: "center",
    justifySelf: "end",
    gap: space["2"],
    gridRow: { default: 1, [NARROW]: 2 },
    gridColumn: 2,
    fontVariantNumeric: "tabular-nums",
  },
  // Clear all and Refresh together at the line's end.
  shownActions: { display: "flex", alignItems: "center", gap: space["1"] },
  inline: {
    display: "inline-flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
  },
  figure: { fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" },
  quiet: { color: colors.mutedForeground },
  score: { display: "inline-grid", minWidth: "max-content", rowGap: 0 },
  weighted: {
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  // A participant's address, where another has the same name: quiet and
  // small, under the name, whole, broken anywhere rather than cut.
  address: {
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
    overflowWrap: "anywhere",
  },
  // In the table, on a line of its own under the name.
  addressBelow: { display: "block" },
  // An interview on a card, below 84rem where the table stacks, in as few
  // lines as its words allow, read top down: where it stands, what it
  // gave where it gave anything, then quietly whose and when.
  summary: {
    display: "grid",
    justifySelf: "stretch",
    rowGap: space["1"],
    minWidth: 0,
  },
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
    minWidth: 0,
  },
  facts: {
    display: "flex",
    flexWrap: "wrap",
    columnGap: space["3"],
    rowGap: 0,
    minWidth: 0,
  },
  value: { color: colors.foreground, fontVariantNumeric: "tabular-nums" },
  context: { color: colors.mutedForeground, minWidth: 0 },
});

/**
 * The role, as assigned or chosen. A link left open shows no role until
 * its participant has chosen one, never "Own work" before they did.
 */
const personaOf = (row: LabRow) => {
  if (row.persona !== undefined) {
    return `${row.personaName ?? "Persona"} · ${variantWords[row.persona.variant].label}`;
  }
  return row.awaitingChoice === true ? "Not chosen yet" : "Own work";
};

const notAgreed = (row: LabRow) =>
  row.status === "invited" || row.status === "opened";

// How much audio the interview kept, as the player writes a length: never
// a promise that it holds the whole conversation. Recording is required to
// take part, so only an earlier opt-in is marked.
const audioOf = (row: LabRow): string => {
  // Agreed to before recording was required, a row may not say: optional.
  const optional = row.recordingRequired !== true;
  if (notAgreed(row)) {
    return "Not started";
  }
  if (row.recordedMs === undefined) {
    return "None kept";
  }
  if (row.recordedMs > 0) {
    return optional
      ? `${clock(row.recordedMs)} · opt-in`
      : clock(row.recordedMs);
  }
  return row.status === "started" ? "None yet" : "None";
};

const Quiet = ({ children }: { children: string }) => (
  <span {...stylex.props(styles.quiet)}>{children}</span>
);

const offScript = (row: LabRow) =>
  rolePlayOf(row) === "off" ? (
    <Badge variant="warning" size="sm">
      Off script
    </Badge>
  ) : null;

/** Show the stage and any email that still needs attention. */
const standing = (row: LabRow) => (
  <>
    <Status status={row.status} />
    {row.delivery === "pending" || failedEmail(row) || unconfirmedEmail(row) ? (
      <Delivery row={row} />
    ) : null}
  </>
);

const audioCell = (row: LabRow) => {
  const audio = audioOf(row);
  return row.recordedMs !== undefined && row.recordedMs > 0 ? (
    <span {...stylex.props(styles.figure)}>{audio}</span>
  ) : (
    <Quiet>{audio}</Quiet>
  );
};

const invitedCell = (row: LabRow) => (
  <span {...stylex.props(styles.figure)}>
    {formatDate(new Date(row.createdAt).toISOString())}
  </span>
);

const scoreCell = (row: LabRow) => {
  if (row.score === undefined) {
    return <Quiet>No score</Quiet>;
  }
  // The raw score leads; the weighted one, where the revision has fact
  // depths, stands quietly under it.
  return (
    <span {...stylex.props(styles.score)}>
      <span {...stylex.props(styles.figure)}>{`${row.score} / 100`}</span>
      {row.weightedScore === undefined ? null : (
        <span
          {...stylex.props(styles.weighted)}
        >{`${row.weightedScore} weighted`}</span>
      )}
    </span>
  );
};

const ratingCell = (row: LabRow) =>
  row.rating === null ? (
    <Quiet>Unrated</Quiet>
  ) : (
    <span {...stylex.props(styles.figure)}>{`${row.rating} / 5`}</span>
  );

// A card draws its facts itself (cardSummary), as a grid: none of DataRows'.
const onCard = () => null;

// Off-script interviews stay in every figure; the flag says which they are.
const columns: DataColumn<LabRow>[] = [
  {
    id: "persona",
    head: "Persona",
    cell: (row) =>
      rolePlayOf(row) === "off" ? (
        <span {...stylex.props(styles.inline)}>
          {personaOf(row)}
          {offScript(row)}
        </span>
      ) : (
        personaOf(row)
      ),
    wrap: true,
    fact: onCard,
  },
  {
    id: "version",
    head: "Version",
    cell: (row) => row.version,
    fact: onCard,
  },
  {
    id: "status",
    head: "Status",
    cell: (row) => (
      <span {...stylex.props(styles.inline)}>{standing(row)}</span>
    ),
    fact: onCard,
  },
  { id: "recording", head: "Audio", cell: audioCell, fact: onCard },
  { id: "invited", head: "Invited", cell: invitedCell, fact: onCard },
  { id: "score", head: "Score", cell: scoreCell, fact: onCard },
  { id: "rating", head: "Participant rating", cell: ratingCell, fact: onCard },
];

/** One fact on a card: its quiet label, then its value. */
const CardFact = ({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) => (
  <span>
    {`${label} `}
    <span {...stylex.props(styles.value)}>{children}</span>
  </span>
);

// A card names a score, a rating or audio only where there is one, or,
// once the interview is completed, where its absence says something.
const cardScore = (row: LabRow) => {
  if (row.score === undefined) {
    return row.status === "completed" ? <Quiet>No score</Quiet> : null;
  }
  return (
    <CardFact label="Score">
      {`${row.score} / 100`}
      {row.weightedScore === undefined ? null : (
        <Quiet>{`, ${row.weightedScore} weighted`}</Quiet>
      )}
    </CardFact>
  );
};

const cardAudio = (row: LabRow) => {
  if (row.recordedMs !== undefined && row.recordedMs > 0) {
    return <CardFact label="Audio">{audioOf(row)}</CardFact>;
  }
  return row.status === "completed" ? (
    <CardFact label="Audio">
      <Quiet>{audioOf(row)}</Quiet>
    </CardFact>
  ) : null;
};

/**
 * Whose interview and when, on one quiet line: the persona (its variant
 * alone where the participant goes by the persona's own name, as a staff
 * test does), the version and the day of the invitation.
 */
const contextOf = (row: LabRow) =>
  [
    row.persona !== undefined && row.personaName === row.name
      ? `Persona · ${variantWords[row.persona.variant].label}`
      : personaOf(row),
    row.version,
    `Invited ${formatDate(new Date(row.createdAt).toISOString())}`,
  ].join(" · ");

/**
 * An interview on a phone or a narrow window, under its name: its address
 * where another has the same name, then its stage, then what it gave
 * where there is anything, then whose and when, so a phone shows several
 * interviews at once and each reads at a glance.
 */
const cardSummary = (row: LabRow, address: string | undefined) => {
  const score = cardScore(row);
  const audio = cardAudio(row);
  const gave = score !== null || row.rating !== null || audio !== null;
  return (
    <span {...stylex.props(styles.summary)}>
      {address === undefined ? null : (
        <span {...stylex.props(styles.address)}>{address}</span>
      )}
      <span {...stylex.props(styles.line)}>
        {standing(row)}
        {offScript(row)}
      </span>
      {gave ? (
        <span {...stylex.props(styles.facts)}>
          {score}
          {row.rating === null ? null : (
            <CardFact label="Participant rating">{`${row.rating} / 5`}</CardFact>
          )}
          {audio}
        </span>
      ) : null}
      <span {...stylex.props(styles.context)}>{contextOf(row)}</span>
    </span>
  );
};

/**
 * Each row's address, where another interview has the same name, as every
 * interview of one persona has the persona's: shown quietly under the
 * name and part of its link's name, never in place of the name.
 */
const addressesOf = (rows: readonly LabRow[]) => {
  const counts = Map.groupBy(rows, (row) => row.name);
  return (row: LabRow) =>
    (counts.get(row.name)?.length ?? 0) > 1 ? row.email : undefined;
};

const interviewLink = (
  row: LabRow,
  look: RowLook,
  address: string | undefined
) => (
  <Link
    {...look}
    aria-label={`Open ${row.name}${address === undefined ? "" : ` ${address}`}`}
    to="/research/interviews"
    search={{ interview: row.id }}
  >
    {/* A table's look marks its row's target: there the address stands
        under the name. A card's lead (cardSummary) shows it instead. */}
    {look["data-row-target"] === undefined || address === undefined ? (
      look.children
    ) : (
      <>
        {look.children}{" "}
        <span {...stylex.props(styles.address, styles.addressBelow)}>
          {address}
        </span>
      </>
    )}
  </Link>
);

/**
 * The stages a link can open the list on (`?stage=`): those the results
 * point to. Only these codes, never a name, address or search.
 */
export const linkedStages = [
  "started",
  "email-failed",
  "email-unconfirmed",
] as const;
export type LinkedStage = (typeof linkedStages)[number];

const undelivered: LinkedStage = "email-failed";
const unconfirmed: LinkedStage = "email-unconfirmed";
/** The stage filter of interviews whose role play went off script. */
const offScriptStage = "off-script";

/** The orders the list can take; newest first, unless staff choose another. */
const sorts = [
  { value: "newest", label: "Newest" },
  { value: "oldest", label: "Oldest" },
  // As the personas' own order says it.
  { value: "name", label: "Name A to Z" },
] as const;
type Sort = (typeof sorts)[number]["value"];
const newest: Sort = "newest";

const names = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

// Interviews of one name keep newest first among them.
const ordered = (rows: readonly LabRow[], sort: Sort) =>
  rows.toSorted((a, b) => {
    if (sort === "oldest") {
      return a.createdAt - b.createdAt;
    }
    const byName = sort === "name" ? names.compare(a.name, b.name) : 0;
    return byName === 0 ? b.createdAt - a.createdAt : byName;
  });

interface Filters {
  query: string;
  version: string;
  persona: string;
  /** Stage, email outcome, off-script role play, or all interviews. */
  stage: string;
  /** Not a filter: the order, which hides no interview. */
  sort: Sort;
}
const all: Filters = {
  query: "",
  version: anyValue,
  persona: anyValue,
  stage: anyValue,
  sort: newest,
};

const statuses: LabRow["status"][] = [
  "invited",
  "opened",
  "started",
  "completed",
  "revoked",
];

const inStage = (row: LabRow, stage: string) => {
  if (stage === anyValue) {
    return true;
  }
  if (stage === offScriptStage) {
    return rolePlayOf(row) === "off";
  }
  if (stage === unconfirmed) {
    return unconfirmedEmail(row);
  }
  return stage === undelivered ? failedEmail(row) : row.status === stage;
};

// Everything but the stage: the stages count what the other filters leave.
const matchesOthers = (row: LabRow, filters: Filters) => {
  const query = filters.query.trim().toLowerCase();
  const persona =
    filters.persona === anyValue ||
    (filters.persona === ownWork
      ? row.persona === undefined && row.awaitingChoice !== true
      : row.persona?.id === filters.persona);
  return (
    persona &&
    (filters.version === anyValue || row.version === filters.version) &&
    [
      row.name,
      row.company,
      row.title,
      row.team,
      row.email ?? "",
      row.personaName ?? "",
      statusWords(row.status),
      row.version,
    ].some((value) => value.toLowerCase().includes(query))
  );
};

/** A stage filter's name, as its toggle says it. */
const stageWords = (stage: string): string => {
  if (stage === undelivered) {
    return "Email failed";
  }
  if (stage === unconfirmed) {
    return "Email unconfirmed";
  }
  if (stage === offScriptStage) {
    return "Off script";
  }
  const status = statuses.find((each) => each === stage);
  return status === undefined ? "All stages" : statusWords(status);
};

const menuFiltersActive = (filters: Filters) =>
  filters.version !== anyValue ||
  filters.persona !== anyValue ||
  filters.stage !== anyValue;

const filtered = (filters: Filters) =>
  filters.query.trim() !== "" || menuFiltersActive(filters);

/**
 * The stages, in one menu, each with how many interviews it holds. After
 * them, those that ask staff to look: emails that failed or are
 * unconfirmed, and role plays that went off script, each only while it
 * holds one or is chosen.
 */
const Stages = ({
  rows,
  stage,
  size,
  onChange,
}: {
  rows: readonly LabRow[];
  stage: string;
  size: "default" | "lg";
  onChange: (stage: string) => void;
}) => {
  const failed = rows.filter(failedEmail).length;
  const uncertain = rows.filter(unconfirmedEmail).length;
  const offScripts = rows.filter((row) => rolePlayOf(row) === "off").length;
  const options = [
    { value: anyValue, count: rows.length },
    ...statuses.map((status) => ({
      value: status,
      count: rows.filter((row) => row.status === status).length,
    })),
    // Shown only while there is something to fix, or while it is chosen.
    ...(failed > 0 || stage === undelivered
      ? [{ value: undelivered, count: failed }]
      : []),
    ...(uncertain > 0 || stage === unconfirmed
      ? [{ value: unconfirmed, count: uncertain }]
      : []),
    ...(offScripts > 0 || stage === offScriptStage
      ? [{ value: offScriptStage, count: offScripts }]
      : []),
  ].map((option) => ({ ...option, label: stageWords(option.value) }));
  return (
    <Choice
      label="Filter by stage"
      size={size}
      items={options.map(({ value, label, count }) => ({
        value,
        label: rows.length === 0 ? label : `${label} · ${count}`,
      }))}
      value={stage}
      onValueChange={onChange}
    />
  );
};

type Inviting = "link" | "email" | null;

/**
 * Whether each way to invite can be used now, as Research checks before it
 * issues one (sending.ts): never while interviews are paused.
 */
const availabilityOf = (data: ResearchData) => {
  const link = linkNeeds(data.invitationSetup, data.versions);
  const email = emailNeeds(data.invitationSetup, data.versions);
  const { paused } = data.settings;
  return {
    link,
    email,
    canLink: link.length === 0 && !paused,
    canEmail: email.length === 0 && !paused,
  };
};

type Availability = ReturnType<typeof availabilityOf>;

/**
 * Why an invitation can't be sent, once, under the header: a pause says so in
 * the page's own alert, so this names only what else is missing.
 */
const InviteNotice = ({
  availability,
  paused,
}: {
  availability: Availability;
  paused: boolean;
}) => {
  const { link, email } = availability;
  if (link.length > 0) {
    return (
      <Alert variant="warning">
        <AlertTitle>Invitations unavailable</AlertTitle>
        <AlertDescription>
          {`Personal links need ${needsWords(link)}.${email.length > link.length ? ` Email invitations need ${needsWords(email)}.` : ""} `}
          <Link to="/research/settings">Settings</Link> shows what to set up.
        </AlertDescription>
      </Alert>
    );
  }
  // While paused, the page's alert already says why nothing can be sent.
  if (email.length > 0 && !paused) {
    return (
      <Alert>
        <AlertTitle>Email invitations unavailable</AlertTitle>
        <AlertDescription>
          {`Email invitations need ${needsWords(email)}. Create a personal link instead and share it yourself, or `}
          <Link to="/research/settings">set it up in Settings</Link>.
        </AlertDescription>
      </Alert>
    );
  }
  return null;
};

/** What the empty list suggests: only a way to invite that works now. */
const emptyWords = ({ canLink, canEmail }: Availability) => {
  const shown =
    "Interviews, recordings, feedback, and scores will appear here.";
  if (canEmail) {
    return `Send an email invitation or create a personal link. ${shown}`;
  }
  return canLink ? `Create a personal link to share yourself. ${shown}` : shown;
};

const FilterSummary = ({
  count,
  total,
  clear,
  refresh,
}: {
  count: number;
  total: number;
  clear?: () => void;
  refresh: () => void;
}) => (
  <span {...stylex.props(styles.shown, clear && styles.compactCount)}>
    <Text size="sm" color="muted" as="span" aria-live="polite">
      {`${count} of ${total} shown`}
    </Text>
    <span {...stylex.props(styles.shownActions)}>
      {clear && (
        <Button variant="ghost" size="sm" onClick={clear}>
          Clear all
        </Button>
      )}
      <Button
        aria-label="Refresh interviews"
        size="icon-sm"
        variant="ghost"
        onClick={refresh}
      >
        <Icon icon={RefreshCwIcon} />
      </Button>
    </span>
  </span>
);

/**
 * Narrow, with the filters folded: those on, by name, then an order other
 * than newest first, apart from them, as it hides no interview.
 */
const Folded = ({
  narrowing,
  sort,
}: {
  narrowing: readonly string[];
  sort: Sort;
}) => {
  const sorted = sort !== newest;
  if (narrowing.length === 0 && !sorted) {
    return null;
  }
  return (
    <div {...stylex.props(styles.folded)}>
      {narrowing.length === 0 ? null : (
        <ul aria-label="Filters on" {...stylex.props(styles.narrowing)}>
          {narrowing.map((words) => (
            <li key={words}>
              <Badge variant="secondary" size="sm">
                {words}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {sorted ? (
        <Text size="xs" color="muted" as="span">
          {sort === "oldest" ? "Oldest first" : "Sorted by name"}
        </Text>
      ) : null}
    </div>
  );
};

/**
 * The dialog's way back to the list: what it shows, counted as the menus
 * change.
 */
const showWords = (count: number) =>
  `Show ${count} ${plural(count, "interview", "interviews")}`;

/** The second group's name: the version alone while there is no persona. */
const whoWords = (personas: boolean) =>
  personas ? "Persona and version" : "Version";

/** One menu: in the dialog under its label, in the toolbar named alone. */
const Labelled = ({
  label,
  labelled,
  children,
}: {
  label: string;
  labelled: boolean;
  children: ReactElement;
}) =>
  labelled ? (
    <Field>
      <FieldLabel>{label}</FieldLabel>
      {children}
    </Field>
  ) : (
    children
  );

interface Choosing {
  /** The interviews every filter but the stage leaves, counted by stage. */
  others: readonly LabRow[];
  filters: Filters;
  change: (next: Partial<Filters>) => void;
  personaItems: { value: string; label: string }[];
  versionItems: { value: string; label: string }[];
  /** Whether there is a persona to filter by. */
  personas: boolean;
}

/**
 * The menus that narrow and order the list, in two groups: what stage and
 * in which order, then whose and which version. Drawn in one place at a
 * time, never twice: in the toolbar where the list is wide, two abreast
 * in each group; in the dialog where it is narrow, each under its label
 * (`labelled`) on a row of its own.
 */
const FilterMenus = ({
  others,
  filters,
  change,
  personaItems,
  versionItems,
  personas,
  labelled,
}: Choosing & { labelled: boolean }) => (
  <>
    <fieldset
      aria-label="Stage and order"
      {...stylex.props(styles.group, labelled && styles.rows)}
    >
      <Labelled label="Stage" labelled={labelled}>
        <Stages
          size={labelled ? "lg" : "default"}
          rows={others}
          stage={filters.stage}
          onChange={(stage) => {
            change({ stage });
          }}
        />
      </Labelled>
      <Labelled label="Sort" labelled={labelled}>
        <Choice
          label="Sort interviews"
          size={labelled ? "lg" : "default"}
          items={sorts}
          value={filters.sort}
          onValueChange={(sort) => {
            change({
              sort: sorts.find(({ value }) => value === sort)?.value ?? newest,
            });
          }}
        />
      </Labelled>
    </fieldset>
    <fieldset
      aria-label={whoWords(personas)}
      {...stylex.props(styles.group, labelled && styles.rows)}
    >
      {/* Emptied text chooses every one again: a filter is never blank. */}
      {personas ? (
        <Labelled label="Persona" labelled={labelled}>
          <Combobox
            aria-label="Filter by persona"
            size={labelled ? "lg" : "default"}
            triggerLabel="Show the personas"
            placeholder="Search personas"
            items={personaItems}
            value={filters.persona}
            onValueChange={(persona) => {
              change({ persona: persona ?? anyValue });
            }}
          />
        </Labelled>
      ) : null}
      <Labelled label="Version" labelled={labelled}>
        <Combobox
          aria-label="Filter by version"
          size={labelled ? "lg" : "default"}
          triggerLabel="Show the versions"
          placeholder="Search versions"
          items={versionItems}
          value={filters.version}
          onValueChange={(version) => {
            change({ version: version ?? anyValue });
          }}
        />
      </Labelled>
    </fieldset>
  </>
);

const FilterPanel = ({
  includeSearch,
  choosing,
  count,
  clear,
}: {
  includeSearch: boolean;
  choosing: Choosing;
  count: number;
  clear: () => void;
}) => {
  const { filters } = choosing;
  const active = filtered(filters);
  const empty = count === 0 && active;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Filter interviews</DialogTitle>
        {empty ? (
          <Text size="sm" color="secondary">
            {menuFiltersActive(filters)
              ? "No interviews match these filters."
              : "No interviews match your search."}
          </Text>
        ) : null}

        {active && (includeSearch || filters.sort !== newest) ? (
          <DialogDescription>
            {includeSearch
              ? "Clear all resets search and filters."
              : "Clear all keeps the sort order."}
          </DialogDescription>
        ) : null}
      </DialogHeader>
      <DialogBody>
        <div {...stylex.props(styles.rows)}>
          {includeSearch ? (
            <Field>
              <FieldLabel>Search</FieldLabel>
              <Input
                type="search"
                size="lg"
                autoComplete="off"
                value={filters.query}
                onChange={(event) => {
                  choosing.change({ query: event.target.value });
                }}
              />
            </Field>
          ) : null}
          <FilterMenus {...choosing} labelled />
        </div>
        {/* The list's count is outside the dialog's accessibility tree. */}
        <output {...stylex.props(visuallyHidden)}>
          {`${count} ${plural(count, "interview matches", "interviews match")}`}
        </output>
      </DialogBody>
      <DialogFooter>
        <Button
          variant={empty ? "default" : "outline"}
          disabled={!active}
          focusableWhenDisabled
          onClick={clear}
        >
          Clear all
        </Button>
        <DialogClose variant={count === 0 ? "outline" : "default"}>
          {count === 0 ? "Back to list" : showWords(count)}
        </DialogClose>
      </DialogFooter>
    </>
  );
};

const Directory = ({
  data,
  refresh,
  filters,
  setFilters,
}: {
  data: ResearchData;
  refresh: () => void;
  filters: Filters;
  setFilters: Dispatch<SetStateAction<Filters>>;
}) => {
  const [inviting, setInviting] = useState<Inviting>(null);
  // Narrow, whether the Filter interviews dialog is open, and whether it
  // is still on its way out: until it has gone, the menus are its, so
  // they are never on the page twice.
  // Keep the search field mounted while staff correct or erase the query.
  const [includeSearch, setIncludeSearch] = useState(false);
  const [filtering, setFiltering] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const inDialog = filtering || leaving;
  const filterButton = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const { versions, settings } = data;
  const rows = ordered(data.rows, filters.sort);
  const personas = personasOf(data.personas);
  const addressOf = addressesOf(rows);
  const versionItems = [
    { value: anyValue, label: "All versions" },
    ...[...new Set([...versions, ...rows.map((row) => row.version)])].map(
      (version) => ({ value: version, label: version })
    ),
  ];
  const personaItems = [
    // Every interview: with a persona, of the participant's own work, or
    // with the role still to choose, as the Persona column lists them.
    { value: anyValue, label: "All personas" },
    { value: ownWork, label: "Own work" },
    ...personas.map(({ current }) => ({
      value: current.id,
      label: current.name,
    })),
  ];
  const others = rows.filter((row) => matchesOthers(row, filters));
  const shown = others.filter((row) => inStage(row, filters.stage));
  // The filters of the menus that narrow the list, by name: narrow, they
  // stay in sight under the Filters button.
  const narrowing = [
    ...(filters.stage === anyValue ? [] : [stageWords(filters.stage)]),
    ...(filters.persona === anyValue
      ? []
      : [
          personaItems.find(({ value }) => value === filters.persona)?.label ??
            "Persona no longer listed",
        ]),
    ...(filters.version === anyValue ? [] : [filters.version]),
  ];
  // The order counts as no filter: it hides none.
  const narrowed = narrowing.length;
  const failed = rows.filter(failedEmail).length;
  const setup = {
    versions,
    personas: personas
      .filter(({ current }) => !current.archived)
      .map(({ current }) => current),
    retentionDays: settings.retentionDays,
  };
  const change = (next: Partial<Filters>) => {
    setFilters((current) => ({ ...current, ...next }));
  };
  // Clearing the filters keeps the order; a new invitation shows the
  // whole list newest first, where it is.
  const clear = () => {
    setFilters({ ...all, sort: filters.sort });
  };
  const choosing: Choosing = {
    others,
    filters,
    change,
    personaItems,
    versionItems,
    personas: personas.length > 0,
  };
  // Back to the Filters button; widened while open (a phone turned), the
  // list shows its menus instead of the button: back to the search.
  const backToList = () => {
    const trigger = filterButton.current;
    return trigger !== null && getComputedStyle(trigger).display !== "none"
      ? trigger
      : search.current;
  };
  const done = () => {
    setFilters(all);
    refresh();
  };
  const closed = (open: boolean) => {
    if (!open) {
      setInviting(null);
    }
  };
  const availability = availabilityOf(data);
  const { canLink, canEmail } = availability;
  // The way to invite that works is the main one; one that can't be used
  // stays in place, disabled, never the main one.
  const linkButton = (
    <Button
      variant={canLink && !canEmail ? "default" : "outline"}
      disabled={!canLink}
      onClick={() => {
        setInviting("link");
      }}
    >
      <span {...stylex.props(styles.inviteIcon)}>
        <Icon icon={LinkIcon} />
      </span>
      Personal link
    </Button>
  );
  const emailButton = (
    <Button
      variant={canEmail ? "default" : "outline"}
      disabled={!canEmail}
      onClick={() => {
        setInviting("email");
      }}
    >
      <span {...stylex.props(styles.inviteIcon)}>
        <Icon icon={MailIcon} />
      </span>
      Invite by email
    </Button>
  );
  return (
    <>
      <ResearchPage
        title="Interviews"
        paused={settings.paused}
        // Inviting is what this page is for: both ways stay in sight on a
        // phone, under the title, rather than one folded into the header's
        // More menu, which it does only for bare Buttons.
        action={
          <div {...stylex.props(styles.invite)}>
            {linkButton}
            {emailButton}
          </div>
        }
      >
        <InviteNotice availability={availability} paused={settings.paused} />
        {rows.length === 0 ? (
          <Empty>
            <EmptyHeader>
              <EmptyMedia illustration="nothing" />
              <EmptyTitle>No interviews yet</EmptyTitle>
              <EmptyDescription>{emptyWords(availability)}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div {...stylex.props(styles.part)}>
            {failed > 0 && filters.stage !== undelivered ? (
              <Alert variant="destructive">
                <AlertTitle>
                  {`${failed} ${plural(failed, "invitation", "invitations")} couldn’t be delivered`}
                </AlertTitle>
                <AlertDescription>
                  Open each interview to check the address and resend.
                </AlertDescription>
                <AlertAction>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setFilters({
                        ...all,
                        stage: undelivered,
                        sort: filters.sort,
                      });
                    }}
                  >
                    Show failed
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}
            <div {...stylex.props(styles.toolbar)}>
              <Input
                ref={search}
                type="search"
                style={styles.search}
                aria-label="Search interviews"
                // Names and addresses: never offered back by the browser.
                autoComplete="off"
                placeholder="Search name, email, or team"
                value={filters.query}
                onChange={(event) => {
                  change({ query: event.target.value });
                }}
              />
              {/* Narrow, the menus in a dialog: they change the list live,
                  behind it, and its last button returns to the list with
                  their count. */}
              <Dialog
                open={filtering}
                onOpenChange={(open) => {
                  setFiltering(open);
                  if (open) {
                    setIncludeSearch(filters.query.trim() !== "");
                  } else {
                    setLeaving(true);
                  }
                }}
                onOpenChangeComplete={(open) => {
                  if (!open) {
                    setLeaving(false);
                  }
                }}
              >
                <DialogTrigger asChild>
                  <Button
                    ref={filterButton}
                    variant="outline"
                    style={styles.filtersButton}
                  >
                    <Icon icon={SlidersHorizontalIcon} />
                    Filters
                    {narrowed === 0 ? null : (
                      <Badge variant="secondary" size="sm">
                        {narrowed}
                      </Badge>
                    )}
                  </Button>
                </DialogTrigger>
                <DialogContent finalFocus={backToList}>
                  <FilterPanel
                    includeSearch={includeSearch}
                    choosing={choosing}
                    count={shown.length}
                    clear={clear}
                  />
                </DialogContent>
              </Dialog>
              {inDialog ? null : (
                <div {...stylex.props(styles.filters)}>
                  <FilterMenus {...choosing} labelled={false} />
                </div>
              )}
              <Folded narrowing={narrowing} sort={filters.sort} />
              <FilterSummary
                count={shown.length}
                total={rows.length}
                // One Clear all at a time: the dialog's, while it is open.
                clear={filtered(filters) && !inDialog ? clear : undefined}
                refresh={refresh}
              />
            </div>
            {shown.length === 0 ? (
              <EmptyPart>No interviews match these filters.</EmptyPart>
            ) : (
              <DataRows
                label="Interviews"
                cardSize="xs"
                rows={shown}
                columns={columns}
                nameHead="Participant"
                rowKey={(row) => row.id}
                name={(row) => row.name}
                lead={(row) => cardSummary(row, addressOf(row))}
                link={(row, look) => interviewLink(row, look, addressOf(row))}
              />
            )}
          </div>
        )}
      </ResearchPage>
      {/* Opened by the header's Buttons: in the top layer, wherever they stand. */}
      <Invite
        setup={setup}
        email={false}
        open={inviting === "link"}
        onOpenChange={closed}
        refresh={done}
      />
      <Invite
        setup={setup}
        email
        open={inviting === "email"}
        onOpenChange={closed}
        refresh={done}
        showFailed={() => {
          setFilters({ ...all, stage: undelivered });
          refresh();
        }}
        showUnconfirmed={() => {
          setFilters({ ...all, stage: unconfirmed });
          refresh();
        }}
      />
    </>
  );
};

/**
 * What the Interviews page reads: every interview, or one by its id with
 * what sending its invitation again needs (null when that couldn't be read).
 */
export type InterviewsLoaded =
  | { type: "list"; loaded: Loaded }
  | { type: "one"; result: LabResult; sending: Sending | null }
  | { type: "preload" };

const sendingOf = (setup: Loaded<ResearchSetup>): Sending | null =>
  setup.type === "ready"
    ? {
        invitationSetup: setup.data.invitationSetup,
        paused: setup.data.settings.paused,
        versions: setup.data.versions,
        personas: setup.data.personas,
      }
    : null;

// Every read of an interview is recorded as staff access, so a link
// pointed at reads nothing: opening it reads the interview then.
export const loadInterviews = async ({
  interview,
  preload,
}: {
  interview: string | undefined;
  preload: boolean;
}): Promise<InterviewsLoaded> => {
  if (interview === undefined) {
    return { type: "list", loaded: await loadResearch() };
  }
  if (preload) {
    return { type: "preload" };
  }
  const [result, setup] = await Promise.all([
    requestLab({ action: "read", id: interview }),
    loadSetup(),
  ]);
  return { type: "one", result, sending: sendingOf(setup) };
};

const InterviewFailed = ({ result }: { result: LabResult }) => {
  const refresh = useRefresh();
  return (
    <AdminPage
      title="Interview"
      parents={[researchCrumb]}
      action={
        <Button asChild variant="outline">
          <Link to="/research/interviews">All interviews</Link>
        </Button>
      }
    >
      <Alert variant="destructive">
        <AlertTitle>
          {result.type === "error"
            ? result.message
            : "Couldn’t load this interview."}
        </AlertTitle>
      </Alert>
      <Button variant="outline" onClick={refresh}>
        Try again
      </Button>
    </AdminPage>
  );
};

const InterviewRead = ({
  result,
  sending,
}: {
  result: LabResult;
  sending: Sending | null;
}) => {
  const refresh = useRefresh();
  // Keyed by id: opening another interview drops this one's unsaved note.
  return result.type === "detail" ? (
    <InterviewDetail
      key={result.interview.id}
      interview={result.interview}
      sending={sending}
      refresh={refresh}
    />
  ) : (
    <InterviewFailed result={result} />
  );
};

// The route's component stays mounted while one interview opens in it and
// closes again (the router keeps its state through a load), so the
// filters live here, above the list and the interview both. A stage the
// address names (`stage`, from a link on the results) sets them to just
// that stage; any change to them clears it from the address (`clearStage`),
// so Back, a reload or a crumb never shows a stage the list no longer has.
export const Interviews = ({
  loaded,
  stage,
  clearStage,
}: {
  loaded: InterviewsLoaded;
  stage?: LinkedStage;
  clearStage?: () => void;
}) => {
  const [filters, setFilters] = useState<Filters>(
    stage === undefined ? all : { ...all, stage }
  );
  const [named, setNamed] = useState(stage);
  if (named !== stage) {
    setNamed(stage);
    if (stage !== undefined) {
      setFilters({ ...all, stage });
    }
  }
  const changeFilters: Dispatch<SetStateAction<Filters>> = (next) => {
    setFilters(next);
    if (stage !== undefined) {
      clearStage?.();
    }
  };
  if (loaded.type === "preload") {
    return <PageLoading />;
  }
  return loaded.type === "list" ? (
    <ResearchLoad loaded={loaded.loaded} title="Interviews">
      {(data, refresh) => (
        <Directory
          data={data}
          refresh={refresh}
          filters={filters}
          setFilters={changeFilters}
        />
      )}
    </ResearchLoad>
  ) : (
    <InterviewRead result={loaded.result} sending={loaded.sending} />
  );
};
