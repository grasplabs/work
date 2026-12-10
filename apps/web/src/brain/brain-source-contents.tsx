import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Link as TextLink } from "@grasp-os/ui/components/link";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useState } from "react";

import { formatList, formatNumber } from "../format.ts";
import type { Note, SourceContents, TeamRow } from "./brain.ts";

// What an import brought in, as the prototype shows it
// (`components/brain-source-contents.tsx`).

/** How many rows show before the rest folds, so a long import stays one screen. */
const show = 10;

const styles = stylex.create({
  // Set apart from the note above it by a hairline.
  section: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    paddingBlockStart: space["6"],
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  start: { alignSelf: "flex-start" },
});

/** A name that opens its note, or plain words when the brain has no note for it. */
const NoteName = ({
  id,
  byId,
  children,
}: {
  id: string;
  byId: ReadonlyMap<string, Note>;
  /** The team's name. */
  children: string;
}) => {
  if (!byId.has(id)) {
    return children;
  }
  return (
    <TextLink asChild variant="plain">
      <Link params={{ noteId: id }} to="/brain/$noteId">
        {children}
      </Link>
    </TextLink>
  );
};

const TeamTable = ({
  rows,
  roles,
  byId,
}: {
  rows: TeamRow[];
  /** Whether the list gives any team its roles: core gives them an admin alone, so for anyone else the column is left out, never "Not listed" for every team. */
  roles: boolean;
  byId: ReadonlyMap<string, Note>;
}) => {
  const { t } = useLingui();
  const unknown = t({ message: "Unknown", context: "number of people" });
  const countOf = (count: number | null): string =>
    count === null ? unknown : formatNumber(count);

  return (
    <Table aria-label={roles ? t`Teams and roles` : t`Teams`}>
      <TableHeader>
        <TableRow>
          <TableHead>
            <Trans>Team</Trans>
          </TableHead>
          <TableHead align="end">
            <Trans context="column: how many people">People</Trans>
          </TableHead>
          {roles ? (
            <TableHead>
              <Trans>Roles</Trans>
            </TableHead>
          ) : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => {
          const people = countOf(row.people);
          const before =
            row.before === undefined ? undefined : countOf(row.before);
          return (
            <TableRow key={row.teamId}>
              <TableCell rowHeader>
                <NoteName byId={byId} id={row.teamId}>
                  {byId.get(row.teamId)?.title ?? row.teamId}
                </NoteName>
              </TableCell>
              <TableCell align="end">
                {people}
                {before === undefined ? null : (
                  <Text as="span" size="sm" color="muted">
                    {" "}
                    <Trans context="a number that changed: what it was before">
                      (was {before})
                    </Trans>
                  </Text>
                )}
              </TableCell>
              {roles ? (
                <TableCell wrap>
                  <Text as="span" size="sm" color="muted">
                    {row.roles.length > 0
                      ? formatList(
                          row.roles.map((role) =>
                            role.people === null
                              ? role.name
                              : `${role.name} (${formatNumber(role.people)})`
                          )
                        )
                      : t`Not listed`}
                  </Text>
                </TableCell>
              ) : null}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
};

/**
 * What an import brought in, as a table: the teams and roles from a directory. This is the context
 * the team notes are drawn from; each name opens its note.
 */
export const SourceContentsTable = ({
  contents,
  byId,
}: {
  contents: SourceContents;
  byId: ReadonlyMap<string, Note>;
}) => {
  const [open, setOpen] = useState(false);
  const rows = contents.rows.length;
  const hidden = open || rows <= show + 1 ? 0 : rows - show;
  const roles = contents.rows.some((row) => row.roles.length > 0);
  return (
    <section {...stylex.props(styles.section)}>
      <Heading level={2} size="2xs">
        {roles ? <Trans>Teams and roles</Trans> : <Trans>Teams</Trans>}{" "}
        <Text as="span" size="sm" color="muted">
          {formatNumber(rows)}
        </Text>
      </Heading>
      <TeamTable
        byId={byId}
        roles={roles}
        rows={hidden > 0 ? contents.rows.slice(0, show) : contents.rows}
      />
      {hidden > 0 ? (
        <Button
          style={styles.start}
          onClick={() => {
            setOpen(true);
          }}
          size="xs"
          variant="ghost"
        >
          <Plural one="Show # more" other="Show # more" value={hidden} />
        </Button>
      ) : null}
    </section>
  );
};
