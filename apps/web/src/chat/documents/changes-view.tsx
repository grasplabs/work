import type { ChatSheet } from "@grasp-os/shared/chat-task";
import { isChatSheet } from "@grasp-os/shared/chat-task";
import { DiffViewer } from "@grasp-os/ui/components/diff-viewer";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@grasp-os/ui/components/table";
import { Text } from "@grasp-os/ui/components/text";
import { Trans, useLingui } from "@lingui/react/macro";

import { withAddresses } from "../thread/web-citations.ts";
import { cellChanges, comparedLines } from "./changes.ts";
import type { Version } from "./written.ts";

/** The most changed cells drawn. */
const cellsShown = 200;

const Nothing = () => (
  <Text as="p" color="muted" size="sm">
    <Trans>Its words are the same. Only how it looks changed.</Trans>
  </Text>
);

const Cells = ({ before, after }: { before: ChatSheet; after: ChatSheet }) => {
  const { t, i18n } = useLingui();
  const changes = cellChanges(before, after, i18n.locale);
  const count = changes.length;
  const named = new Set(
    [...before.tabs, ...after.tabs].map(({ name }) => name)
  );
  const many = named.size > 1;
  return changes.length === 0 ? (
    <Nothing />
  ) : (
    <>
      <Table aria-label={t`What changed`} density="compact">
        <TableHeader>
          <TableRow>
            <TableHead>
              <Trans>Cell</Trans>
            </TableHead>
            <TableHead align="end">
              <Trans>Before</Trans>
            </TableHead>
            <TableHead align="end">
              <Trans>Now</Trans>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {changes
            .slice(0, cellsShown)
            .map(({ tab, cell, before: was, after: is }) => (
              <TableRow key={`${tab}!${cell}`}>
                <TableCell rowHeader>
                  {many ? `${tab} ${cell}` : cell}
                </TableCell>
                <TableCell align="end" wrap={was.length > 30}>
                  {was}
                </TableCell>
                <TableCell align="end" wrap={is.length > 30}>
                  {is}
                </TableCell>
              </TableRow>
            ))}
        </TableBody>
      </Table>
      {count > cellsShown ? (
        <Text as="p" color="muted" size="sm">
          <Trans>
            The first {cellsShown} of {count} changed cells.
          </Trans>
        </Text>
      ) : null}
    </>
  );
};

/** What is different in `after`, of the version `before` it. */
export const ChangesView = ({
  before: { document: before, found: foundBefore },
  after: { document: after, found },
}: {
  before: Version;
  after: Version;
}) => {
  const { t } = useLingui();
  if (isChatSheet(before) && isChatSheet(after)) {
    return <Cells after={after} before={before} />;
  }
  if (isChatSheet(before) || isChatSheet(after)) {
    return (
      <Text as="p" color="muted" size="sm">
        <Trans>This version is another kind of file than the one before.</Trans>
      </Text>
    );
  }
  const [was, is] = comparedLines(
    withAddresses(before.markdown, foundBefore.ids),
    withAddresses(after.markdown, found.ids)
  );
  return was === is ? (
    <Nothing />
  ) : (
    <div lang={after.language}>
      <DiffViewer
        aria-label={t`What changed`}
        mode="inline"
        newValue={is}
        oldValue={was}
        showHeader={false}
      />
    </div>
  );
};
