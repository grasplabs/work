/**
 * A client's hosting, in its Setup in the admin (src/admin/setup.tsx),
 * folded away for staff: where it's placed, or where the admin places
 * it by itself, where its data is kept, its
 * operation, and trying again now once it stopped (apps/deployer/src/hosting/placement.ts).
 * Which release it runs once live is its channel's or its pin's, which the
 * reconciler deploys (apps/deployer/src/rollout/scheduler.ts): nothing here changes it.
 */
import { retentionDays } from "@grasp-os/shared/deployer/hosting";
import type {
  ClientHostingView,
  OffboardResult,
} from "@grasp-os/shared/deployer/hosting";
import {
  notStartedWords,
  operationErrorWords,
} from "@grasp-os/shared/deployer/stop-reasons";
import { Button } from "@grasp-os/ui/components/button";
import { Checkbox } from "@grasp-os/ui/components/checkbox";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import { Text } from "@grasp-os/ui/components/text";
import { rootRouteId, useNavigate, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { thenRefresh, useAction } from "../use-action.ts";
import {
  discardClientFn,
  offboardPlacedClientFn,
  retryProvisioningFn,
} from "./deployer-acts.ts";
import { formatTime } from "./format.ts";
import {
  discardRefusals,
  offboardRefusals,
  placeRefusals,
} from "./hosting-refusals.ts";
import { hostingWords } from "./hosting-words.ts";
import {
  Actions,
  ErrorCode,
  Facts,
  Failure,
  FormStack,
} from "./setup-parts.tsx";
import type { Fact } from "./setup-parts.tsx";

const statusWords: Readonly<
  Record<NonNullable<ClientHostingView["state"]["last"]>["state"], string>
> = {
  running: "running",
  failed: "stopped",
  done: "done",
};

const destinationWords = ({ destinationId }: ClientHostingView): string =>
  destinationId === null
    ? "No destination: the deployer's STAGE names no stage."
    : `Goes in ${destinationId}, Grasp's shared destination.`;

/** Run statuses of an attempt that ended without finishing. */
const endedRuns: ReadonlySet<string> = new Set([
  "errored",
  "terminated",
  "gone",
]);

/**
 * Why it stopped: the code its operation recorded, or, for one left
 * running by an attempt that ended without saying why, how that ended.
 */
const stopCodeOf = (
  operation: NonNullable<ClientHostingView["operation"]>,
  { state, run }: ClientHostingView
): string | null => {
  if (operation.error !== null) {
    return operation.error;
  }
  return state.last?.state === "running" && run !== null && endedRuns.has(run)
    ? `run_${run}`
    : null;
};

/** A stop's code, and what it means. */
const StopReason = ({ code }: { code: string | null }) =>
  code === null ? null : (
    <Failure
      failure={
        <>
          <ErrorCode code={code} />
          {`: ${operationErrorWords(code)}`}
        </>
      }
    />
  );

/** Where the client's provisioning operation is, as facts. */
const operationFacts = (
  operation: NonNullable<ClientHostingView["operation"]>,
  { state, run }: ClientHostingView
): Fact[] => [
  { label: "Release", value: operation.releaseId },
  ...(state.last === null
    ? []
    : [
        { label: "Status", value: statusWords[state.last.state] },
        { label: "Last step done", value: state.last.step ?? "none yet" },
      ]),
  { label: "Attempt", value: run ?? "none" },
  { label: "Started by", value: operation.startedBy },
  { label: "Updated (UTC)", value: formatTime(operation.updatedAt) },
];

/**
 * Offboarding it: stopped and out of the router at once, nothing deleted
 * (apps/deployer/src/hosting/offboarding.ts). Taking it back, or deleting
 * its resources once their retention is over, is on Platform's Offboarded
 * page.
 */
const Offboarding = ({ view }: { view: ClientHostingView }) => {
  const router = useRouter();
  const { busy, failure, run } = useAction(offboardRefusals);
  const [understood, setUnderstood] = useState(false);
  const act = (task: () => Promise<OffboardResult>) => {
    void run(
      async () =>
        await thenRefresh(task, async () => {
          await router.invalidate({ sync: true });
        })
    );
  };
  const { offboardedAt } = view;
  if (offboardedAt === null) {
    return (
      <FormStack>
        <Text>
          {/* Never live, it has nothing to take back. */}
          {`Offboarding stops its Grasp at once. Everyone is signed out: an open page stops working at its next action. Its people can't reach it, and nothing of it runs or sends anything. Only its data stays stored, which still costs a little, for ${retentionDays} days${view.state.setup === "first" ? "." : "; until then it can be taken back."} After that, someone at Grasp deletes it from Platform's Offboarded page.`}
        </Text>
        <Field orientation="horizontal">
          <Checkbox
            checked={understood}
            onCheckedChange={(checked) => {
              setUnderstood(checked === true);
            }}
          />
          <FieldLabel>It stops serving its people now</FieldLabel>
        </Field>
        <Actions>
          <Button
            size="sm"
            disabled={busy || !understood}
            onClick={() => {
              act(
                async () =>
                  await offboardPlacedClientFn({
                    data: { clientId: view.clientId },
                  })
              );
            }}
            variant="destructive"
          >
            Offboard it
          </Button>
          <Failure failure={failure} />
        </Actions>
      </FormStack>
    );
  }
  return (
    <Text>
      {`Offboarded on ${formatTime(offboardedAt)} UTC: its Grasp is stopped. Platform's Offboarded page takes it back, and once its ${retentionDays} days are over, someone at Grasp deletes its data there.`}
    </Text>
  );
};

/**
 * Discarding it: only for a client never placed, with nothing anywhere
 * (apps/deployer/src/hosting/discard.ts). Its record goes, audited, and its id is free;
 * the page then goes back to every organization.
 */
const Discard = ({ view }: { view: ClientHostingView }) => {
  const navigate = useNavigate();
  const router = useRouter();
  const { busy, failure, run } = useAction(discardRefusals);
  const [understood, setUnderstood] = useState(false);
  const discard = () => {
    void run(async () => {
      const result = await discardClientFn({
        data: { clientId: view.clientId },
      });
      if (result.refused === null) {
        // The organizations stand a while (src/routes/__root.tsx): read
        // them again, so it leaves the list and the sidebar at once.
        await router.invalidate({
          filter: (match) => match.routeId === rootRouteId,
          sync: true,
        });
        await navigate({ to: "/" });
      }
      return result;
    });
  };
  return (
    <FormStack>
      <Text>
        Added by mistake, or for a test? It was never placed and nothing of it
        exists anywhere: discarding it removes its record, and its id can be
        used again. The audit log keeps what was done.
      </Text>
      <Field orientation="horizontal">
        <Checkbox
          checked={understood}
          onCheckedChange={(checked) => {
            setUnderstood(checked === true);
          }}
        />
        <FieldLabel>Remove this organization for good</FieldLabel>
      </Field>
      <Actions>
        <Button
          size="sm"
          disabled={busy || !understood}
          onClick={discard}
          variant="destructive"
        >
          Discard it
        </Button>
        <Failure failure={failure} />
      </Actions>
    </FormStack>
  );
};

/** Whether it may be discarded: never placed, nothing started, not live or offboarded. */
const discardable = (view: ClientHostingView): boolean =>
  view.placement === null &&
  view.operation === null &&
  !view.going &&
  view.state.setup === "first";

/** Whether it's being provisioned: set up, or taken back. */
const provisionable = (view: ClientHostingView): boolean =>
  view.state.setup !== null;

/**
 * Its hosting for staff, read-only: where it runs, where it is placed or
 * would go, what each requirement stands at, its operation, and once it
 * stopped or hasn't started, one button that tries again now, in the
 * automatic destination on the release it should run, as the admin does
 * by itself anyway.
 */
export const ClientHosting = ({ view }: { view: ClientHostingView }) => {
  const router = useRouter();
  const { busy, failure, run } = useAction(placeRefusals);
  const retry = () => {
    void run(async () => {
      // Refreshed even when it fails: the client may be placed already.
      const result = await thenRefresh(
        async () =>
          await retryProvisioningFn({ data: { clientId: view.clientId } }),
        async () => {
          await router.invalidate({ sync: true });
        }
      );
      return result;
    });
  };
  const stopped =
    provisionable(view) &&
    view.hosting.hosting === "grasp_cloud" &&
    !view.going;
  return (
    <>
      <Facts
        rows={[
          { label: "Where it runs", value: hostingWords(view.hosting) },
          {
            label: view.placement === null ? "Destination" : "Placed",
            value:
              view.placement === null
                ? destinationWords(view)
                : `Placed in ${view.placement.destinationId} by ${view.placement.placedBy} on ${formatTime(view.placement.placedAt)} UTC. It stays there: moving it is a migration.`,
          },
          ...(view.operation === null
            ? []
            : operationFacts(view.operation, view)),
        ]}
      />
      {view.operation === null ? null : (
        <StopReason code={stopCodeOf(view.operation, view)} />
      )}
      {view.placement === null ? null : <Offboarding view={view} />}
      {discardable(view) ? <Discard view={view} /> : null}
      {view.notStarted === null ? null : (
        <Text>{notStartedWords(view.notStarted)}</Text>
      )}
      {stopped ? (
        <Actions>
          <Button disabled={busy} onClick={retry} size="sm" variant="outline">
            Retry now
          </Button>
          <Failure failure={failure} />
        </Actions>
      ) : null}
    </>
  );
};
