import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import { Input } from "@grasp-os/ui/components/input";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useRef } from "react";

import type { ClientSummary } from "../clients/summary.ts";
import { Choice } from "./choice.tsx";
import { DataRows } from "./data-rows.tsx";
import type { DataColumn, RowLook } from "./data-rows.tsx";
import { useListFilters } from "./list-filters.tsx";
import {
  billingUnread,
  billingUnreadLine,
  needCount,
  summaryNeedsOf,
} from "./needs.ts";
import type { OrgNeed } from "./needs.ts";
import { EmptyPart } from "./page-part.tsx";
import { orgSections, sectionTo, sectionWords } from "./sections.ts";
import { plural } from "./words.ts";

const styles = stylex.create({
  stack: { display: "grid", gap: space["4"], minWidth: 0 },
  controls: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [media.md]: "minmax(0, 1fr) repeat(2, minmax(0, 13rem))",
    },
    gap: space["2"],
  },
  result: {
    display: "flex",
    gap: space["2"],
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
  },
});

interface InboxItem extends OrgNeed {
  key: string;
  id: string;
  organization: string;
}

const issueLink = (row: InboxItem, look: RowLook) => (
  <Link
    {...look}
    aria-label={`${row.text} · ${row.organization} · ${row.count} · ${sectionWords[row.section].title}`}
    to={sectionTo[row.section]}
    params={{ clientId: row.id }}
    search={row.search}
  />
);

const columns: DataColumn<InboxItem>[] = [
  {
    id: "organization",
    head: "Organization",
    cell: (row) => row.organization,
    wrap: true,
  },
  {
    id: "section",
    head: "Open in",
    cell: (row) => sectionWords[row.section].title,
  },
  { id: "count", head: "Items", cell: (row) => row.count },
];

const orders = [
  { value: "number", label: "Most items first" },
  { value: "name", label: "Organization A to Z" },
];

export const Inbox = ({
  summaries,
}: {
  summaries: readonly ClientSummary[];
}) => {
  const search = useRef<HTMLInputElement>(null);
  const {
    filters: { query, area, order },
    change,
  } = useListFilters("inbox");
  const all = summaries.flatMap((entry) =>
    summaryNeedsOf(entry).map((need, index) => ({
      ...need,
      key: `${entry.client.id}-${index}`,
      id: entry.client.id,
      organization: entry.client.name,
    }))
  );
  const incomplete = summaries.filter(
    ({ state }) => state === "unreachable"
  ).length;
  const billingMissing = summaries.some(billingUnread);
  const partial = incomplete > 0 || billingMissing;
  const areas = orgSections.filter(
    (section) => section === area || all.some((row) => row.section === section)
  );
  const term = query.trim().toLowerCase();
  const matches = all
    .filter(
      (row) =>
        (area === "all" || row.section === area) &&
        [row.organization, row.text, sectionWords[row.section].title].some(
          (text) => text.toLowerCase().includes(term)
        )
    )
    .toSorted(
      (a, b) =>
        (order === "number" ? b.count - a.count : 0) ||
        a.organization.localeCompare(b.organization)
    );
  const affected = new Set(all.map((row) => row.id)).size;
  const selected = needCount(matches);
  const total = needCount(all);
  const filtered = area !== "all" || term !== "";
  return (
    <>
      {partial ? (
        <Alert variant="warning">
          <AlertTitle>Some items may be missing</AlertTitle>
          <AlertDescription>
            {incomplete > 0
              ? `${incomplete} ${plural(incomplete, "organization", "organizations")} couldn’t be reached. `
              : null}
            {billingMissing ? billingUnreadLine : null}
          </AlertDescription>
        </Alert>
      ) : null}
      {all.length === 0 && !filtered ? (
        <EmptyPart>
          {partial
            ? "No items in the available summaries."
            : "No items need attention."}
        </EmptyPart>
      ) : (
        <>
          <StatGroup aria-label="Inbox totals" columns={3}>
            <Stat
              label="Open items"
              value={String(total)}
              change={partial ? "Partial count" : "Across all sections"}
            />
            <Stat
              label="Organizations"
              value={String(affected)}
              change={`of ${summaries.length} need attention`}
            />
            <Stat
              label="Sections"
              value={String(new Set(all.map((row) => row.section)).size)}
              change="With open items"
            />
          </StatGroup>
          <div {...stylex.props(styles.stack)}>
            <div {...stylex.props(styles.controls)}>
              <Input
                type="search"
                ref={search}
                aria-label="Search inbox"
                autoComplete="off"
                placeholder="Search organization or issue"
                value={query}
                onChange={(event) => {
                  change({ query: event.target.value });
                }}
              />
              <Choice
                label="Filter by section"
                value={area}
                onValueChange={(next) => {
                  change({ area: next });
                }}
                items={[
                  { value: "all", label: "All sections" },
                  ...areas.map((section) => ({
                    value: section,
                    label: sectionWords[section].title,
                  })),
                ]}
              />
              <Choice
                label="Sort inbox"
                value={order}
                onValueChange={(next) => {
                  change({ order: next });
                }}
                items={orders}
              />
            </div>
            <div {...stylex.props(styles.result)}>
              <Text color="secondary" size="sm">
                <output>{`${selected} of ${total} ${plural(total, "item", "items")} · Grouped by issue and organization`}</output>
              </Text>
              {filtered ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    change({ area: "all", query: "" });
                    search.current?.focus();
                  }}
                >
                  Clear filters
                </Button>
              ) : null}
            </div>
            {matches.length === 0 ? (
              <EmptyPart>
                No matching items. Try another organization or section.
              </EmptyPart>
            ) : (
              <DataRows
                label="Open items"
                rows={matches}
                rowKey={(row) => row.key}
                nameHead="Issue"
                name={(row) => row.text}
                link={issueLink}
                columns={columns}
              />
            )}
          </div>
        </>
      )}
    </>
  );
};
