import { retentionDays } from "@grasp-os/shared/deployer/hosting";
import type {
  OffboardedClient,
  OffboardResult,
} from "@grasp-os/shared/deployer/hosting";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import {
  Meter,
  MeterLabel,
  MeterValue,
} from "@grasp-os/ui/components/progress";
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Separator } from "@grasp-os/ui/components/separator";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { ArchiveIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import {
  createFileRoute,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { useState } from "react";

import {
  deletePlacedClientFn,
  takeBackPlacedClientFn,
} from "../../admin/deployer-acts.ts";
import { fetchOffboardedClients } from "../../admin/deployer-reads.ts";
import { PageLoading } from "../../admin/failure.tsx";
import { formatTime } from "../../admin/format.ts";
import {
  offboardRefusals,
  takeBackRefusals,
} from "../../admin/hosting-refusals.ts";
import { FindBar, NoMatch, useFind } from "../../admin/platform-find.tsx";
import { PlatformPage, platformCrumb } from "../../admin/platform-nav.tsx";
import { Actions, Failure, FormStack } from "../../admin/setup-parts.tsx";
import { useMinute } from "../../admin/use-minute.ts";
import { plural } from "../../admin/words.ts";
import { thenRefresh, useAction } from "../../use-action.ts";

/**
 * Taking one offboarded organization back while its retention runs: it's
 * set up again onto its current release, with everything it kept, and
 * staff follow that on its Setup, where it shows as being taken back. A
 * refusal leaves the page as it is, saying why.
 */
const TakeBack = ({ client }: { client: OffboardedClient }) => {
  const navigate = useNavigate();
  const router = useRouter();
  const { busy, failure, run } = useAction(takeBackRefusals);
  const takeBack = () => {
    void run(async () => {
      const result = await takeBackPlacedClientFn({
        data: { clientId: client.clientId },
      });
      if (result.refused === null) {
        await navigate({
          to: "/organizations/$clientId/setup",
          params: { clientId: client.clientId },
        });
        // Read again: what the frame knew of it said offboarded.
        await router.invalidate({ sync: true });
      }
      return result;
    });
  };
  return (
    <FormStack>
      <Text size="sm">
        Restoring deploys this organization&apos;s current release onto its
        retained data and re-enables user sign-in.
      </Text>
      <Actions>
        <Button disabled={busy} onClick={takeBack} size="sm" variant="outline">
          Restore organization
        </Button>
        <Failure failure={failure} />
      </Actions>
    </FormStack>
  );
};

/**
 * Where offboarded `client` stands, in plain words: stopped and its data
 * kept, or deletable; being deleted; or deleted.
 */
const standingOf = (client: OffboardedClient, begun: boolean): string => {
  const left = `${client.remaining} ${plural(client.remaining, "resource", "resources")} remaining.`;
  if (begun) {
    return client.remaining === 0
      ? "Deployment and data deleted."
      : `Deletion in progress. ${left}`;
  }
  return client.deletable
    ? `Deployment stopped. The ${retentionDays}-day retention period has ended, so stored data can now be deleted. ${left}`
    : `Deployment stopped. Stored data is retained until ${formatTime(client.deletableFrom)} UTC. ${left}`;
};

/** Where an offboarded organization is on its way out. */
type Stage = "kept" | "due" | "deleting" | "deleted";

/** Whether deleting `client`'s resources has begun, by what was recorded. */
const begunOf = (client: OffboardedClient): boolean =>
  client.deleted > 0 || client.emptying.length > 0;

const stageOf = (client: OffboardedClient): Stage => {
  if (begunOf(client)) {
    return client.remaining === 0 ? "deleted" : "deleting";
  }
  return client.deletable ? "due" : "kept";
};

const stageWords: Readonly<Record<Stage, string>> = {
  kept: "Data retained",
  due: "Ready to delete",
  deleting: "Deleting",
  deleted: "Deleted",
};

const stageVariant: Readonly<
  Record<Stage, "default" | "warning" | "info" | "success">
> = {
  kept: "default",
  due: "warning",
  deleting: "info",
  deleted: "success",
};

/** A day, in milliseconds. */
const dayMs = 86_400_000;

/**
 * How much of its retention has run, as a reading: the days gone of
 * `retentionDays`, and how many are left, on the minute's clock.
 */
const Retention = ({ client }: { client: OffboardedClient }) => {
  const now = useMinute();
  const left = Math.max(
    0,
    Math.ceil((client.deletableFrom.getTime() - now.getTime()) / dayMs)
  );
  const gone = Math.min(retentionDays, retentionDays - left);
  return (
    <Meter
      getAriaValueText={() =>
        `${left} of ${retentionDays} retention days remaining`
      }
      max={retentionDays}
      size="sm"
      value={gone}
    >
      <MeterLabel>Retention</MeterLabel>
      <MeterValue>
        {() => `${left} ${plural(left, "day", "days")} remaining`}
      </MeterValue>
    </Meter>
  );
};

/**
 * Deleting one offboarded organization's resources: once their retention is
 * over, with staff confirming that no export of it was made, until the
 * export exists (GRA-413). Before then the button is off, saying from
 * when. A bucket still holding objects expires them, and deleting again
 * after deletes it: said from what was recorded, so it stays on reload.
 */
const DeleteResources = ({
  client,
  first,
}: {
  client: OffboardedClient;
  /** The first in the list: no hairline above it. */
  first: boolean;
}) => {
  const router = useRouter();
  const { busy, failure, run } = useAction(offboardRefusals);
  const [noExport, setNoExport] = useState(false);
  const [deleted, setDeleted] = useState<OffboardResult["deletion"]>(null);
  const waits = !client.deletable;
  const name = `${client.name} (${client.clientId})`;
  const more =
    client.remaining > 0 || deleted !== null || client.emptying.length > 0;
  const begun = begunOf(client);
  const stage = stageOf(client);
  const remove = () => {
    void run(async () => {
      const result = await thenRefresh(
        async () =>
          await deletePlacedClientFn({
            data: { clientId: client.clientId, exportConfirmed: noExport },
          }),
        async () => {
          await router.invalidate({ sync: true });
        }
      );
      setDeleted(result.deletion);
      return result;
    });
  };
  const heading = `offboarded-${client.clientId}`;
  return (
    <li aria-labelledby={heading} {...stylex.props(styles.client)}>
      {first ? null : <Separator />}
      <SectionHeader
        badge={
          <Badge dot size="sm" variant={stageVariant[stage]}>
            {stageWords[stage]}
          </Badge>
        }
        description={`Offboarded ${formatTime(client.offboardedAt)} UTC from ${client.destinationId}. ${standingOf(client, begun)}`}
        id={heading}
        size="sm"
        title={name}
        variant="group"
      />
      {stage === "kept" ? <Retention client={client} /> : null}
      {client.deletable || begun || !client.wasLive ? null : (
        <TakeBack client={client} />
      )}
      {more ? (
        <FormStack>
          {client.remaining === 0 ? null : (
            <>
              <Field disabled={waits} orientation="horizontal">
                <Checkbox
                  checked={noExport}
                  onCheckedChange={(checked) => {
                    setNoExport(checked === true);
                  }}
                />
                <FieldLabel>
                  I confirm no data export was made and want to permanently
                  delete this organization&apos;s resources without one
                </FieldLabel>
              </Field>
              <Actions>
                <Button
                  disabled={busy || waits || !noExport}
                  onClick={remove}
                  size="sm"
                  variant="destructive"
                >
                  Delete resources
                </Button>
                {waits ? (
                  <Text color="muted" size="sm">
                    {`Deletion is available from ${formatTime(client.deletableFrom)} UTC after the ${retentionDays}-day retention period ends.`}
                  </Text>
                ) : null}
                <Failure failure={failure} />
              </Actions>
            </>
          )}
          {deleted === null ? null : (
            <output>
              <Text as="span" size="sm">
                {`Deleted ${deleted.deleted} ${plural(deleted.deleted, "resource", "resources")}.`}
              </Text>
            </output>
          )}
          {client.emptying.length === 0 ? null : (
            <ul {...stylex.props(styles.list)}>
              {client.emptying.map(({ physicalName, emptyBy }) => (
                <li key={physicalName}>
                  <Text size="sm">
                    {`${physicalName} still contains objects expiring by ${formatTime(emptyBy)} UTC. Run deletion again after that time to remove the bucket.`}
                  </Text>
                </li>
              ))}
            </ul>
          )}
        </FormStack>
      ) : null}
    </li>
  );
};

/** Where every offboarded organization is on its way out, as figures. */
const OffboardedFigures = ({
  offboarded,
}: {
  offboarded: readonly OffboardedClient[];
}) => {
  const count = (stage: Stage) =>
    offboarded.filter((client) => stageOf(client) === stage).length;
  const back = offboarded.filter(
    (client) => stageOf(client) === "kept" && client.wasLive
  ).length;
  const due = count("due");
  return (
    <StatGroup aria-label="Offboarded organizations summary" columns={4}>
      <Stat label="Offboarded" value={String(offboarded.length)} />
      <Stat
        change={`Within the ${retentionDays}-day retention period`}
        label="Restorable"
        value={String(back)}
      />
      <Stat
        change={due === 0 ? "None awaiting deletion" : "Retention period ended"}
        label="Ready to delete"
        value={String(due)}
        {...(due > 0 ? { variant: "warning" as const } : {})}
      />
      <Stat
        change="Resources remaining"
        label="Deleting"
        value={String(count("deleting"))}
      />
    </StatGroup>
  );
};

const stageKinds = (["due", "kept", "deleting", "deleted"] as const).map(
  (stage) => ({ value: stage, label: stageWords[stage] })
);

/**
 * Platform's Offboarded page: every organization staff offboarded from a
 * hosting destination, where each is on its way out at a glance, when,
 * taking it back while its retention runs, and deleting its resources
 * once it's over (apps/deployer/src/hosting/offboarding.ts), to search
 * and filter once there are many. An offboarded client's page among the
 * organizations says only that.
 */
const OffboardedPage = () => {
  const offboarded = Route.useLoaderData();
  const find = useFind({
    rows: offboarded,
    textOf: (client) => [client.name, client.clientId, client.destinationId],
    filter: {
      label: "Show",
      all: "All organizations",
      kinds: stageKinds,
      kindsOf: (client) => [stageOf(client)],
    },
  });
  return (
    <PlatformPage
      description={`Offboarded organizations have their deployments stopped while their data is retained for ${retentionDays} days. During retention, an organization can be restored. After retention ends, staff can permanently delete each organization's data one at a time.`}
      parents={[platformCrumb]}
      title="Offboarded"
    >
      {offboarded.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={ArchiveIcon} />
            <EmptyTitle>No offboarded organizations</EmptyTitle>
            <EmptyDescription>
              Organizations offboarded from their Setup page appear here until
              their data is deleted.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <>
          <OffboardedFigures offboarded={offboarded} />
          {find.offered ? (
            <FindBar
              noun={["organization", "organizations"]}
              placeholder="Organization, ID, or destination"
              search="Search offboarded organizations"
              find={find}
            />
          ) : null}
          {find.shown.length === 0 ? (
            <NoMatch>No matching offboarded organizations.</NoMatch>
          ) : (
            <ul {...stylex.props(styles.list, styles.clients)}>
              {find.shown.map((client, at) => (
                <DeleteResources
                  client={client}
                  first={at === 0}
                  key={client.clientId}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </PlatformPage>
  );
};

const styles = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // One client after another, a part's room apart.
  clients: { gap: space["8"] },
  // A client's name and facts, then deleting its resources.
  client: { display: "flex", flexDirection: "column", gap: space["4"] },
});

export const Route = createFileRoute("/platform/offboarded")({
  loader: async () => await fetchOffboardedClients(),
  head: () => ({ meta: [{ title: "Offboarded" }] }),
  component: OffboardedPage,
  pendingComponent: PageLoading,
});
