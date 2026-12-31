import type {
  TeammatesApi,
  Card as DraftCard,
  Request as OwnRequest,
} from "@grasp-os/shared/teammates";
import type { TeammateDraftItem } from "@grasp-os/shared/waiting";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";

import { formatSince } from "../format.ts";
import { isGoing } from "./message.ts";

// How a piece of a teammate's work stands, in a word or two, the same in
// its conversation, on the first page, in the sidebar and on Home.

/** A piece of work as its teammate's list has it. */
export type Thread = Awaited<
  ReturnType<TeammatesApi["threads"]>
>["items"][number];
/** One as it waits on whoever checks it. */
export type WaitingDraft = TeammateDraftItem["draft"];

export type Stands = Pick<DraftCard, "delivery" | "failure" | "state"> &
  Pick<Thread, "asks">;

/** The badge a piece of work wears. */
export const useStands = () => {
  const { t } = useLingui();
  return ({ state, failure, delivery, asks = 0 }: Stands) => {
    if (delivery?.state === "sent") {
      return { words: t`Sent`, variant: "success" } as const;
    }
    if (isGoing({ delivery })) {
      return { words: t`Sending…`, variant: "info" } as const;
    }
    if (delivery?.state === "unknown") {
      return {
        words: t`Check if sent`,
        variant: "warning",
      } as const;
    }
    if (delivery?.state === "refused") {
      return { words: t`Not sent`, variant: "destructive" } as const;
    }
    if (state === "writing") {
      return { words: t`Writing…`, variant: "info" } as const;
    }
    if (state === "done") {
      return { words: t`Done`, variant: "success" } as const;
    }
    if (state === "dismissed") {
      return {
        words: t({ message: "Dismissed", context: "a draft nobody will use" }),
        variant: "default",
      } as const;
    }
    if (failure === "prices") {
      return { words: t`Price missing`, variant: "warning" } as const;
    }
    if (failure !== null) {
      return { words: t`Not written`, variant: "destructive" } as const;
    }
    return {
      words:
        asks > 0
          ? plural(asks, {
              one: "Needs # thing",
              other: "Needs # things",
            })
          : t`To check`,
      variant: "warning",
    } as const;
  };
};

/** How a request of one's own stands, as whoever asked sees it. */
export const useRequestStands = () => {
  const { t } = useLingui();
  return ({ state, name, checker }: OwnRequest): string => {
    const who = checker?.name;
    return {
      writing: t`${name} is writing`,
      checking:
        who === undefined ? t`Waiting for an owner` : t`${who} checks it`,
      done: t`Done`,
      dismissed: t`Not used`,
      failed:
        who === undefined ? t`Not written` : t`Not written, ${who} sees it`,
    }[state];
  };
};

/**
 * Who already copied it, so two people never answer the same customer.
 * Copied is all that is known: whether it was sent, nobody here can say.
 */
export const useCopied = () => {
  const { t } = useLingui();
  return (
    { copied }: Pick<Thread, "copied">,
    you: string,
    now: Date
  ): string | undefined => {
    if (copied === null) {
      return undefined;
    }
    const { by, at, edited } = copied;
    const { name } = by;
    const when = formatSince(at, now);
    if (by.userId === you) {
      return edited
        ? t`You copied an edited version, ${when}`
        : t`You copied this, ${when}`;
    }
    return edited
      ? t`${name} copied an edited version, ${when}`
      : t`${name} copied this, ${when}`;
  };
};

/** Who asked for it, as whoever reads it would say it. */
export const useWhoAsked = () => {
  const { t } = useLingui();
  return (
    { requester, workflow }: Pick<DraftCard, "requester" | "workflow">,
    you: string
  ): string => {
    const byWorkflow = workflow !== undefined;
    if (requester === null) {
      return byWorkflow ? t`A workflow asked` : t`Asked by someone who left`;
    }
    const { userId, name } = requester;
    if (userId === you) {
      return byWorkflow ? t`A workflow asked on your behalf` : t`You asked`;
    }
    return byWorkflow
      ? t`A workflow asked on behalf of ${name}`
      : t`Asked by ${name}`;
  };
};

/** Why a draft's text isn't there to read; undefined while it may be. */
export const useNoText = ({
  reasons,
}: Pick<DraftCard, "reasons">): string | undefined => {
  const { t } = useLingui();
  if (reasons.includes("erased")) {
    return t`This text was removed, as what it was written from isn’t available any more.`;
  }
  return reasons.includes("withdrawn")
    ? t`This text isn’t shown to you, as you can’t read what it was written from now.`
    : undefined;
};
