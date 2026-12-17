import { useLingui } from "@lingui/react/macro";

import type { Fact } from "../chat/approval-parts.tsx";
import { Facts } from "../chat/approval-parts.tsx";
import { People } from "../chat/draft-people.tsx";
import type { MailItem, MailReply } from "./home-mail-stack.ts";

// Home replies stay on the original thread. Only the body can change.
export const DraftFields = ({
  item,
  reply,
}: {
  item: MailItem;
  reply: MailReply;
}) => {
  const { t } = useLingui();
  const recipients = reply.prepared?.recipients;
  if (!recipients) {
    return null;
  }
  const account = item.source?.account;
  const people = [
    {
      id: "to",
      label: t({ message: "To", context: "an email's field" }),
      addresses: recipients.to,
    },
    {
      id: "cc",
      label: t({ message: "Cc", context: "an email's field" }),
      addresses: recipients.cc,
    },
    {
      id: "bcc",
      label: t({ message: "Bcc", context: "an email's field" }),
      addresses: recipients.bcc,
    },
  ];
  const facts: Fact[] = people
    .filter(({ addresses }) => addresses.length > 0)
    .map(({ id, label, addresses }) => ({
      id,
      label,
      value: <People people={addresses} editor={undefined} />,
    }));
  if (account !== null && account !== undefined) {
    facts.push({
      id: "from",
      label: t({ message: "From", context: "an email's field" }),
      value: account,
    });
  }
  return <Facts compact items={facts} />;
};
