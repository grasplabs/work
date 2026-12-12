import type { LabRow } from "@grasp-os/shared/interview-lab";
import { wentWell } from "@grasp-os/shared/interview-review";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";

import { PagePart } from "../admin/page-part.tsx";
import { plural } from "../admin/words.ts";

const summary = (rows: LabRow[]) => {
  const completed = rows.filter((row) => row.completedAt !== null);
  const reviews = rows.flatMap((row) =>
    row.review === null ? [] : [row.review]
  );
  const ratings = rows.flatMap((row) =>
    row.rating === null ? [] : [row.rating]
  );
  return {
    completed: completed.length,
    reviewed: reviews.length,
    well: reviews.filter(wentWell).length,
    rated: ratings.length,
    rating:
      ratings.length === 0
        ? "Unrated"
        : `${(
            ratings.reduce((sum, rating) => sum + rating, 0) / ratings.length
          ).toFixed(1)} / 5`,
  };
};

export const Overview = ({ rows }: { rows: LabRow[] }) => {
  const totals = summary(rows);
  const groups = Map.groupBy(rows, (row) => row.version);
  return (
    <>
      <StatGroup aria-label="Interview overview" columns={4}>
        <Stat
          label="Invites"
          value={String(rows.length)}
          change={`${groups.size} ${plural(groups.size, "version", "versions")}`}
        />
        <Stat
          label="Completed"
          value={String(totals.completed)}
          change={`Of ${rows.length} invited`}
        />
        <Stat
          label="Average rating"
          value={totals.rating}
          change={`${totals.rated} ${plural(totals.rated, "rating", "ratings")}`}
        />
        <Stat
          label="Went well"
          value={String(totals.well)}
          change={`Of ${totals.reviewed} reviewed`}
        />
      </StatGroup>
      {groups.size > 1 ? (
        <PagePart
          title="Compare versions"
          description="An interview went well if all three grades were good and the review found no problems."
        >
          <Table aria-label="Compare versions">
            <TableHeader>
              <TableRow>
                <TableHead>Version</TableHead>
                <TableHead>Completed</TableHead>
                <TableHead>Average rating</TableHead>
                <TableHead>Went well</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {[...groups].map(([version, group]) => {
                const result = summary(group);
                return (
                  <TableRow key={version}>
                    <TableCell rowHeader wrap>
                      {version}
                    </TableCell>
                    <TableCell>{`${result.completed} of ${group.length}`}</TableCell>
                    <TableCell>
                      {result.rating}
                      {result.rated > 0 ? ` (${result.rated})` : ""}
                    </TableCell>
                    <TableCell>
                      {result.reviewed === 0
                        ? "No reviews"
                        : `${result.well} of ${result.reviewed}`}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </PagePart>
      ) : null}
    </>
  );
};
