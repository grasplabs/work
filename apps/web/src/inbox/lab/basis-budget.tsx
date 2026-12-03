import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { BrandIcon } from "@grasp-os/ui/components/brand-icon";
import { Button } from "@grasp-os/ui/components/button";
import { Card, CardDescription, CardTitle } from "@grasp-os/ui/components/card";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import { Stepper } from "@grasp-os/ui/components/stepper";
import { Text } from "@grasp-os/ui/components/text";
import { ClockIcon, Icon, SendIcon, VideoIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import {
  AttioLogo,
  GmailLogo,
  GoogleCalendarLogo,
} from "../../connections/brand-logos.ts";
import { ReplyDraft } from "../draft/email.tsx";
import { Pill } from "../pill.tsx";
import { Section } from "./basis-parts.tsx";
import type { LabDay } from "./lab-day.ts";
import { DealBody, DraftsBody, MeetingBody, replyOf } from "./rich.tsx";
import { AppPill, PeopleHover } from "./sources.tsx";

// Basis 5: how many pills a card may carry, and the card's layers. The
// same three cards three ways: as they are (pills wherever there is data),
// on a strict budget (one group of pills, under the title, and the rest
// as words), and minimal (one chip at the head, nothing else). Then a
// card's three layers, and the few sizes every card uses.

const styles = stylex.create({
  versions: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 22rem), 1fr))",
    gap: space["6"],
    alignItems: "start",
  },
  version: { display: "flex", flexDirection: "column", gap: space["4"] },
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    padding: space["6"],
    minWidth: 0,
  },
  head: { display: "flex", alignItems: "center", gap: space["4"] },
  words: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    flexGrow: 1,
    minWidth: 0,
  },
  chip: { flexShrink: 0, whiteSpace: "nowrap" },
  pills: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  centred: { alignSelf: "center" },
  strip: { padding: space["4"] },
  drafts: { margin: 0, padding: 0, listStyleType: "none" },
});

/** A specimen's decision: nothing happens on the board. */
const nothing = () => {
  // A specimen: deciding a draft here does nothing.
};

/** A card's head: the app's tile, the title and its line, a chip at the end. */
const Head = ({
  logo,
  name,
  title,
  why,
  chip,
}: {
  logo: IconData;
  name: string;
  title: string;
  why: string;
  chip?: string;
}) => (
  <div {...stylex.props(styles.head)}>
    <BrandIcon logo={logo} name={name} size="lg" />
    <span {...stylex.props(styles.words)}>
      <CardTitle>{title}</CardTitle>
      <CardDescription>{why}</CardDescription>
    </span>
    {chip === undefined ? null : (
      <span {...stylex.props(styles.chip)}>
        <Pill>{chip}</Pill>
      </span>
    )}
  </div>
);

const Shell = ({ children }: { children: ReactNode }) => (
  <Card asChild padding="none">
    <li>
      <div {...stylex.props(styles.body)}>{children}</div>
    </li>
  </Card>
);

/** The draft rows as words: face, who, what, and Send. */
const PlainDrafts = ({ day }: { day: LabDay }) => {
  const { t } = useLingui();
  return (
    <Card size="sm" variant="outline">
      <ItemGroup aria-label={day.drafts.title} separated>
        {day.drafts.items.slice(0, 3).map((draft) => (
          <Item key={draft.id} size="xs">
            <ItemMedia>
              <Avatar decorative name={draft.from} size="xs">
                <AvatarFallback />
              </Avatar>
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{draft.subject}</ItemTitle>
            </ItemContent>
            <ItemActions>
              <Button size="xs" variant="outline">
                {t({ message: "Send", context: "sends a drafted reply" })}
              </Button>
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </Card>
  );
};

/** The prep as words, each with where it came from in words. */
const PlainPrep = ({ day }: { day: LabDay }) => {
  const { t } = useLingui();
  return (
    <Card size="sm" variant="outline">
      <ItemGroup aria-label={t`What to bring`} separated>
        {day.meeting.prep.map((point) => (
          <Item key={point.text} size="xs">
            <ItemContent>
              <ItemTitle>{point.text}</ItemTitle>
              <ItemDescription>{point.from}</ItemDescription>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    </Card>
  );
};

const Steps = ({ day }: { day: LabDay }) => {
  const { t } = useLingui();
  return (
    <Card size="sm" variant="outline">
      <Stepper
        aria-label={t`Onboarding`}
        steps={day.deal.steps.map((label) => ({ label }))}
        value={day.deal.at}
      />
    </Card>
  );
};

/** One version of the three cards. */
const Version = ({
  name,
  note,
  children,
}: {
  name: string;
  note: string;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.version)}>
    <Text weight="medium">{name}</Text>
    <Text color="muted" size="sm">
      {note}
    </Text>
    {children}
  </div>
);

/** Basis 5: the pill budget, a card's layers, and the sizes. */
export const BudgetSection = ({ day }: { day: LabDay }) => {
  const { t } = useLingui();
  const { drafts, meeting, deal } = day;
  const count = drafts.items.length;
  const facts = deal.facts
    .map(({ label, value }) => `${label} ${value}`)
    .join(" · ");
  return (
    <Section
      about={t`The same three cards three ways, then a card's layers and the sizes every card uses. The rule proposed: one group of pills per card, under the title; everything else is words.`}
      id="basis-budget"
      stack
      title={t`5. Pill budget and card structure`}
    >
      <div {...stylex.props(styles.versions)}>
        <Version name={t`A. As it is`} note={t`Pills wherever there is data.`}>
          <ul {...stylex.props(styles.version)}>
            <Shell>
              <Head
                chip={drafts.chip}
                logo={GmailLogo}
                name="Gmail"
                title={drafts.title}
                why={drafts.why}
              />
              <DraftsBody drafts={drafts} />
            </Shell>
            <Shell>
              <Head
                chip={meeting.chip}
                logo={GoogleCalendarLogo}
                name="Google Calendar"
                title={meeting.title}
                why={meeting.why}
              />
              <MeetingBody meeting={meeting} />
            </Shell>
            <Shell>
              <Head
                logo={AttioLogo}
                name="Attio"
                title={deal.title}
                why={deal.why}
              />
              <DealBody deal={deal} />
            </Shell>
          </ul>
        </Version>
        <Version
          name={t`B. Strict budget`}
          note={t`One group of pills, under the title; the rest as words.`}
        >
          <ul {...stylex.props(styles.version)}>
            <Shell>
              <Head
                logo={GmailLogo}
                name="Gmail"
                title={drafts.title}
                why={drafts.why}
              />
              <div {...stylex.props(styles.pills)}>
                <AppPill kind="gmail" value={String(count)}>
                  {t`Drafts`}
                </AppPill>
              </div>
              <PlainDrafts day={day} />
              <div>
                <Button>
                  <Icon icon={SendIcon} />
                  {t`Send all ${count}`}
                </Button>
              </div>
            </Shell>
            <Shell>
              <Head
                logo={GoogleCalendarLogo}
                name="Google Calendar"
                title={meeting.title}
                why={meeting.why}
              />
              <div {...stylex.props(styles.pills)}>
                <Pill lead={{ icon: ClockIcon }}>{meeting.span}</Pill>
                <PeopleHover
                  href={meeting.calendarHref}
                  meeting={meeting.title}
                  people={meeting.people}
                />
              </div>
              <PlainPrep day={day} />
              <div>
                <Button>
                  <Icon icon={VideoIcon} />
                  {t({ message: "Join", context: "joins a video meeting" })}
                </Button>
              </div>
            </Shell>
            <Shell>
              <Head
                logo={AttioLogo}
                name="Attio"
                title={deal.title}
                why={deal.why}
              />
              <div {...stylex.props(styles.pills)}>
                <AppPill kind="attio" value={deal.amount}>
                  {deal.amountLabel}
                </AppPill>
                <Pill tone="success">{deal.stage}</Pill>
              </div>
              <Text color="muted" size="sm">
                {facts}
              </Text>
              <Steps day={day} />
            </Shell>
          </ul>
        </Version>
        <Version
          name={t`C. Minimal`}
          note={t`One chip at the head; nothing else is a pill.`}
        >
          <ul {...stylex.props(styles.version)}>
            <Shell>
              <Head
                chip={drafts.chip}
                logo={GmailLogo}
                name="Gmail"
                title={drafts.title}
                why={drafts.why}
              />
              <PlainDrafts day={day} />
            </Shell>
            <Shell>
              <Head
                chip={meeting.chip}
                logo={GoogleCalendarLogo}
                name="Google Calendar"
                title={meeting.title}
                why={meeting.why}
              />
              <Text color="muted" size="sm">
                {meeting.span}
              </Text>
              <PlainPrep day={day} />
            </Shell>
            <Shell>
              <Head
                chip={deal.amount}
                logo={AttioLogo}
                name="Attio"
                title={deal.title}
                why={deal.why}
              />
              <Text color="muted" size="sm">
                {facts}
              </Text>
              <Steps day={day} />
            </Shell>
          </ul>
        </Version>
        <Version
          name={t`E. Drafts as Draft (grasplabs/ui)`}
          note={t`The drafts as the Draft family's reply, one under another in the inset panel, each locked to read.`}
        >
          <Card padding="none">
            <div {...stylex.props(styles.body)}>
              <Head
                chip={drafts.chip}
                logo={GmailLogo}
                name="Gmail"
                title={drafts.title}
                why={drafts.why}
              />
              <Card padding="none" size="sm" variant="outline">
                <ul {...stylex.props(styles.drafts)}>
                  {drafts.items.slice(0, 2).map((draft) => (
                    <li key={draft.id}>
                      <ReplyDraft
                        draft={replyOf(draft, draft.body)}
                        flat
                        onSend={nothing}
                        readOnly
                      />
                    </li>
                  ))}
                </ul>
              </Card>
            </div>
          </Card>
        </Version>
        <Version
          name={t`D. The card's layers`}
          note={t`The card's surface, a stronger strip at its head, and the quiet inset panel for what it holds.`}
        >
          <Card padding="none">
            <div {...stylex.props(styles.strip)}>
              <Card size="sm" variant="outline">
                <Head
                  logo={GmailLogo}
                  name="Gmail"
                  title={drafts.title}
                  why={drafts.why}
                />
              </Card>
            </div>
            <div {...stylex.props(styles.body)}>
              <Text size="sm">{t`The card's surface: its words.`}</Text>
              <PlainDrafts day={day} />
            </div>
          </Card>
        </Version>
      </div>
      <Card>
        <KeyValueList
          items={[
            {
              id: "row",
              label: t`In rows`,
              value: t`Face or mark 24px (Avatar xs, BrandIcon xs)`,
            },
            {
              id: "head",
              label: t`At a card's head`,
              value: t`The app's tile 48px (BrandIcon lg)`,
            },
            {
              id: "pill",
              label: t`Pills`,
              value: t`One size: 22px, a 12px mark or a 16px face`,
            },
            {
              id: "inset",
              label: t`Inset panel`,
              value: t`Card outline, small`,
            },
            {
              id: "budget",
              label: t`Pills per card`,
              value: t`One group, under the title`,
            },
          ]}
          orientation="horizontal"
        />
      </Card>
    </Section>
  );
};
