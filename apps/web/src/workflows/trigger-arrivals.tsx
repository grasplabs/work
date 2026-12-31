import type {
  ArrivalRefusal,
  TriggerArrival,
} from "@grasp-os/shared/workflow-triggers";
import { arrivalsListed } from "@grasp-os/shared/workflow-triggers";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { useHeldCoreRead } from "../apps/use-core-read.ts";
import { ErrorText } from "../errors/error-text.tsx";
import { formatDateTime } from "../format.ts";
import { LoadingLines } from "../frame/page-states.tsx";

// What came in at an email trigger's address lately, under it in Start
// (workflow-triggers.tsx): when, and whether it started a run, or why not
// where core recorded that. Read only as someone opens it, each time anew
// (`workflowResources.triggers.arrivals`), for whoever builds the workflow
// now, and the organization's admins. Core records no email that was returned to its sender, and
// nothing of who sent one or what it said.

const styles = stylex.create({
  list: {
    display: "grid",
    rowGap: space["2"],
    margin: 0,
    paddingInline: 0,
    paddingBlockStart: space["2"],
    listStyle: "none",
  },
  // A time over what came of it, however narrow the panel is.
  row: { display: "grid", justifyItems: "start" },
  // A read that failed and its way to try again, on one line.
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    paddingBlockStart: space["2"],
  },
  said: { paddingBlockStart: space["2"] },
});

/** Why an email started nothing, as core recorded it. */
const refusalWords: Readonly<Record<ArrivalRefusal, MessageDescriptor>> = {
  automatic: msg`Didn't start a run: it was an automatic message.`,
  own_inbox: msg`Didn't start a run: it came from your company's own Grasp inbox.`,
  loop: msg`Didn't start a run: a workflow sent it, and this could go on without end.`,
  paused: msg`Didn't start a run: the workflow was paused.`,
  input: msg`Didn't start a run: it didn't give what the workflow needs.`,
  not_allowed: msg`Didn't start a run: access or approval was missing.`,
  attachments: msg`Didn't start a run: it had too many attachments, or no room was left for them.`,
};

/** What came of an email, as core recorded it: no reason where it has none. */
const arrivalWords = (arrival: TriggerArrival): MessageDescriptor => {
  switch (arrival.outcome) {
    case "started": {
      return msg`Started a run`;
    }
    case "waiting": {
      return arrival.reason === null
        ? msg`Waiting: too many emails came in this hour. Grasp tries it again.`
        : msg`Waiting: the workflow can't start a run now. An approval or a setting may be missing, or too many runs haven't finished. Grasp tries it again.`;
    }
    case "dropped": {
      return arrival.reason === null
        ? msg`Didn't start a run: it waited a day because too many emails came in.`
        : msg`Didn't start a run: it waited a day, and the workflow still couldn't start one. An approval or a setting may be missing, or too many runs haven't finished.`;
    }
    case "refused": {
      return arrival.reason === null
        ? msg`Didn't start a run.`
        : refusalWords[arrival.reason];
    }
    default: {
      return arrival satisfies never;
    }
  }
};

const { days } = arrivalsListed;

/** The emails, newest first as core lists them. */
const Arrivals = ({ trigger }: { trigger: string }) => {
  const { t } = useLingui();
  const { loaded, again } = useHeldCoreRead(
    trigger,
    async (session) =>
      await session.workflowResources.triggers.arrivals(trigger)
  );
  if (loaded === undefined) {
    return <LoadingLines lines={2} />;
  }
  if (loaded.state !== "ready") {
    return (
      <span {...stylex.props(styles.line)}>
        <ErrorText>{t`Grasp couldn't read the recent emails just now.`}</ErrorText>
        <Button onClick={again} size="xs" variant="outline">
          {t`Try again`}
        </Button>
      </span>
    );
  }
  if (loaded.data.length === 0) {
    return (
      <div {...stylex.props(styles.said)}>
        <Text color="muted" size="sm">
          {t`${plural(days, {
            one: "Nothing recorded in the last day. Emails returned to their sender aren't shown.",
            other:
              "Nothing recorded in the last # days. Emails returned to their sender aren't shown.",
          })}`}
        </Text>
      </div>
    );
  }
  return (
    <ul {...stylex.props(styles.list)}>
      {loaded.data.map((arrival, index) => (
        <li
          key={`${arrival.at}/${String(index)}`}
          {...stylex.props(styles.row)}
        >
          <Text as="span" color="muted" size="sm">
            <time dateTime={arrival.at}>{formatDateTime(arrival.at)}</time>
          </Text>
          <Text as="span" size="sm">
            {t(arrivalWords(arrival))}
          </Text>
        </li>
      ))}
    </ul>
  );
};

/** What came in at trigger `trigger`'s address lately, folded away until someone wants it. */
export const RecentEmails = ({ trigger }: { trigger: string }) => {
  const { t } = useLingui();
  const [open, setOpen] = useState(false);
  return (
    <Collapsible fitContent onOpenChange={setOpen} open={open} variant="plain">
      <CollapsibleTrigger>{t`Recent emails`}</CollapsibleTrigger>
      <CollapsibleContent>
        {open ? <Arrivals trigger={trigger} /> : null}
      </CollapsibleContent>
    </Collapsible>
  );
};
