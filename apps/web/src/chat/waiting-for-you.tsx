import { moreOf, waitingOf } from "@grasp-os/shared/chat";
import type { ChatWaits } from "@grasp-os/shared/chat";
import { useState } from "react";

import { useAnswersPause } from "../answer-pause.tsx";
import { ChatApprovals } from "./approvals.tsx";
import { ConnectionRequests } from "./connection-requests.tsx";
import { PackageRequests } from "./package-requests.tsx";
import type { SourceName } from "./sources.tsx";
import { WaitingMore } from "./waiting-more.tsx";

// What waits on the person under the chat's last answer: the calls held
// for their OK, on one card each (approvals.tsx), then the connections and
// the packages the agent asked for, each a card with its answers, one
// under the other. A held call that is decided changes in place. A
// connection or packages answered take their card away, and every card
// under it moves up into its place: so after each, each time those lists
// change as core sends them, and each time a held call's card changes shape, every
// answer holds for a moment (answer-pause.tsx), as the Inbox's next item
// does.
// The second press of a double click, meant for the card answered, never
// grants a connection or approves packages the person never read.

export const WaitingForYou = ({
  chatId,
  waits,
  running,
  sourceNames,
  onConfirmed,
  onApproved,
}: {
  chatId: string;
  /** What waits for the person, as core sends it; none before. */
  waits: ChatWaits | undefined;
  /** Whether the chat's turn runs. */
  running: boolean;
  /** The chat's connections by ID, as its page names them. */
  sourceNames: ReadonlyMap<string, SourceName>;
  /** Told each time a held App write's confirmation went through. */
  onConfirmed: () => void;
  /** Told once packages are approved. */
  onApproved: () => void;
}) => {
  const pause = useAnswersPause();
  const connections = waits && waitingOf(waits, "connection");
  const packages = waits && waitingOf(waits, "packages");
  // A list that reads otherwise holds every answer from the render that draws it.
  const listed =
    waits === undefined ? undefined : JSON.stringify([connections, packages]);
  const [drawn, setDrawn] = useState(listed);
  if (listed !== drawn) {
    setDrawn(listed);
    if (drawn !== undefined) {
      pause.hold();
    }
  }
  return (
    <>
      <ChatApprovals
        chatId={chatId}
        onConfirmed={onConfirmed}
        pause={pause}
        running={running}
        sourceNames={sourceNames}
        waits={waits}
      />
      <ConnectionRequests
        chatId={chatId}
        pause={pause}
        requests={connections}
      />
      <WaitingMore more={moreOf(waits, "connection")} />
      <PackageRequests
        onApproved={onApproved}
        pause={pause}
        requests={packages}
      />
      <WaitingMore more={moreOf(waits, "packages")} />
    </>
  );
};
