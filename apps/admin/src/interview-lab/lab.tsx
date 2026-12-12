import type { LabResult, LabRow } from "@grasp-os/shared/interview-lab";
import { wentWell } from "@grasp-os/shared/interview-review";
import { Alert, AlertTitle } from "@grasp-os/ui/components/alert";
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
import { useEffect, useState } from "react";

import { DataRows } from "../admin/data-rows.tsx";
import type { DataColumn, RowLook } from "../admin/data-rows.tsx";
import { LoadingLines } from "../admin/failure.tsx";
import { PagePart, PartNote } from "../admin/page-part.tsx";
import { AdminPage } from "../admin/page.tsx";
import { formatDate } from "../admin/words.ts";
import { InterviewDetail } from "./detail.tsx";
import { NewInvite } from "./invite.tsx";
import { requestLab } from "./manage.ts";
import { Overview } from "./overview.tsx";
import { Status } from "./status.tsx";

const styles = stylex.create({
  filters: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(10rem, 16rem)",
      "@media (width < 44rem)": "minmax(0, 1fr)",
    },
    gap: space["2"],
  },
});
const columns: DataColumn<LabRow>[] = [
  {
    id: "company",
    head: "Company",
    cell: (row) => row.company || "Not given",
    wrap: true,
  },
  { id: "version", head: "Version", cell: (row) => row.version, wrap: true },
  {
    id: "status",
    head: "Status",
    cell: (row) => <Status status={row.status} />,
  },
  {
    id: "invited",
    head: "Invited",
    cell: (row) => formatDate(new Date(row.createdAt).toISOString()),
  },
  {
    id: "rating",
    head: "Rating",
    cell: (row) => (row.rating === null ? "Unrated" : `${row.rating} / 5`),
  },
  {
    id: "review",
    head: "Review",
    cell: (row) => {
      if (row.review === null) {
        return "No review";
      }
      return wentWell(row.review) ? "Went well" : "Needs a look";
    },
  },
];

type List = Extract<LabResult, { type: "list" }>;

// Read every page before comparing versions so rates include older invites.
const readList = async (signal: AbortSignal): Promise<LabResult> => {
  const first = await requestLab({ action: "list" });
  if (first.type !== "list") {
    return first;
  }
  const rows = [...first.rows];
  const append = async (before: number | null): Promise<LabResult> => {
    if (before === null || signal.aborted) {
      return { ...first, rows, before };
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

const interviewLink = (row: LabRow, look: RowLook) => (
  <Link
    {...look}
    aria-label={`Open ${row.name}`}
    to="/interview-lab"
    search={{ interview: row.id }}
  />
);

interface Filters {
  query: string;
  version: string;
}
const all: Filters = { query: "", version: "" };
const Directory = ({
  list,
  filters,
  change,
  refresh,
}: {
  list: List;
  filters: Filters;
  change: (filters: Filters) => void;
  refresh: () => void;
}) => {
  const { rows, versions } = list;
  const options = [
    ...new Set([...versions, ...rows.map((row) => row.version)]),
  ];
  const query = filters.query.trim().toLowerCase();
  const matches = rows.filter(
    (row) =>
      (!filters.version || row.version === filters.version) &&
      [
        row.name,
        row.company,
        row.title,
        row.team,
        row.status,
        row.version,
      ].some((value) => value.toLowerCase().includes(query))
  );
  return (
    <AdminPage
      title="Interview Lab"
      description="Test Stephen with invited participants and compare how each version performs."
      action={
        <NewInvite
          versions={versions}
          refresh={() => {
            change(all);
            refresh();
          }}
        />
      }
    >
      {versions.length === 0 ? (
        <Alert variant="warning">
          <AlertTitle>
            Configure an interview version before inviting anyone.
          </AlertTitle>
        </Alert>
      ) : null}
      {rows.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia illustration="nothing" />
            <EmptyTitle>No interviews yet</EmptyTitle>
            <EmptyDescription>
              Create a personal link to invite your first participant. Their
              interview and feedback will appear here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <Overview rows={rows} />
          <PagePart
            title="Interviews"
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
                placeholder="Search by name, company or team"
                value={filters.query}
                onChange={(event) => {
                  change({ ...filters, query: event.target.value });
                }}
              />
              <NativeSelect
                aria-label="Filter by version"
                value={filters.version}
                onChange={(event) => {
                  change({ ...filters, version: event.target.value });
                }}
              >
                <NativeSelectOption value="">All versions</NativeSelectOption>
                {options.map((version) => (
                  <NativeSelectOption key={version} value={version}>
                    {version}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
            {matches.length === 0 ? (
              <PartNote>
                No matching interviews.{" "}
                <Button
                  variant="link"
                  size="sm"
                  onClick={() => {
                    change(all);
                  }}
                >
                  Clear filters
                </Button>
              </PartNote>
            ) : (
              <DataRows
                label="Interviews"
                rows={matches}
                columns={columns}
                nameHead="Participant"
                rowKey={(row) => row.id}
                name={(row) => row.name}
                link={interviewLink}
              />
            )}
          </PagePart>
        </>
      )}
    </AdminPage>
  );
};

const LabRead = ({
  id,
  filters,
  change,
}: {
  id: string | undefined;
  filters: Filters;
  change: (filters: Filters) => void;
}) => {
  const [result, setResult] = useState<LabResult | null>(null);
  const [request, setRequest] = useState({ id });
  const refresh = () => {
    setRequest({ id });
  };
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const answer =
        request.id === undefined
          ? await readList(controller.signal)
          : await requestLab({ action: "read", id: request.id });
      if (!controller.signal.aborted) {
        setResult(answer);
      }
    };
    void load();
    return () => {
      controller.abort();
    };
  }, [request]);
  if (result?.type === "detail") {
    return <InterviewDetail interview={result.interview} refresh={refresh} />;
  }
  if (result?.type === "list") {
    return (
      <Directory
        list={result}
        filters={filters}
        change={change}
        refresh={refresh}
      />
    );
  }
  return (
    <AdminPage
      title="Interview Lab"
      action={
        request.id === undefined ? null : (
          <Button asChild variant="outline">
            <Link to="/interview-lab">All interviews</Link>
          </Button>
        )
      }
    >
      {result === null ? (
        <LoadingLines />
      ) : (
        <>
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
        </>
      )}
    </AdminPage>
  );
};

// Keep filters while reading one interview. A change of id drops the
// previous private detail immediately, including any unsaved note.
export const InterviewLab = ({
  interview,
}: {
  interview: string | undefined;
}) => {
  const [filters, setFilters] = useState(all);
  return (
    <LabRead
      key={interview ?? "list"}
      id={interview}
      filters={filters}
      change={setFilters}
    />
  );
};
