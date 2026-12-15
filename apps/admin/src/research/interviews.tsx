/**
 * Every interview, newest first: where each one stands at a glance, then
 * searchable and filtered by stage, persona and version, with the two
 * ways to invite: by email, or by a personal link staff share themselves.
 * One interview opens in place, by its id in the address.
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
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Input } from "@grasp-os/ui/components/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@grasp-os/ui/components/native-select";
import { Text } from "@grasp-os/ui/components/text";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { DataRows } from "../admin/data-rows.tsx";
import type { DataColumn, RowLook } from "../admin/data-rows.tsx";
import { PageLoading } from "../admin/failure.tsx";
import { EmptyPart, PagePart } from "../admin/page-part.tsx";
import { AdminPage } from "../admin/page.tsx";
import { formatDate, plural } from "../admin/words.ts";
import { InterviewDetail } from "./detail.tsx";
import { Invite } from "./invite.tsx";
import { loadResearch, useRefresh } from "./load.ts";
import type { Loaded, ResearchData } from "./load.ts";
import { requestLab } from "./manage.ts";
import { ResearchLoad, ResearchPage, researchCrumb } from "./page.tsx";
import { clock } from "./recording.ts";
import { Delivery, Status, statusWords } from "./status.tsx";
import {
  anyValue,
  ownWork,
  personasOf,
  rolePlayOf,
  variantWords,
} from "./words.ts";

const styles = stylex.create({
  part: { display: "grid", gap: space["4"], minWidth: 0 },
  toolbar: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 2fr) repeat(2, minmax(0, 1fr))",
      "@media (width < 56rem)": "minmax(0, 1fr)",
    },
    gap: space["2"],
  },
  stages: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["2"],
  },
  count: {
    marginInlineStart: space["1"],
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
  },
  shown: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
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
  score: { display: "inline-grid", rowGap: 0 },
  weighted: {
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
    color: colors.mutedForeground,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
  },
  actions: { display: "flex", flexWrap: "wrap", gap: space["2"] },
});

const personaOf = (row: LabRow) =>
  row.persona === undefined
    ? "Own work"
    : `${row.personaName ?? "Persona"} · ${variantWords[row.persona.variant].label}`;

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

const failedEmail = (row: LabRow) =>
  row.delivery === "failed" && row.status !== "revoked";

const Quiet = ({ children }: { children: string }) => (
  <span {...stylex.props(styles.quiet)}>{children}</span>
);

// Off-script interviews stay in every figure; the flag says which they are.
const columns: DataColumn<LabRow>[] = [
  {
    id: "persona",
    head: "Persona",
    cell: (row) =>
      rolePlayOf(row) === "off" ? (
        <span {...stylex.props(styles.inline)}>
          {personaOf(row)}
          <Badge variant="warning" size="sm">
            Off script
          </Badge>
        </span>
      ) : (
        personaOf(row)
      ),
    wrap: true,
  },
  { id: "version", head: "Version", cell: (row) => row.version },
  {
    id: "status",
    head: "Status",
    cell: (row) => (
      <span {...stylex.props(styles.inline)}>
        <Status status={row.status} />
        {/* Only an email still on its way, or one that bounced, needs a word. */}
        {row.delivery === "pending" || failedEmail(row) ? (
          <Delivery row={row} />
        ) : null}
      </span>
    ),
  },
  {
    id: "recording",
    head: "Audio",
    cell: (row) => {
      const audio = audioOf(row);
      return row.recordedMs !== undefined && row.recordedMs > 0 ? (
        <span {...stylex.props(styles.figure)}>{audio}</span>
      ) : (
        <Quiet>{audio}</Quiet>
      );
    },
  },
  {
    id: "invited",
    head: "Invited",
    cell: (row) => (
      <span {...stylex.props(styles.figure)}>
        {formatDate(new Date(row.createdAt).toISOString())}
      </span>
    ),
  },
  {
    id: "score",
    head: "Score",
    cell: (row) => {
      if (row.score === undefined) {
        return <Quiet>No score</Quiet>;
      }
      // The raw score leads; the weighted one, where the revision has
      // fact depths, stands quietly under it.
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
    },
  },
  {
    id: "rating",
    head: "Rating",
    cell: (row) =>
      row.rating === null ? (
        <Quiet>Unrated</Quiet>
      ) : (
        <span {...stylex.props(styles.figure)}>{`${row.rating} / 5`}</span>
      ),
  },
];

const interviewLink = (row: LabRow, look: RowLook) => (
  <Link
    {...look}
    aria-label={`Open ${row.name}`}
    to="/research/interviews"
    search={{ interview: row.id }}
  />
);

/** The stage filter of an email that bounced: the one stage that needs staff. */
const undelivered = "undelivered";

interface Filters {
  query: string;
  version: string;
  persona: string;
  /** A status, `undelivered`, or every one. */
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
  return stage === undelivered ? failedEmail(row) : row.status === stage;
};

// Everything but the stage: the stages count what the other filters leave.
const matchesOthers = (row: LabRow, filters: Filters) => {
  const query = filters.query.trim().toLowerCase();
  const persona =
    filters.persona === anyValue ||
    (filters.persona === ownWork
      ? row.persona === undefined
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

const filtered = (filters: Filters) =>
  filters.query.trim() !== "" ||
  filters.version !== anyValue ||
  filters.persona !== anyValue ||
  filters.stage !== anyValue;

/** The stages as one row of toggles, each with how many interviews it holds. */
const Stages = ({
  rows,
  stage,
  onChange,
}: {
  rows: readonly LabRow[];
  stage: string;
  onChange: (stage: string) => void;
}) => {
  const failed = rows.filter(failedEmail).length;
  const options = [
    { value: anyValue, label: "All", count: rows.length },
    ...statuses.map((status) => ({
      value: status,
      label: statusWords(status),
      count: rows.filter((row) => row.status === status).length,
    })),
    // Shown only while there is something to fix, or while it is chosen.
    ...(failed > 0 || stage === undelivered
      ? [{ value: undelivered, label: "Email failed", count: failed }]
      : []),
  ];
  return (
    <ToggleGroup
      aria-label="Filter by stage"
      size="sm"
      value={[stage]}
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

const Directory = ({
  data,
  refresh,
}: {
  data: ResearchData;
  refresh: () => void;
}) => {
  const [filters, setFilters] = useState(all);
  const { versions, settings } = data;
  const rows = data.rows.toSorted((a, b) => b.createdAt - a.createdAt);
  const personas = personasOf(data.personas);
  const options = [
    ...new Set([...versions, ...rows.map((row) => row.version)]),
  ];
  const others = rows.filter((row) => matchesOthers(row, filters));
  const shown = others.filter((row) => inStage(row, filters.stage));
  const failed = rows.filter(failedEmail).length;
  const setup = {
    versions,
    personas: personas
      .filter(({ current }) => !current.archived)
      .map(({ current }) => current),
    retentionDays: settings.retentionDays,
    paused: settings.paused,
  };
  const change = (next: Partial<Filters>) => {
    setFilters({ ...filters, ...next });
  };
  const clear = () => {
    setFilters(all);
  };
  const done = () => {
    setFilters(all);
    refresh();
  };
  return (
    <ResearchPage
      title="Interviews"
      description="Invite people, follow each interview and review what it found."
      paused={settings.paused}
      action={
        <div {...stylex.props(styles.actions)}>
          <Invite setup={setup} email={false} refresh={done} />
          <Invite setup={setup} email refresh={done} />
        </div>
      }
    >
      {versions.length === 0 ? (
        <Alert variant="warning">
          <AlertTitle>No interviewer version to invite with</AlertTitle>
          <AlertDescription>
            Add an interviewer version in{" "}
            <Link to="/research/settings">Settings</Link> before inviting
            anyone.
          </AlertDescription>
        </Alert>
      ) : null}
      {rows.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia illustration="nothing" />
            <EmptyTitle>No interviews yet</EmptyTitle>
            <EmptyDescription>
              Invite someone by email, or create a personal link to share
              yourself. Each interview, its feedback and its results appear
              here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <PagePart
          title="All interviews"
          description="Newest first. Open one to read its transcript, hear its recording and review its results."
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
                  Open each one to check the address and send it again.
                </AlertDescription>
                <AlertAction>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => {
                      setFilters({ ...all, stage: undelivered });
                    }}
                  >
                    Show them
                  </Button>
                </AlertAction>
              </Alert>
            ) : null}
            <div {...stylex.props(styles.toolbar)}>
              <Input
                type="search"
                aria-label="Search interviews"
                placeholder="Search by name, email, company or team"
                value={filters.query}
                onChange={(event) => {
                  change({ query: event.target.value });
                }}
              />
              <NativeSelect
                aria-label="Filter by persona"
                value={filters.persona}
                onChange={(event) => {
                  change({ persona: event.target.value });
                }}
              >
                <NativeSelectOption value={anyValue}>
                  All personas
                </NativeSelectOption>
                <NativeSelectOption value={ownWork}>
                  Own work
                </NativeSelectOption>
                {personas.map(({ current }) => (
                  <NativeSelectOption key={current.id} value={current.id}>
                    {current.name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
              <NativeSelect
                aria-label="Filter by version"
                value={filters.version}
                onChange={(event) => {
                  change({ version: event.target.value });
                }}
              >
                <NativeSelectOption value={anyValue}>
                  All versions
                </NativeSelectOption>
                {options.map((version) => (
                  <NativeSelectOption key={version} value={version}>
                    {version}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            <div {...stylex.props(styles.stages)}>
              <Stages
                rows={others}
                stage={filters.stage}
                onChange={(stage) => {
                  change({ stage });
                }}
              />
              <span {...stylex.props(styles.shown)} aria-live="polite">
                <Text size="sm" color="muted" as="span">
                  {`${shown.length} of ${rows.length} shown`}
                </Text>
                {filtered(filters) ? (
                  <Button variant="ghost" size="sm" onClick={clear}>
                    Clear filters
                  </Button>
                ) : null}
              </span>
            </div>
            {shown.length === 0 ? (
              <EmptyPart>
                No interviews match these filters. Clear them to see every
                interview.
              </EmptyPart>
            ) : (
              <DataRows
                label="Interviews"
                rows={shown}
                columns={columns}
                nameHead="Participant"
                rowKey={(row) => row.id}
                name={(row) => row.name}
                link={interviewLink}
              />
            )}
          </div>
        </PagePart>
      )}
    </ResearchPage>
  );
};

/** What the Interviews page reads: every interview, or one by its id. */
export type InterviewsLoaded =
  | { type: "list"; loaded: Loaded }
  | { type: "one"; result: LabResult }
  | { type: "preload" };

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
  return preload
    ? { type: "preload" }
    : {
        type: "one",
        result: await requestLab({ action: "read", id: interview }),
      };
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
            : "Couldn’t load the interview."}
        </AlertTitle>
      </Alert>
      <Button variant="outline" onClick={refresh}>
        Try again
      </Button>
    </AdminPage>
  );
};

const InterviewRead = ({ result }: { result: LabResult }) => {
  const refresh = useRefresh();
  // Keyed by id: opening another interview drops this one's unsaved note.
  return result.type === "detail" ? (
    <InterviewDetail
      key={result.interview.id}
      interview={result.interview}
      refresh={refresh}
    />
  ) : (
    <InterviewFailed result={result} />
  );
};

export const Interviews = ({ loaded }: { loaded: InterviewsLoaded }) => {
  if (loaded.type === "preload") {
    return <PageLoading />;
  }
  return loaded.type === "list" ? (
    <ResearchLoad loaded={loaded.loaded} title="Interviews">
      {(data, refresh) => <Directory data={data} refresh={refresh} />}
    </ResearchLoad>
  ) : (
    <InterviewRead result={loaded.result} />
  );
};
