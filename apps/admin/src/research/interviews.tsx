/**
 * Every interview, searchable and filtered by version, persona and status,
 * with the two ways to invite: by email, or by a personal link staff share
 * themselves. One interview opens in place, by its id in the address.
 */
import type { LabResult, LabRow } from "@grasp-os/shared/interview-lab";
import {
  Alert,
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
import { Icon, RefreshCwIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { DataRows } from "../admin/data-rows.tsx";
import type { DataColumn, RowLook } from "../admin/data-rows.tsx";
import { PageLoading } from "../admin/failure.tsx";
import { PagePart, PartNote } from "../admin/page-part.tsx";
import { AdminPage } from "../admin/page.tsx";
import { duration, formatDate } from "../admin/words.ts";
import { InterviewDetail } from "./detail.tsx";
import { Invite } from "./invite.tsx";
import { loadResearch, useRefresh } from "./load.ts";
import type { Loaded, ResearchData } from "./load.ts";
import { requestLab } from "./manage.ts";
import { ResearchLoad, ResearchPage, researchCrumb } from "./page.tsx";
import { Delivery, Status, statusWords } from "./status.tsx";
import {
  anyValue,
  ownWork,
  personasOf,
  rolePlayOf,
  variantWords,
} from "./words.ts";

const styles = stylex.create({
  filters: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 2fr) repeat(3, minmax(0, 1fr))",
      "@media (width < 56rem)": "minmax(0, 1fr)",
    },
    gap: space["2"],
  },
  delivery: { display: "flex", flexWrap: "wrap", gap: space["1"] },
  actions: { display: "flex", flexWrap: "wrap", gap: space["2"] },
});

const personaOf = (row: LabRow) =>
  row.persona === undefined
    ? "Own work"
    : `${row.personaName ?? "Persona"} · ${variantWords[row.persona.variant].label}`;

// Whether recording is required or was opted in to, and how much audio is
// kept: a length, never a promise that it holds the whole conversation.
const recordingOf = (row: LabRow): string => {
  // Not yet agreed to, an interview is offered on the recorded terms.
  const terms =
    (row.recordingRequired ??
    (row.status === "invited" || row.status === "opened"))
      ? "Required"
      : "Optional";
  if (row.status === "invited" || row.status === "opened") {
    return terms;
  }
  if (row.recordedMs === undefined) {
    return `${terms} · no audio kept`;
  }
  if (row.recordedMs > 0) {
    return `${terms} · ${duration(row.recordedMs)} of audio`;
  }
  return row.status === "started"
    ? `${terms} · no audio yet`
    : `${terms} · no audio`;
};

// Off-script interviews stay in every figure; the flag says which they are.
const columns: DataColumn<LabRow>[] = [
  {
    id: "persona",
    head: "Persona",
    cell: (row) =>
      rolePlayOf(row) === "off" ? (
        <span {...stylex.props(styles.delivery)}>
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
  { id: "version", head: "Version", cell: (row) => row.version, wrap: true },
  {
    id: "status",
    head: "Status",
    cell: (row) => (
      <span {...stylex.props(styles.delivery)}>
        <Status status={row.status} />
        <Delivery row={row} />
      </span>
    ),
  },
  {
    id: "recording",
    head: "Recording",
    cell: recordingOf,
    wrap: true,
  },
  {
    id: "invited",
    head: "Invited",
    cell: (row) => formatDate(new Date(row.createdAt).toISOString()),
  },
  {
    id: "score",
    head: "Score",
    cell: (row) => {
      if (row.score === undefined) {
        return "No score";
      }
      return row.weightedScore === undefined
        ? `${row.score} / 100`
        : `${row.score} / 100 · ${row.weightedScore} weighted`;
    },
  },
  {
    id: "rating",
    head: "Rating",
    cell: (row) => (row.rating === null ? "Unrated" : `${row.rating} / 5`),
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

interface Filters {
  query: string;
  version: string;
  persona: string;
  status: string;
}
const all: Filters = {
  query: "",
  version: anyValue,
  persona: anyValue,
  status: anyValue,
};

const matches = (row: LabRow, filters: Filters) => {
  const query = filters.query.trim().toLowerCase();
  const persona =
    filters.persona === anyValue ||
    (filters.persona === ownWork
      ? row.persona === undefined
      : row.persona?.id === filters.persona);
  return (
    persona &&
    (filters.version === anyValue || row.version === filters.version) &&
    (filters.status === anyValue || row.status === filters.status) &&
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

const statuses: LabRow["status"][] = [
  "invited",
  "opened",
  "started",
  "completed",
  "revoked",
];

const Directory = ({
  data,
  refresh,
}: {
  data: ResearchData;
  refresh: () => void;
}) => {
  const [filters, setFilters] = useState(all);
  const { rows, versions, settings } = data;
  const personas = personasOf(data.personas);
  const options = [
    ...new Set([...versions, ...rows.map((row) => row.version)]),
  ];
  const shown = rows.filter((row) => matches(row, filters));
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
  const done = () => {
    setFilters(all);
    refresh();
  };
  return (
    <ResearchPage
      title="Interviews"
      description="Invite participants, follow each interview and review what it found."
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
              Invite someone by email or create a personal link. Their
              interview, feedback and results will appear here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <PagePart
          title="All interviews"
          description={`${shown.length} of ${rows.length} shown`}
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
          <div {...stylex.props(styles.filters)}>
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
              <NativeSelectOption value={ownWork}>Own work</NativeSelectOption>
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
            <NativeSelect
              aria-label="Filter by status"
              value={filters.status}
              onChange={(event) => {
                change({ status: event.target.value });
              }}
            >
              <NativeSelectOption value={anyValue}>
                All statuses
              </NativeSelectOption>
              {statuses.map((status) => (
                <NativeSelectOption key={status} value={status}>
                  {statusWords(status)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {shown.length === 0 ? (
            <PartNote>
              No matching interviews.{" "}
              <Button
                variant="link"
                size="sm"
                onClick={() => {
                  setFilters(all);
                }}
              >
                Clear filters
              </Button>
            </PartNote>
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
