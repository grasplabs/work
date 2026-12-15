/**
 * Every interview, newest first: where each one stands at a glance, then
 * searchable and filtered by stage, persona and version, with the two
 * ways to invite: by email, or by a personal link staff share themselves.
 * One interview opens in place, by its id in the address. The filters
 * live in the route's own React state, never storage or history (a search
 * holds names and addresses), so opening an interview and coming back by
 * its crumb or Back finds the list as it was left. The address names at
 * most a stage, one of a fixed few, for a link from the results: the list
 * opens on it, and once the list is changed the address drops it.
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
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  Icon,
  LinkIcon,
  MailIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import type { Dispatch, ReactNode, SetStateAction } from "react";

import { DataRows } from "../admin/data-rows.tsx";
import type { DataColumn, RowLook } from "../admin/data-rows.tsx";
import { PageLoading } from "../admin/failure.tsx";
import { EmptyPart, PagePart } from "../admin/page-part.tsx";
import { AdminPage } from "../admin/page.tsx";
import { formatDate, plural } from "../admin/words.ts";
import { Choice } from "./choice.tsx";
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

// Where the stages, as one row of toggles, would wrap, the list is
// narrow: the search has a line of its own, and the other filters, the
// stages then a menu among them, fold under one Filters button.
const NARROW = "@container (width < 40rem)";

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
  // Wide, the search and its filters on one line, the stages and how many
  // are shown under them; narrow, the search across the whole line, the
  // Filters button and how many are shown under it, then the filters it
  // opens.
  toolbar: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 2fr) repeat(2, minmax(0, 1fr))",
      [NARROW]: "auto minmax(0, 1fr)",
    },
    columnGap: space["2"],
    rowGap: { default: space["4"], [NARROW]: space["2"] },
  },
  // With no persona to filter by, the version filter alone beside it.
  toolbarOne: {
    gridTemplateColumns: {
      default: "minmax(0, 2fr) minmax(0, 1fr)",
      [NARROW]: "auto minmax(0, 1fr)",
    },
  },
  search: { gridColumn: { default: null, [NARROW]: "1 / -1" } },
  filtersButton: {
    display: { default: "none", [NARROW]: "inline-flex" },
    gridRow: { default: null, [NARROW]: 2 },
    gridColumn: { default: null, [NARROW]: 1 },
    justifySelf: "start",
    alignSelf: "start",
  },
  // Wide, the filters stand in the toolbar's row as if loose; narrow,
  // across it under the search while open, side by side where two fit
  // with their words whole, else one under another.
  filters: {
    display: { default: "contents", [NARROW]: "none" },
    gridColumn: "1 / -1",
    gridRow: { default: null, [NARROW]: 3 },
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 12rem), 1fr))",
    gap: space["2"],
  },
  filtersOpen: { display: { default: "contents", [NARROW]: "grid" } },
  // Narrow, its toggles give way to the menu and how many are shown moves
  // up beside the Filters button.
  stages: {
    display: { default: "flex", [NARROW]: "contents" },
    gridColumn: "1 / -1",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  // Wide, every stage in sight with its count, one press each; narrow,
  // one menu among the filters that holds them, counts included.
  stageToggles: { display: { default: null, [NARROW]: "none" } },
  stageMenu: {
    display: { default: "none", [NARROW]: "block" },
    gridColumn: "1 / -1",
  },
  // Narrow and folded, the filters that are on, by name, under the
  // Filters button; wide, the toggles and menus show them.
  narrowing: {
    display: { default: "none", [NARROW]: "flex" },
    gridColumn: "1 / -1",
    gridRow: { default: null, [NARROW]: 3 },
    flexWrap: "wrap",
    gap: space["1"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  count: {
    marginInlineStart: space["1"],
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  // Reserve a full line for the count and Clear filters on small phones.
  compactCount: {
    gridColumn: { default: null, [NARROW]: "1 / -1" },
    gridRow: { default: null, [NARROW]: "auto" },
    justifySelf: { default: null, [NARROW]: "stretch" },
    justifyContent: "space-between",
  },
  shown: {
    display: "flex",
    whiteSpace: "nowrap",
    alignItems: "center",
    justifySelf: "end",
    gap: space["2"],
    gridRow: { default: null, [NARROW]: 2 },
    gridColumn: { default: null, [NARROW]: 2 },
    fontVariantNumeric: "tabular-nums",
  },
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
  // An interview on a card, below 84rem where the table stacks, in as few
  // lines as its words allow: its stage and persona, then the facts it
  // has, each its quiet label before its value.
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

// A card draws its facts itself (Summary), as a grid: none of DataRows'.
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
 * An interview on a phone or a narrow window, under its name: its stage
 * and persona on one line, then the facts it has on the next, each with
 * its label, so a phone shows a few interviews at once.
 */
const Summary = ({ row }: { row: LabRow }) => (
  <span {...stylex.props(styles.summary)}>
    <span {...stylex.props(styles.line)}>
      {standing(row)}
      {offScript(row)}
      {row.persona === undefined && row.awaitingChoice !== true ? (
        <span {...stylex.props(styles.value)}>{personaOf(row)}</span>
      ) : (
        <CardFact label="Persona">{personaOf(row)}</CardFact>
      )}
    </span>
    <span {...stylex.props(styles.facts)}>
      {cardScore(row)}
      {row.rating === null ? null : (
        <CardFact label="Participant rating">{`${row.rating} / 5`}</CardFact>
      )}
      {cardAudio(row)}
      <CardFact label="Version">{row.version}</CardFact>
      <CardFact label="Invited">
        {formatDate(new Date(row.createdAt).toISOString())}
      </CardFact>
    </span>
  </span>
);

const summaryOf = (row: LabRow) => <Summary row={row} />;

/**
 * Each row's name: with its address after it where another interview has
 * the same name, as every interview of one persona has the persona's.
 */
const namesOf = (rows: readonly LabRow[]) => {
  const counts = Map.groupBy(rows, (row) => row.name);
  return (row: LabRow) =>
    row.email !== undefined && (counts.get(row.name)?.length ?? 0) > 1
      ? `${row.name} (${row.email})`
      : row.name;
};

const interviewLink = (row: LabRow, look: RowLook, name: string) => (
  <Link
    {...look}
    aria-label={`Open ${name}`}
    to="/research/interviews"
    search={{ interview: row.id }}
  />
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

interface Filters {
  query: string;
  version: string;
  persona: string;
  /** Stage, email outcome, off-script role play, or all interviews. */
  stage: string;
}
const all: Filters = {
  query: "",
  version: anyValue,
  persona: anyValue,
  stage: anyValue,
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
  return status === undefined ? "All" : statusWords(status);
};

const filtered = (filters: Filters) =>
  filters.query.trim() !== "" ||
  filters.version !== anyValue ||
  filters.persona !== anyValue ||
  filters.stage !== anyValue;

/**
 * The stages, each with how many interviews it holds: one row of toggles,
 * or, where that row would wrap, one menu. After them, the two that ask
 * staff to look: emails that failed and role plays that went off script,
 * each only while it holds one or is chosen.
 */
const Stages = ({
  rows,
  stage,
  onChange,
  menu = false,
}: {
  rows: readonly LabRow[];
  stage: string;
  onChange: (stage: string) => void;
  /** The menu, among the filters where the list is narrow; else the toggles. */
  menu?: boolean;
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
  return menu ? (
    <span {...stylex.props(styles.stageMenu)}>
      <Choice
        label="Filter by stage"
        items={options.map(({ value, label, count }) => ({
          value,
          label: `${label} · ${count}`,
        }))}
        value={stage}
        onValueChange={onChange}
      />
    </span>
  ) : (
    <ToggleGroup
      aria-label="Filter by stage"
      size="sm"
      value={[stage]}
      style={styles.stageToggles}
      onValueChange={(next) => {
        // A press on the pressed one keeps it: one is always chosen.
        const [picked] = next;
        if (picked !== undefined) {
          onChange(picked);
        }
      }}
    >
      {options.map(({ value, label, count }) => (
        <ToggleGroupItem key={value} value={value}>
          {label}
          <span {...stylex.props(styles.count)}>{count}</span>
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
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
}: {
  count: number;
  total: number;
  clear?: () => void;
}) => (
  <span {...stylex.props(styles.shown, clear && styles.compactCount)}>
    <Text size="sm" color="muted" as="span" aria-live="polite">
      {`${count} of ${total} shown`}
    </Text>
    {clear && (
      <Button variant="ghost" size="sm" onClick={clear}>
        Clear filters
      </Button>
    )}
  </span>
);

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
  // Narrow, whether the filters under the Filters button are open.
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filtersId = useId();
  const { versions, settings } = data;
  const rows = data.rows.toSorted((a, b) => b.createdAt - a.createdAt);
  const personas = personasOf(data.personas);
  const nameOf = namesOf(rows);
  const versionItems = [
    { value: anyValue, label: "All versions" },
    ...[...new Set([...versions, ...rows.map((row) => row.version)])].map(
      (version) => ({ value: version, label: version })
    ),
  ];
  const personaItems = [
    { value: anyValue, label: "All personas" },
    { value: ownWork, label: "Own work" },
    ...personas.map(({ current }) => ({
      value: current.id,
      label: current.name,
    })),
  ];
  const others = rows.filter((row) => matchesOthers(row, filters));
  const shown = others.filter((row) => inStage(row, filters.stage));
  // The filters under the Filters button that narrow the list, by name:
  // narrow and folded, they stay in sight under it.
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
  const clear = () => {
    setFilters(all);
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
        description="Invite participants, track progress, and review transcripts, audio, and scores."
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
          <PagePart
            title="All interviews"
            description="Newest first."
            action={
              <Button
                aria-label="Refresh interviews"
                size="icon-sm"
                variant="ghost"
                onClick={refresh}
              >
                <Icon icon={RefreshCwIcon} />
              </Button>
            }
          >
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
                        setFilters({ ...all, stage: undelivered });
                      }}
                    >
                      Show failed
                    </Button>
                  </AlertAction>
                </Alert>
              ) : null}
              <div
                {...stylex.props(
                  styles.toolbar,
                  personas.length === 0 && styles.toolbarOne
                )}
              >
                <Input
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
                <Button
                  variant="outline"
                  aria-expanded={filtersOpen}
                  aria-controls={filtersId}
                  style={styles.filtersButton}
                  onClick={() => {
                    setFiltersOpen((open) => !open);
                  }}
                >
                  <Icon icon={SlidersHorizontalIcon} />
                  Filters
                  {narrowed === 0 ? null : (
                    <Badge variant="secondary" size="sm">
                      {narrowed}
                    </Badge>
                  )}
                </Button>
                <div
                  id={filtersId}
                  {...stylex.props(
                    styles.filters,
                    filtersOpen && styles.filtersOpen
                  )}
                >
                  {/* Emptied text chooses every one again: a filter is never blank. */}
                  {personas.length === 0 ? null : (
                    <Combobox
                      aria-label="Filter by persona"
                      triggerLabel="Show the personas"
                      placeholder="Search personas"
                      items={personaItems}
                      value={filters.persona}
                      onValueChange={(persona) => {
                        change({ persona: persona ?? anyValue });
                      }}
                    />
                  )}
                  <Combobox
                    aria-label="Filter by version"
                    triggerLabel="Show the versions"
                    placeholder="Search versions"
                    items={versionItems}
                    value={filters.version}
                    onValueChange={(version) => {
                      change({ version: version ?? anyValue });
                    }}
                  />
                  <Stages
                    menu
                    rows={others}
                    stage={filters.stage}
                    onChange={(stage) => {
                      change({ stage });
                    }}
                  />
                </div>
                <div {...stylex.props(styles.stages)}>
                  <Stages
                    rows={others}
                    stage={filters.stage}
                    onChange={(stage) => {
                      change({ stage });
                    }}
                  />
                  {filtersOpen || narrowed === 0 ? null : (
                    <ul
                      aria-label="Filters on"
                      {...stylex.props(styles.narrowing)}
                    >
                      {narrowing.map((words) => (
                        <li key={words}>
                          <Badge variant="secondary" size="sm">
                            {words}
                          </Badge>
                        </li>
                      ))}
                    </ul>
                  )}
                  <FilterSummary
                    count={shown.length}
                    total={rows.length}
                    clear={filtered(filters) ? clear : undefined}
                  />
                </div>
              </div>
              {shown.length === 0 ? (
                <EmptyPart>No interviews match these filters.</EmptyPart>
              ) : (
                <DataRows
                  label="Interviews"
                  rows={shown}
                  columns={columns}
                  nameHead="Participant"
                  rowKey={(row) => row.id}
                  name={nameOf}
                  lead={summaryOf}
                  link={(row, look) => interviewLink(row, look, nameOf(row))}
                />
              )}
            </div>
          </PagePart>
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
