import type { Card } from "@grasp-os/shared/teammates";

// What a draft says as it stands in core: as its reviewer last approved or
// copied it, which an undo and a refusal leave as it was, else as it was
// written.

/** The words the person writes in, and what goes under them and isn't written in (`fixed`: prices, times). */
export interface Message {
  subject: string;
  text: string;
  fixed: string;
}

export const messageIn = ({
  subject,
  body,
  block,
  edit,
}: Pick<Card, "block" | "body" | "edit" | "subject">): Message => {
  if (edit === undefined) {
    return { subject, text: body ?? "", fixed: block };
  }
  // Approved or copied, the two are one text: apart again, so that copying it adds nothing twice.
  const under = `\n\n${block}`;
  return block !== "" && edit.text.endsWith(under)
    ? {
        subject: edit.subject,
        text: edit.text.slice(0, -under.length),
        fixed: block,
      }
    : { subject: edit.subject, text: edit.text, fixed: "" };
};

/** All of it, as whoever gets it reads it. */
export const wholeOf = ({ text, fixed }: Pick<Message, "fixed" | "text">) =>
  [text, fixed].filter((part) => part !== "").join("\n\n");

/** Whether a reply is on its way out: approved, and not known yet how that went. */
export const isGoing = ({ delivery }: Pick<Card, "delivery">): boolean =>
  delivery?.state === "queued" || delivery?.state === "sending";

/** Whether it is the person's turn: written, and not on its way out. */
export const isReady = (
  draft: Pick<Card, "delivery"> & { state: string }
): boolean => draft.state === "review" && !isGoing(draft);

/** Whether nothing else may be done with one that waits: it goes out, or may have. */
export const isLocked = ({ delivery }: Pick<Card, "delivery">): boolean =>
  delivery !== undefined && delivery.state !== "refused";
