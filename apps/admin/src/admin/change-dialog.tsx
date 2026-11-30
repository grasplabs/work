/**
 * The confirmation before a change to what Stable's organizations run
 * (src/rollout/change.ts): it reads what the change does when it opens
 * (`previewChangeFn`) and says, in order, what should make staff stop
 * (first, the one thing not to miss), what it does to whom, and what is in
 * the release compared with what runs now, its first few changes. Cancel,
 * or the change itself, under a quiet line that it's recorded and alerted.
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
} from "@grasp-os/ui/components/dialog";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { Link as RouterLink } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import type { Arrival } from "../rollout/arrival.ts";
import type { Caution, ChangePreview } from "../rollout/change-preview.ts";
import { changeSchema } from "../rollout/change.ts";
import type { Change } from "../rollout/change.ts";
import { channelWords } from "../rollout/channel-words.ts";
import { previewChangeFn } from "../rollout/functions.ts";
import { ReleaseChangesList } from "./release-changes.tsx";
import { arrivalWords } from "./rollout-words.ts";
import { plural } from "./words.ts";

const styles = stylex.create({
  part: { display: "flex", flexDirection: "column", gap: space["1"] },
});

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

/** The organization `preview` is about, by name. */
const nameOf = (preview: ChangePreview): string =>
  preview.organization ?? "the organization";

/**
 * What `preview` does, as a question and as its button: "Move Stable
 * from 26.11.39 to 26.11.40?" and "Move Stable", "Pin Acme to 26.11.38?"
 * and "Pin Acme", "Move Acme from Beta to Stable?" and "Move Acme".
 */
export const changeWords = (
  preview: ChangePreview
): { title: string; action: string } => {
  const { change } = preview;
  const name = nameOf(preview);
  if (change.action === "channel.promote") {
    const channel = channelWords[change.channel];
    return {
      title:
        preview.fromReleaseId === null
          ? `Put ${channel} on ${change.releaseId}?`
          : `Move ${channel} from ${preview.fromReleaseId} to ${change.releaseId}?`,
      action: `Move ${channel}`,
    };
  }
  if (change.action === "client.pin") {
    return change.releaseId === null
      ? { title: `Unpin ${name}?`, action: `Unpin ${name}` }
      : {
          title: `Pin ${name} to ${change.releaseId}?`,
          action: `Pin ${name}`,
        };
  }
  return {
    title: `Move ${name} from ${channelWords[preview.channel]} to ${channelWords[change.channel]}?`,
    action: `Move ${name}`,
  };
};

/** How long a move of a channel likely takes if made now, in a sentence; empty when nobody waits in line. */
const howLongWords = (
  all: Arrival | null,
  windows: number,
  now: Date
): string => {
  if (all === null) {
    return "";
  }
  if (all.kind === "late" || (all.kind === "unknown" && all.why === "late")) {
    return "How long that takes is unknown while a deploy runs late.";
  }
  if (all.kind === "unknown") {
    return all.why === "unmeasured"
      ? "How long that takes is unknown until a few deploys have been timed."
      : "How long that takes is unknown.";
  }
  const who = windows === 0 ? "all of them" : "those not waiting for a window";
  return `Made now, ${who} likely have it ${arrivalWords(all, now)}.`;
};

/** What `preview` does to whom, in a sentence or two. */
export const doesWords = (preview: ChangePreview): string => {
  const { change, reach, releaseId } = preview;
  const name = nameOf(preview);
  if (change.action === "channel.promote") {
    const channel = channelWords[change.channel];
    if (reach === 0) {
      return `No organization follows ${channel} now: nothing is deployed until one does.`;
    }
    const { estimate } = preview;
    const windows = estimate?.windows ?? 0;
    return [
      `${reach} ${plural(reach, "organization", "organizations")} on ${channel} ${reach === 1 ? "gets" : "get"} ${change.releaseId}, a few at a time: one first, then more as each one succeeds.`,
      estimate === null
        ? ""
        : howLongWords(estimate.all, windows, estimate.readAt),
      windows === 0
        ? ""
        : `${windows} ${plural(windows, "waits for its", "wait for their")} maintenance window and ${plural(windows, "gets", "get")} it once it opens.`,
      "Organizations pinned to a release stay where they are.",
    ]
      .filter((sentence) => sentence !== "")
      .join(" ");
  }
  if (change.action === "client.pin") {
    return change.releaseId === null
      ? `${name} follows ${channelWords[preview.channel]} again${releaseId === null ? "" : ` and gets ${releaseId}`}.`
      : `${name} gets ${change.releaseId} and stays on it: new releases skip it until someone unpins it.`;
  }
  const to = channelWords[change.channel];
  if (preview.pinnedReleaseId !== null) {
    return `${name} follows ${to} from now on, and stays pinned to ${preview.pinnedReleaseId}: it takes ${to}'s release once someone unpins it.`;
  }
  return `${name} follows ${to} from now on${releaseId === null ? "" : `, and gets ${to}'s ${releaseId} now`}.`;
};

/** A fact that should make staff stop, in a sentence. */
const cautionWords = (
  caution: Caution,
  preview: ChangePreview,
  now: Date
): string => {
  const release = preview.releaseId ?? "It";
  if (caution.kind === "goes_back") {
    return "This goes back to an older release than the one that runs now.";
  }
  if (caution.kind === "not_on_beta") {
    return `${release} never reached Beta: no organization there ran it first.`;
  }
  if (caution.kind === "fresh_on_beta") {
    return `${release} reached Beta only ${agoWords(caution.since, now)} ago.`;
  }
  return caution.halted
    ? `Its rollout on Beta halted after ${caution.failed} ${plural(caution.failed, "organization", "organizations")} failed.`
    : `${caution.failed} ${plural(caution.failed, "organization", "organizations")} failed on it on Beta.`;
};

/** What `preview`'s changes are compared with: "26.11.39, which Stable runs now". */
const comparedWith = (preview: ChangePreview): string => {
  const who =
    preview.change.action === "channel.promote"
      ? channelWords[preview.change.channel]
      : nameOf(preview);
  return preview.fromReleaseId === null
    ? "what it runs now"
    : `${preview.fromReleaseId}, which ${who} runs now`;
};

/** How many changes the dialog lists before "and N more": buttons and warning stay in view. */
const changesShown = 5;

/** The dialog's body once `preview` is read: what should make staff stop, what it does, and what's in it. */
const PreviewBody = ({ preview }: { preview: ChangePreview }) => {
  const now = new Date();
  return (
    <DialogBody>
      {preview.cautions.length === 0 ? null : (
        <Alert variant="warning">
          <AlertTitle>Before you go ahead</AlertTitle>
          <AlertDescription>
            {preview.cautions
              .map((caution) => cautionWords(caution, preview, now))
              .join(" ")}
          </AlertDescription>
        </Alert>
      )}
      <div {...stylex.props(styles.part)}>
        <Text size="sm" weight="medium">
          What it does
        </Text>
        <Text size="sm">{doesWords(preview)}</Text>
      </div>
      {preview.releaseId === null || preview.changes === null ? null : (
        <div {...stylex.props(styles.part)}>
          <Text size="sm" weight="medium">
            What’s in it
          </Text>
          <ReleaseChangesList
            changes={preview.changes}
            comparedWith={comparedWith(preview)}
            limit={changesShown}
          />
          <Text size="sm">
            <Link asChild>
              <RouterLink
                params={{ releaseId: preview.releaseId }}
                to="/platform/releases/$releaseId"
              >
                {`See everything in ${preview.releaseId}`}
              </RouterLink>
            </Link>
          </Text>
        </div>
      )}
      {/* True, but not what staff need first: quiet, just above the buttons. */}
      <DialogDescription>
        Recorded with your name, and told to Grasp’s alert channels.
      </DialogDescription>
    </DialogBody>
  );
};

/**
 * The confirmation of `change` while it's set (null closes it): it reads
 * what the change does, then offers Cancel and the change, which calls
 * `onConfirm` with what it showed. `onClose` when staff cancel.
 */
export const ChangeDialog = ({
  change,
  onConfirm,
  onClose,
}: {
  change: Change | null;
  onConfirm: (preview: ChangePreview) => void;
  onClose: () => void;
}) => {
  // The change's text: a page may build the same change anew each render.
  const asked = change === null ? null : JSON.stringify(change);
  // Each opening, and each Try again, reads afresh: what was read belongs
  // to the reading it came from, never shown, nor confirmed, in a later one.
  const [opening, setOpening] = useState({ asked, id: 0 });
  if (opening.asked !== asked) {
    setOpening({ asked, id: opening.id + 1 });
  }
  const [attempt, setAttempt] = useState(0);
  const reading = `${String(opening.id)}:${String(attempt)}`;
  const [read, setRead] = useState<{
    reading: string;
    outcome: "read" | "failed";
    preview: ChangePreview | null;
  } | null>(null);
  useEffect(() => {
    let current = true;
    const readIt = async (text: string) => {
      try {
        const preview = await previewChangeFn({
          data: changeSchema.parse(JSON.parse(text)),
        });
        if (current) {
          setRead({ reading, outcome: "read", preview });
        }
      } catch {
        if (current) {
          setRead({ reading, outcome: "failed", preview: null });
        }
      }
    };
    if (asked !== null) {
      void readIt(asked);
    }
    return () => {
      current = false;
    };
  }, [asked, reading]);
  const settled = read !== null && read.reading === reading ? read : null;
  const preview = settled?.preview ?? null;
  const failed = settled?.outcome === "failed";
  const words = preview === null ? null : changeWords(preview);
  let title = words?.title ?? "Reading what it changes…";
  if (failed) {
    title = "What it changes couldn’t be read";
  } else if (settled !== null && preview === null) {
    title = "There’s no such organization any more.";
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open={change !== null}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {preview === null ? null : <PreviewBody preview={preview} />}
        {failed ? (
          <DialogBody>
            <Text size="sm">
              Reading it failed just now. Nothing has changed.
            </Text>
            <div>
              <Button
                onClick={() => {
                  setAttempt(attempt + 1);
                }}
                size="sm"
                variant="outline"
              >
                Try again
              </Button>
            </div>
          </DialogBody>
        ) : null}
        <DialogFooter>
          <DialogClose>Cancel</DialogClose>
          <Button
            disabled={preview === null}
            onClick={() => {
              if (preview !== null) {
                onConfirm(preview);
              }
            }}
          >
            {words?.action ?? "Go ahead"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
