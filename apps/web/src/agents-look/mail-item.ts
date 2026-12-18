import { connectionIdSchema } from "@grasp-os/shared/ids";

import type { MailItem } from "../home/home-mail-stack.ts";
import type { Draft } from "./teammates.ts";

// A teammate's draft as Home lists a mail, so Home's own parts draw it.

const mailbox = connectionIdSchema.parse("connection-teammate-mail");

export const mailItemOf = ({ id, digest, mail, why }: Draft): MailItem => {
  const { address, at, from, subject, text } = mail;
  const source = { id: "gmail", name: "Gmail", logo: null, account: address };
  return {
    id,
    subject: {
      kind: "brief",
      id,
      at,
      urgent: false,
      waitsOn: { type: "person", userId: "you" },
      verdicts: [],
      prepared: null,
      state: digest,
      sending: "on",
      source,
      entry: {
        kind: "reply",
        key: `mail:${mailbox}/${id}`,
        card: "needs_reply",
        priority: 2,
        consultSkills: [],
        skills: "",
        needsCalendar: false,
        declineSuitable: false,
        thread: id,
        latestAt: at,
        snippet: text,
        version: 1,
        bodyLength: text.length,
        people: [address],
        related: [],
        dismissLabel: null,
        text: subject,
        at,
        from: from === "" ? "A customer" : from,
        subject,
        summary: why,
        mailUrl: null,
        messages: 1,
        cites: [{ key: `sync:${mailbox}/1/${id}`, connectionId: mailbox }],
      },
    },
    body: "brief",
    title: subject,
    context: "",
    at,
    urgent: false,
    source,
    target: undefined,
    dismissible: true,
    state: undefined,
  };
};
