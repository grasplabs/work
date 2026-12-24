import type { ChatWaitsPart } from "@grasp-os/shared/chat";
import {
  Collapsible,
  CollapsibleContent,
} from "@grasp-os/ui/components/collapsible";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import type { AnswersPause } from "../answer-pause.tsx";
import { failureText } from "../error-words.ts";
import { DraftHead } from "./call-head.tsx";
import { CardShell } from "./chat-card.tsx";
import { FailureLine } from "./failure-line.tsx";

const styles = stylex.create({
  list: { display: "grid", gap: space["2"] },
  body: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["3"],
    padding: space["4"],
    containerType: "inline-size",
  },
});

export const RequestCard = ({
  label,
  mark,
  lead,
  rest,
  warning = false,
  defaultOpen = false,
  children,
}: {
  label: string;
  mark: ReactNode;
  lead: string;
  rest?: string | undefined;
  warning?: boolean;
  defaultOpen?: boolean;
  children: ReactNode;
}) => {
  const [open, setOpen] = useState(warning || defaultOpen);
  return (
    <CardShell draft label={label}>
      <Collapsible open={open} onOpenChange={setOpen}>
        <DraftHead
          open={open}
          mark={mark}
          lead={lead}
          rest={rest}
          warning={warning}
        />
        <CollapsibleContent>
          <div {...stylex.props(styles.body)}>{children}</div>
        </CollapsibleContent>
      </Collapsible>
    </CardShell>
  );
};

/** What names each of `requests` in their list: requests for the same account or App by their place too. */
const useRequestNames = () => {
  const { t } = useLingui();
  return <T,>(requests: readonly T[], nameOf: (request: T) => string) => {
    const total = requests.length;
    return requests.map((request, index) => {
      const what = nameOf(request);
      const place = index + 1;
      const name = requests.some(
        (other) => other !== request && nameOf(other) === what
      )
        ? t`${what}, ${place} of ${total}`
        : what;
      return { request, name };
    });
  };
};

/**
 * The chat's requests of one kind, each with its decision, as core sends
 * them; none before it has. One decided here goes at once, whether or not
 * core sends so, and each decision holds the chat's other answers
 * (`pause`).
 */
export const RequestList = <T extends { id: string }>({
  requests,
  label,
  nameOf,
  pause,
  children,
}: {
  requests: ChatWaitsPart<T[]> | undefined;
  /** What the list is called. */
  label: string;
  nameOf: (request: T) => string;
  /** The pause the chat's answers share (`WaitingForYou`). */
  pause: AnswersPause;
  /** One request's card; `onDecided` says whether core took the decision. */
  children: (
    request: T,
    name: string,
    onDecided: (taken: boolean) => void
  ) => ReactNode;
}) => {
  const named = useRequestNames();
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  if (requests !== undefined && "refused" in requests) {
    // The chat's own requests, read by its person alone.
    return <FailureLine>{failureText(requests.refused, "own")}</FailureLine>;
  }
  const shown = requests?.found.filter(({ id }) => !gone.has(id)) ?? [];
  if (shown.length === 0) {
    return null;
  }
  return (
    <section aria-label={label} {...stylex.props(styles.list)}>
      {named(shown, nameOf).map(({ request, name }) => (
        <Fragment key={request.id}>
          {children(request, name, (taken) => {
            pause.hold();
            if (taken) {
              // To the set as it is then: another may have gone meanwhile.
              setGone((before) => new Set([...before, request.id]));
            }
          })}
        </Fragment>
      ))}
    </section>
  );
};
