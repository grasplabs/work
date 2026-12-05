import { retentionDays } from "@grasp-os/shared/deployer/hosting";
import type {
  OffboardedClient,
  OffboardResult,
} from "@grasp-os/shared/deployer/hosting";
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
import { SectionHeader } from "@grasp-os/ui/components/section-header";
import { Text } from "@grasp-os/ui/components/text";
import { ArchiveIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, useRouter } from "@tanstack/react-router";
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
import { PlatformPage, platformCrumb } from "../../admin/platform-nav.tsx";
import { Actions, Failure, FormStack } from "../../admin/setup-parts.tsx";
import { takingBackWords } from "../../admin/taking-back.ts";
import { thenRefresh, useAction } from "../../use-action.ts";

/**
 * Taking one offboarded organization back while its retention runs: its
 * current release goes up onto everything it kept. It stays on this page,
 * taken back now, until that completes, then leaves it; one that didn't
 * complete is stopped again, saying why, and can be taken back again. A
 * refusal leaves the page as it is, saying why.
 */
const TakeBack = ({ client }: { client: OffboardedClient }) => {
  const router = useRouter();
  const { busy, failure, run } = useAction(takeBackRefusals);
  const takeBack = () => {
    void run(async () => {
      const result = await takeBackPlacedClientFn({
        data: { clientId: client.clientId },
      });
      if (result.refused === null) {
        await router.invalidate({ sync: true });
      }
      return result;
    });
  };
  const going = client.takingBack?.state === "running";
  const failed = client.takingBack?.state === "failed";
  return (
    <FormStack>
      <Text size="sm">
        {takingBackWords(client.takingBack) ??
          "Taking it back deploys its current release onto the data it kept, and its people can sign in again."}
      </Text>
      <Actions>
        <Button
          disabled={busy || going}
          onClick={takeBack}
          size="sm"
          variant="outline"
        >
          {failed ? "Try again" : "Take it back"}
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
  const left = `${client.remaining} of its resources are still there.`;
  if (begun) {
    return client.remaining === 0
      ? "Its Grasp and its data are deleted."
      : `Deleting its Grasp and its data has begun. ${left}`;
  }
  if (client.takingBack?.state === "running") {
    return `Its Grasp is being taken back. ${left}`;
  }
  return client.deletable
    ? `Its Grasp is stopped, and its ${retentionDays} days are over: its data may be deleted now. ${left}`
    : `Its Grasp is stopped. Its data is kept until ${formatTime(client.deletableFrom)} UTC. ${left}`;
};

/**
 * Deleting one offboarded organization's resources: once their retention is
 * over, with staff confirming that no export of it was made, until the
 * export exists (GRA-413). Before then the button is off, saying from
 * when. A bucket still holding objects expires them, and deleting again
 * after deletes it: said from what was recorded, so it stays on reload.
 */
const DeleteResources = ({ client }: { client: OffboardedClient }) => {
  const router = useRouter();
  const { busy, failure, run } = useAction(offboardRefusals);
  const [noExport, setNoExport] = useState(false);
  const [deleted, setDeleted] = useState<OffboardResult["deletion"]>(null);
  const waits = !client.deletable;
  const name = `${client.name} (${client.clientId})`;
  const more =
    client.remaining > 0 || deleted !== null || client.emptying.length > 0;
  const begun = client.deleted > 0 || client.emptying.length > 0;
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
      <SectionHeader
        description={`Offboarded on ${formatTime(client.offboardedAt)} UTC from ${client.destinationId}. ${standingOf(client, begun)}`}
        id={heading}
        size="sm"
        title={name}
        variant="group"
      />
      {client.deletable || begun ? null : <TakeBack client={client} />}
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
                  No export of it was made, and I delete its resources without
                  one
                </FieldLabel>
              </Field>
              <Actions>
                <Button
                  disabled={busy || waits || !noExport}
                  onClick={remove}
                  size="sm"
                  variant="destructive"
                >
                  Delete its resources
                </Button>
                {waits ? (
                  <Text color="muted" size="sm">
                    {`It can be deleted from ${formatTime(client.deletableFrom)} UTC, once its ${retentionDays} days are over.`}
                  </Text>
                ) : null}
                <Failure failure={failure} />
              </Actions>
            </>
          )}
          {deleted === null ? null : (
            <output>
              <Text as="span" size="sm">
                {`Deleted ${deleted.deleted} of its resources.`}
              </Text>
            </output>
          )}
          {client.emptying.length === 0 ? null : (
            <ul {...stylex.props(styles.list)}>
              {client.emptying.map(({ physicalName, emptyBy }) => (
                <li key={physicalName}>
                  <Text size="sm">
                    {`${physicalName} still held objects, which expire by ${formatTime(emptyBy)} UTC: delete again after that to delete it.`}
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

/**
 * Platform's Offboarded page: every organization staff offboarded from a
 * hosting destination, when, taking it back while its retention runs, and
 * deleting its resources once it's over
 * (apps/deployer/src/hosting/offboarding.ts). An offboarded client's page
 * among the organizations says only that.
 */
const OffboardedPage = () => {
  const offboarded = Route.useLoaderData();
  return (
    <PlatformPage
      description={`Organizations offboarded from a hosting destination: each one's Grasp is stopped, and only its data is kept. For ${retentionDays} days an organization can be taken back; after that, someone at Grasp deletes its data here, one organization at a time.`}
      parents={[platformCrumb]}
      title="Offboarded"
    >
      {offboarded.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyMedia icon={ArchiveIcon} />
            <EmptyTitle>No organization is offboarded</EmptyTitle>
            <EmptyDescription>
              An organization offboarded from its Setup shows here, until its
              data is deleted.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ul {...stylex.props(styles.list, styles.clients)}>
          {offboarded.map((client) => (
            <DeleteResources client={client} key={client.clientId} />
          ))}
        </ul>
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
