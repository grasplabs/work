import { waitingOf } from "@grasp-os/shared/chat";
import type { ChatWaits } from "@grasp-os/shared/chat";
import { useState } from "react";
import type { ReactNode } from "react";

import { useAnswersPause } from "../answer-pause.tsx";
import { failureText } from "../error-words.ts";
import { useApprovals } from "./approvals.tsx";
import { ConnectionRequests } from "./connection-requests.tsx";
import { FailureLine } from "./failure-line.tsx";
import { PackageRequests } from "./package-requests.tsx";
import { RoutineRequest } from "./routine-request.tsx";
import type { SourceName } from "./sources.tsx";
import { WebSearchRequest } from "./web-search-request.tsx";

// What waits on the person under the chat's last answer: the calls held
// for their OK, and the workflow starts, on one card each (approvals.tsx), then the connections and
// the packages the agent asked for, each a card with its answers, one
// under the other. A held call that is decided changes in place. A
// connection or packages answered take their card away, and every card
// under it moves up into its place: so after each, each time those lists
// change as core sends them, and each time a held call's card changes shape, every
// answer holds for a moment (answer-pause.tsx), as the Inbox's next item
// does.
// The second press of a double click, meant for the card answered, never
// grants a connection or approves packages the person never read. A hook,
// called where the chat is (chat-body.tsx): what the person pressed, and
// what core is still carrying out, stay there wherever the thread draws
// the cards (in its last answer, or after it).

export const useWaitingForYou = ({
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
}): ReactNode => {
  const pause = useAnswersPause();
  const approvals = useApprovals({
    chatId,
    waits,
    running,
    sourceNames,
    pause,
    onConfirmed,
  });
  const searches = waits && waitingOf(waits, "webSearch");
  const routines = waits && waitingOf(waits, "routine");
  const connections = waits && waitingOf(waits, "connection");
  const packages = waits && waitingOf(waits, "packages");
  // What reads otherwise holds every answer from the render that draws it:
  // a list core sends, or the held calls' cards (a press, how core took it).
  const listed =
    waits === undefined
      ? undefined
      : JSON.stringify([
          approvals.shape,
          connections,
          packages,
          searches,
          routines,
        ]);
  const [drawn, setDrawn] = useState(listed);
  if (listed !== drawn) {
    setDrawn(listed);
    if (drawn !== undefined) {
      pause.hold();
    }
  }
  return (
    <>
      {approvals.view}
      {searches &&
        ("refused" in searches ? (
          <FailureLine>{failureText(searches.refused, "own")}</FailureLine>
        ) : (
          searches.found.map((search) => (
            <WebSearchRequest
              key={search.id}
              search={search}
              chatId={chatId}
              pause={pause}
            />
          ))
        ))}
      {routines &&
        ("refused" in routines ? (
          <FailureLine>{failureText(routines.refused, "own")}</FailureLine>
        ) : (
          routines.found.map((ask) => (
            <RoutineRequest
              ask={ask}
              chatId={chatId}
              key={ask.id}
              pause={pause}
            />
          ))
        ))}
      <ConnectionRequests
        chatId={chatId}
        pause={pause}
        requests={connections}
        sourceNames={sourceNames}
      />
      <PackageRequests
        onApproved={onApproved}
        pause={pause}
        requests={packages}
      />
    </>
  );
};
