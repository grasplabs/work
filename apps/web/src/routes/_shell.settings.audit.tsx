import type { AuditPage, FullVerification } from "@grasp-os/shared/audit-log";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";

import { LogBar, LogRecords, readLog } from "../activity/audit-log.tsx";
import type { LogFilter } from "../activity/audit-log.tsx";
import { logSearchOf } from "../activity/log-search.ts";
import type { LogSearch } from "../activity/log-search.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import { NotLoadedState } from "../frame/page-states.tsx";
import { RetentionRows } from "../settings/audit-archive.tsx";
import {
  ChainBroken,
  endedOf,
  IntegrityDialog,
} from "../settings/audit-chain.tsx";
import { SettingsError, SettingsGroup } from "../settings/section.tsx";

// Settings › Audit trail, for admins: the events are the page. A broken
// hash chain shows above them (settings/audit-chain.tsx); otherwise only
// the events card stands under the page's title, with the integrity check,
// the archive and how long events are kept behind one quiet button in its
// head. Over the table, the filters and Export (activity/audit-log.tsx); a
// press on an event opens its details in a sheet over the trail, which
// keeps its columns whole. Core checks the role on every call; every
// search of the log is itself recorded in it.

/**
 * The records' key: the filter core read them with (a recent stretch's
 * ends included, fixed as the page read) and the first page read, so the
 * log read again, with new filters or the same ones, starts from its own
 * first page and drops the older pages loaded under the last.
 */
const logKey = (filter: LogFilter, { records, next }: AuditPage): string =>
  JSON.stringify([filter, records[0]?.seq ?? null, next]);

const AuditTrail = () => {
  const { t } = useLingui();
  const { log, last } = Route.useLoaderData();
  const filters = Route.useSearch();
  const [own, setOwn] = useState<FullVerification | null>(null);
  return (
    <>
      <ChainBroken ended={endedOf(own, last)} />
      <SettingsGroup
        actions={
          <IntegrityDialog last={last} onChecked={setOwn} own={own}>
            <RetentionRows />
          </IntegrityDialog>
        }
        flush
        title={filters.archive === true ? t`Archived events` : t`Events`}
      >
        {log.state === "ready" ? (
          <>
            {/* The bar starts again from new filters. */}
            <LogBar
              directory={log.data.directory}
              filter={log.data.filter}
              key={JSON.stringify(filters)}
              search={filters}
            />
            <LogRecords
              directory={log.data.directory}
              filter={log.data.filter}
              first={log.data.page}
              key={logKey(log.data.filter, log.data.page)}
              search={filters}
            />
          </>
        ) : (
          <NotLoadedState heading="h3" page={log} />
        )}
      </SettingsGroup>
    </>
  );
};

export const Route = createFileRoute("/_shell/settings/audit")({
  // Its loader reads with the log's read (activity/audit-log.tsx), which only this page's
  // own file holds: they come in that file together (vite.config.ts).
  codeSplitGroupings: [["loader", "component"]],
  validateSearch: (search: Record<string, unknown>): LogSearch =>
    logSearchOf(search),
  loaderDeps: ({ search }) => search,
  // Read only once opened, never as its link is pointed at
  // (navigation.ts): core audits each search of the trail as the person's.
  preload: false,
  loader: async ({ context: { core }, deps }) => {
    const [log, last] = await Promise.all([
      loadFromCore(core, async (session) => await readLog(session, deps)),
      loadFromCore(
        core,
        async (session) => await session.audit.lastVerification()
      ),
    ]);
    return { log, last };
  },
  errorComponent: SettingsError,
  component: AuditTrail,
});
