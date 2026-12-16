import { Badge } from "@grasp-os/ui/components/badge";
import {
  Collapsible,
  CollapsibleContent,
} from "@grasp-os/ui/components/collapsible";
import { Link } from "@grasp-os/ui/components/link";
import { Text } from "@grasp-os/ui/components/text";
import { focusRingText } from "@grasp-os/ui/lib/styles";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode, Ref } from "react";

import type { Fact } from "../chat/approval-parts.tsx";
import { Facts } from "../chat/approval-parts.tsx";
import { DraftHead } from "../chat/call-head.tsx";
import { People } from "../chat/draft-people.tsx";
import { formatList } from "../format.ts";
import { arrival } from "./collapsible-section.tsx";
import { cardStyles } from "./home-card-styles.ts";
import type { MailItem, MailReply } from "./home-mail-stack.ts";
import { HomeSourceMark } from "./home-source-badge.tsx";

const styles = stylex.create({
  frame: {
    backgroundColor: colors.card,
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: space["4"],
    minWidth: 0,
    overflow: "clip",
  },
  flash: {
    outlineStyle: "solid",
    outlineWidth: size.ringWidth,
    outlineColor: colors.ring,
  },
  rows: { padding: space["3"], gap: space["2"] },
  body: { paddingInline: space["4"], paddingBlock: space["3"], minWidth: 0 },
  context: { overflowWrap: "anywhere" },
});

export const DraftBundle = ({
  first,
  title,
  flash,
  children,
}: {
  first: Pick<MailItem, "id" | "source">;
  title: string;
  flash: boolean;
  children: ReactNode;
}) => (
  <li
    data-home-item={first.id}
    data-home-card-stage="open"
    {...stylex.props(cardStyles.slot, arrival.rise)}
  >
    <div {...stylex.props(cardStyles.slotInner)}>
      <section
        aria-label={title}
        {...stylex.props(styles.frame, flash && styles.flash)}
      >
        <div {...stylex.props(cardStyles.bar)}>
          <HomeSourceMark source={first.source} />
          <span tabIndex={-1} {...stylex.props(focusRingText)}>
            <Text as="span" size="lg">
              {title}
            </Text>
          </span>
        </div>
        <div {...stylex.props(cardStyles.under, cardStyles.parts, styles.rows)}>
          {children}
        </div>
      </section>
    </div>
  </li>
);

export interface Disclosure {
  open: boolean;
  onChange: (open: boolean) => void;
}

export const DraftRow = ({
  item,
  reply,
  disclosure,
  ref,
  children,
}: {
  item: MailItem;
  reply: MailReply;
  disclosure: Disclosure;
  ref: Ref<HTMLElement>;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const { entry } = item.subject;
  const urgent = t`Urgent`;
  const recipients = reply.prepared?.recipients;
  const to = recipients ? formatList(recipients.to) : item.title;
  const others = recipients ? recipients.cc.length + recipients.bcc.length : 0;
  return (
    <Collapsible
      asChild
      open={disclosure.open}
      onOpenChange={(open) => {
        disclosure.onChange(open);
      }}
    >
      <section
        ref={ref}
        data-home-draft={item.id}
        aria-label={item.title}
        {...stylex.props(styles.frame)}
      >
        <DraftHead
          lead={others === 0 ? to : t`${to} +${others}`}
          rest={entry.subject ?? item.title}
          mark={<HomeSourceMark source={item.source} />}
          open={disclosure.open}
          name={item.urgent ? urgent : undefined}
          end={
            item.urgent ? (
              <Badge asChild size="sm" variant="warning">
                <span aria-hidden="true">{urgent}</span>
              </Badge>
            ) : undefined
          }
        />
        <CollapsibleContent>
          <div {...stylex.props(styles.body)}>{children}</div>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
};

// Home replies stay on the original thread. Only the body can change.
export const DraftFields = ({
  item,
  reply,
}: {
  item: MailItem;
  reply: MailReply;
}) => {
  const { t } = useLingui();
  const { entry } = item.subject;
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
  if (entry.subject !== null) {
    facts.push({
      id: "subject",
      label: t({ message: "Subject", context: "an email's field" }),
      value: entry.subject,
    });
  }
  if (account !== null && account !== undefined) {
    facts.push({
      id: "from",
      label: t({ message: "From", context: "an email's field" }),
      value: account,
    });
  }
  return (
    <>
      <div {...stylex.props(styles.context)}>
        <Text size="sm" color="muted">
          {entry.mailUrl === null ? (
            item.title
          ) : (
            <Link external href={entry.mailUrl} variant="plain">
              {item.title}
            </Link>
          )}
        </Text>
      </div>
      {reply.prepared?.whyContext === null && entry.summary !== null ? (
        <Text size="sm" color="muted">
          {entry.summary}
        </Text>
      ) : null}
      <Facts compact items={facts} />
    </>
  );
};
