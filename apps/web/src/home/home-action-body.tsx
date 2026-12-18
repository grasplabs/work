import type {
  HeldStartItem,
  PermissionRequestItem,
} from "@grasp-os/shared/waiting";
import { useLingui } from "@lingui/react/macro";

import { triggerStartOf } from "../activity/pending.tsx";
import { formatTime, personName } from "../directory.ts";
import type { Directory } from "../directory.ts";
import { formatDateTime } from "../format.ts";
import { JsonBlock } from "../inbox/json-block.tsx";
import { RequestDetails } from "../inbox/request-details.tsx";
import { HomeAnswers } from "./home-answers.tsx";
import type { CardAct } from "./home-card.tsx";
import { HeldWriteBody } from "./home-held-write-body.tsx";
import type { HomeItem } from "./home-items.ts";
import { TeammateProposalBody } from "./home-teammate-body.tsx";
import { ReasonWithDetails, useYesNo } from "./home-yes-no.tsx";

// The body of something to approve: a held write (home-held-write-body.tsx),
// a start an agent asked for, or a permission. Each yes names exactly what
// was shown (the input's hash, the args' hash, the version reviewed). A
// verdict acts outside Grasp: it is never undone here.

/** A start of a workflow an agent asked for, with exactly the input shown. */
const HeldStartBody = ({
  act,
  item,
  subject,
}: {
  act: CardAct;
  item: HomeItem;
  subject: HeldStartItem;
}) => {
  const { t } = useLingui();
  const { start } = subject;
  const answers = useYesNo(act, item, {
    yes: {
      kind: "heldStart",
      id: start.id,
      verdict: "confirm",
      argsHash: start.argsHash,
    },
    no: { kind: "heldStart", id: start.id, verdict: "decline" },
    yesLabel: t`Start it`,
  });
  const endsAt = formatDateTime(start.expiresAt);
  return (
    <>
      <ReasonWithDetails why={t`Declined on its own at ${endsAt}.`}>
        <JsonBlock title={t`What it starts with`} value={start.args} />
      </ReasonWithDetails>
      <HomeAnswers act={act} answers={answers} />
    </>
  );
};

/**
 * A permission request: granted for the version of its App that was
 * reviewed, as core listed it. A trigger's ask to start its workflow says
 * "Allow"; any other "Grant it".
 */
const RequestBody = ({
  act,
  item,
  subject,
  directory,
}: {
  act: CardAct;
  item: HomeItem;
  subject: PermissionRequestItem;
  directory: Directory;
}) => {
  const { t } = useLingui();
  const { request } = subject;
  const answers = useYesNo(act, item, {
    yes: {
      kind: "permissionRequest",
      id: request.id,
      verdict: "grant",
      reviewed: { version: subject.reviewedVersion },
    },
    no: { kind: "permissionRequest", id: request.id, verdict: "reject" },
    yesLabel:
      triggerStartOf(request) === undefined
        ? t`Grant it`
        : t({ message: "Allow", context: "let a workflow's trigger start it" }),
  });
  const requester = personName(directory, request.requestedBy);
  const date = formatTime(request.requestedAt);
  return (
    <>
      <ReasonWithDetails why={t`Asked by ${requester} on ${date}`}>
        <RequestDetails directory={directory} request={request} />
      </ReasonWithDetails>
      <HomeAnswers act={act} answers={answers} />
    </>
  );
};

/** The body of something to approve, by its kind. */
export const HomeActionBody = ({
  act,
  item,
  directory,
}: {
  act: CardAct;
  item: HomeItem;
  directory: Directory;
}) => {
  const { subject } = item;
  if (subject.kind === "heldWrite") {
    return <HeldWriteBody act={act} item={item} subject={subject} />;
  }
  if (subject.kind === "heldStart") {
    return <HeldStartBody act={act} item={item} subject={subject} />;
  }
  if (subject.kind === "permissionRequest") {
    return (
      <RequestBody
        act={act}
        directory={directory}
        item={item}
        subject={subject}
      />
    );
  }
  if (subject.kind === "teammateProposal") {
    return <TeammateProposalBody act={act} item={item} subject={subject} />;
  }
  return null;
};
