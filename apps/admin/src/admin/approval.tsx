/**
 * A change that waits for a second staff member (src/rollout/approvals.ts):
 * a row that says what it is and who it waits for, and the dialog behind
 * Review that answers, in order, what is asked, who asked and when, what
 * it does to whom, what should make the approver stop, and what happens
 * if nobody decides. Whoever asked sees the same, with Withdraw alone.
 */
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from "@grasp-os/ui/components/alert";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@grasp-os/ui/components/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink, useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { releaseTitle } from "../releases/version.ts";
import type { ApprovalView, Caution } from "../rollout/approval-views.ts";
import { askedWords } from "../rollout/approval-words.ts";
import { channelWords } from "../rollout/channel-words.ts";
import { approveRequestFn, declineRequestFn } from "../rollout/functions.ts";
import { useRolloutAction } from "../rollout/use-action.ts";
import { thenRefresh } from "../use-action.ts";
import { Failure } from "./setup-parts.tsx";
import { plural } from "./words.ts";

const styles = stylex.create({
  part: { display: "flex", flexDirection: "column", gap: space["1"] },
});

const dayMs = 24 * 60 * 60 * 1000;

const dayFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
});

/**
 * `at` in words from `now`'s point of view, in UTC as the admin writes
 * times: "today at 10:12 UTC", "tomorrow at 10:12 UTC", "yesterday at …",
 * or "3 Dec at 10:12 UTC".
 */
export const whenWords = (at: Date, now: Date): string => {
  const time = `${at.toISOString().slice(11, 16)} UTC`;
  const day = (date: Date) => Math.floor(date.getTime() / dayMs);
  const days = day(at) - day(now);
  if (days === 0) {
    return `today at ${time}`;
  }
  if (days === 1) {
    return `tomorrow at ${time}`;
  }
  if (days === -1) {
    return `yesterday at ${time}`;
  }
  return `${dayFormat.format(at)} at ${time}`;
};

/** How long ago `since` was, from `now`: "3 hours", "40 minutes". */
const agoWords = (since: Date, now: Date): string => {
  const minutes = Math.max(
    1,
    Math.round((now.getTime() - since.getTime()) / 60_000)
  );
  if (minutes < 60) {
    return `${minutes} ${plural(minutes, "minute", "minutes")}`;
  }
  const hours = Math.round(minutes / 60);
  return `${hours} ${plural(hours, "hour", "hours")}`;
};

/** What `view` does to whom, in a sentence or two. */
export const doesWords = (view: ApprovalView): string => {
  const { asked, reach, releaseId } = view;
  const name = view.organization ?? "";
  if (asked.action === "channel.promote") {
    const channel = channelWords[asked.channel];
    return reach === 0
      ? `No organization follows ${channel} now: nothing is deployed until one does.`
      : `${reach} ${plural(reach, "organization", "organizations")} on ${channel} ${reach === 1 ? "gets" : "get"} ${asked.releaseId}, a few at a time: one first, then more as each one succeeds. Organizations pinned to a release stay where they are.`;
  }
  if (asked.action === "client.pin") {
    return asked.releaseId === null
      ? `${name} follows ${channelWords[asked.channel]} again${releaseId === null ? "" : ` and gets ${releaseId}`}.`
      : `${name} gets ${asked.releaseId} and stays on it: new releases skip it until someone unpins it.`;
  }
  const to = channelWords[asked.toChannel];
  return `${name} follows ${to} from now on${releaseId === null ? "" : `, and gets ${to}'s ${releaseId} now`}.`;
};

/** A fact that should make the approver stop, in a sentence. */
const cautionWords = (
  caution: Caution,
  view: ApprovalView,
  now: Date
): string => {
  if (caution.kind === "goes_back") {
    return "This goes back to an older release than the one it moves from.";
  }
  if (caution.kind === "fresh_on_beta") {
    return `${view.releaseId ?? "It"} reached Beta only ${agoWords(caution.since, now)} ago.`;
  }
  return caution.halted
    ? `Its rollout on Beta halted after ${caution.failed} ${plural(caution.failed, "organization", "organizations")} failed.`
    : `${caution.failed} ${plural(caution.failed, "organization", "organizations")} failed on it on Beta.`;
};

/** Who `view` waits for, in a few words. */
const waitsWords = (view: ApprovalView, now: Date): string =>
  `Asked by ${view.yours ? "you" : view.requestedBy} ${whenWords(view.requestedAt, now)} · ${
    view.yours
      ? "waiting for someone else to approve"
      : "waiting for a second person to approve"
  }`;

/**
 * The dialog behind Review: what is asked, who asked, what it does, what
 * should make the approver stop, and what happens if nobody decides;
 * Decline and Approve, or Withdraw for whoever asked.
 */
const ApprovalDialog = ({
  view,
  decide,
  busy,
}: {
  view: ApprovalView;
  decide: (decision: "approve" | "decline") => void;
  busy: boolean;
}) => {
  const now = new Date();
  const title = askedWords(view.asked, view.organization ?? "");
  const note = releaseTitle(view.notes);
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          {view.yours
            ? `You asked for this ${whenWords(view.requestedAt, now)}. Someone else at Grasp approves it before anything changes.`
            : `${view.requestedBy} asked for this ${whenWords(view.requestedAt, now)}. Nothing changes until you, or someone else at Grasp, approve it.`}
        </DialogDescription>
      </DialogHeader>
      <DialogBody>
        <div {...stylex.props(styles.part)}>
          <Text size="sm" weight="medium">
            What it does
          </Text>
          <Text size="sm">{doesWords(view)}</Text>
        </div>
        {view.releaseId === null ? null : (
          <div {...stylex.props(styles.part)}>
            <Text size="sm" weight="medium">
              What’s in it
            </Text>
            <Text size="sm">{note === "" ? view.releaseId : note}</Text>
            <Link asChild variant="plain">
              <RouterLink
                params={{ releaseId: view.releaseId }}
                to="/platform/releases/$releaseId"
              >
                {`Open ${view.releaseId}`}
              </RouterLink>
            </Link>
          </div>
        )}
        {view.cautions.length === 0 ? null : (
          <Alert variant="warning">
            <AlertTitle>Before you approve</AlertTitle>
            <AlertDescription>
              {view.cautions
                .map((caution) => cautionWords(caution, view, now))
                .join(" ")}
            </AlertDescription>
          </Alert>
        )}
        <Text color="muted" size="sm">
          {`If nobody decides, it lapses ${whenWords(view.lapsesAt, now)} and nothing changes.`}
        </Text>
      </DialogBody>
      <DialogFooter>
        {view.yours ? (
          <>
            <DialogClose>Close</DialogClose>
            <Button
              disabled={busy}
              onClick={() => {
                decide("decline");
              }}
              variant="outline"
            >
              Withdraw
            </Button>
          </>
        ) : (
          <>
            <Button
              disabled={busy}
              onClick={() => {
                decide("decline");
              }}
              variant="outline"
            >
              Decline
            </Button>
            <Button
              disabled={busy}
              onClick={() => {
                decide("approve");
              }}
            >
              Approve
            </Button>
          </>
        )}
      </DialogFooter>
    </DialogContent>
  );
};

/**
 * A change that waits for a second staff member, as a row: what it is,
 * who asked and who it waits for, and Review, which opens the dialog.
 * The dialog closes on a decision; a refusal shows under the row.
 */
export const ApprovalRow = ({ view }: { view: ApprovalView }) => {
  const router = useRouter();
  const { busy, failure, run } = useRolloutAction();
  const [open, setOpen] = useState(false);
  const now = new Date();
  const decide = (decision: "approve" | "decline") => {
    setOpen(false);
    void run(
      async () =>
        await thenRefresh(
          async () =>
            await (
              decision === "approve" ? approveRequestFn : declineRequestFn
            )({
              // The request this dialog shows: one changed since is refused.
              data: { requestId: view.id, subject: view.subject },
            }),
          async () => {
            await router.invalidate({ sync: true });
          }
        )
    );
  };
  return (
    <div {...stylex.props(styles.part)}>
      <Item size="sm" variant="outline">
        <ItemContent>
          <ItemTitle>
            {askedWords(view.asked, view.organization ?? "")}
          </ItemTitle>
          <ItemDescription>{waitsWords(view, now)}</ItemDescription>
        </ItemContent>
        <ItemActions>
          <Dialog onOpenChange={setOpen} open={open}>
            <DialogTrigger asChild>
              <Button
                disabled={busy}
                size="sm"
                variant={view.yours ? "outline" : "default"}
              >
                Review
              </Button>
            </DialogTrigger>
            <ApprovalDialog busy={busy} decide={decide} view={view} />
          </Dialog>
        </ItemActions>
      </Item>
      <Failure failure={failure} />
    </div>
  );
};
