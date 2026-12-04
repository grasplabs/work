import { Avatar, AvatarFallback } from "@grasp-os/ui/components/avatar";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { ChartSparkline } from "@grasp-os/ui/components/chart";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { KeyValueList } from "@grasp-os/ui/components/key-value";
import {
  SidePanel,
  SidePanelContent,
  SidePanelHeader,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Stat, StatGroup } from "@grasp-os/ui/components/stat";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  BellIcon,
  ClockIcon,
  HistoryIcon,
  Icon,
  InboxIcon,
  MessageSquareIcon,
  PlusIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { Pill } from "../canvas/card-pill.tsx";
import { Choice } from "./choice.tsx";
import { HealthPanel } from "./health-panel.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, Fact, SwitchRow } from "./panel-parts.tsx";
import { PillRow, StepCard } from "./step-card.tsx";

// Approval (concept/workflow-nodes only): the SDK's `decide` step. It asks
// people (up to sixteen: a person, a team or a role) a question, with what
// they need to judge it, and waits for one of them to approve or reject.
// It may wait for a while only; then the run goes on as "no answer", never
// as approved. Two directions:
//
// A, Request first: who and how long as rows, the question, and the
//    request as they will see it in their Inbox.
// B, People first: who is asked as a list, the question, how long as a
//    short choice; the card shows who it waits on.

/** Who is asked: a name and what it is (a person, a team or a role). */
interface Asked {
  id: string;
  name: string;
  kind: string;
}

/** The step's sample settings, shared by both directions. */
const useApproval = () => {
  const { t } = useLingui();
  const [question, setQuestion] = useState(
    t`Drukkerij Delta sent an invoice of € 6.480,00. Book it in Exact?`
  );
  const [wait, setWait] = useState("3d");
  const asked: readonly Asked[] = [
    { id: "finance", name: t`Finance`, kind: t`Team` },
    { id: "sanne", name: "Sanne de Vries", kind: t`Person` },
    { id: "lead", name: t`Team lead`, kind: t`Role` },
  ];
  const waits = [
    { value: "none", label: t`No limit` },
    { value: "1d", label: t`1 day` },
    { value: "3d", label: t`3 days` },
    { value: "1w", label: t`1 week` },
  ];
  return { question, setQuestion, wait, setWait, asked, waits };
};

type Approval = ReturnType<typeof useApproval>;

const styles = stylex.create({
  buttons: { display: "flex", gap: space["2"] },
});

/** The panel's head: the step's tile and its name. */
const Head = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  return (
    <SidePanelHeader
      icon={<IconTile icon={UsersIcon} />}
      onClose={onClose}
      rename={{ label: t`Step name`, onSubmit: () => null }}
      title={t`Approve large invoices`}
    />
  );
};

/** The question, as a field. */
const Question = ({ approval }: { approval: Approval }) => {
  const { t } = useLingui();
  return (
    <SidePanelSection flat title={t`What they are asked`}>
      <Textarea
        aria-label={t`What they are asked`}
        autoResize
        onValueChange={(next) => {
          approval.setQuestion(next);
        }}
        rows={2}
        value={approval.question}
      />
    </SidePanelSection>
  );
};

/** A: who and how long as rows, the question, the request as they see it. */
const PanelRequest = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const approval = useApproval();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <KeyValueList
          items={[
            {
              id: "who",
              icon: UsersIcon,
              label: t`Asks`,
              value: (
                <Choice
                  items={approval.asked.map((each) => ({
                    value: each.id,
                    label: each.name,
                  }))}
                  label={t`Asks`}
                  start="finance"
                />
              ),
            },
            {
              id: "wait",
              icon: ClockIcon,
              label: t`Waits for an answer`,
              value: (
                <Choice
                  items={approval.waits}
                  label={t`Waits for an answer`}
                  onPick={(next) => {
                    approval.setWait(next);
                  }}
                  start={approval.wait}
                />
              ),
            },
          ]}
          orientation="horizontal"
        />
        <Question approval={approval} />
        <SidePanelSection flat title={t`In their Inbox`}>
          <Item variant="outline">
            <ItemMedia variant="icon">
              <Icon icon={MessageSquareIcon} />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{t`Approve large invoices`}</ItemTitle>
              <ItemDescription>{approval.question}</ItemDescription>
            </ItemContent>
            <ItemFooter>
              <span {...stylex.props(styles.buttons)}>
                <Button size="sm">{t`Approve`}</Button>
                <Button size="sm" variant="outline">
                  {t`Reject`}
                </Button>
              </span>
            </ItemFooter>
          </Item>
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** B: who is asked as a list, the question, how long as a short choice. */
const PanelPeople = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const approval = useApproval();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <SidePanelSection
          action={
            <Button size="xs" variant="ghost">
              <Icon icon={PlusIcon} />
              {t`Add`}
            </Button>
          }
          flat
          title={t`Who is asked`}
        >
          <ItemGroup aria-label={t`Who is asked`}>
            {approval.asked.map((each) => (
              <Item key={each.id} size="xs">
                <ItemMedia>
                  <Avatar decorative name={each.name} size="xs">
                    <AvatarFallback />
                  </Avatar>
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{each.name}</ItemTitle>
                </ItemContent>
                <ItemActions>
                  <Badge size="sm" variant="secondary">
                    {each.kind}
                  </Badge>
                </ItemActions>
              </Item>
            ))}
          </ItemGroup>
          <Text color="muted" size="sm">
            {t`The first answer counts.`}
          </Text>
        </SidePanelSection>
        <Question approval={approval} />
        <SidePanelSection flat title={t`Waits for an answer`}>
          <ToggleGroup
            fullWidth
            aria-label={t`Waits for an answer`}
            onValueChange={(next) => {
              const [value] = next;
              if (value !== undefined) {
                approval.setWait(value);
              }
            }}
            size="sm"
            value={[approval.wait]}
          >
            {approval.waits.map((each) => (
              <ToggleGroupItem key={each.value} value={each.value}>
                {each.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          <Text color="muted" size="sm">
            {t`With no answer by then, the run goes on as not approved.`}
          </Text>
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** The request as it lands in their Inbox. */
const InInbox = ({ approval }: { approval: Approval }) => {
  const { t } = useLingui();
  return (
    <Item variant="outline">
      <ItemMedia variant="icon">
        <Icon icon={MessageSquareIcon} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t`Approve large invoices`}</ItemTitle>
        <ItemDescription>{approval.question}</ItemDescription>
      </ItemContent>
      <ItemFooter>
        <span {...stylex.props(styles.buttons)}>
          <Button size="sm">{t`Approve`}</Button>
          <Button size="sm" variant="outline">
            {t`Reject`}
          </Button>
        </span>
      </ItemFooter>
    </Item>
  );
};

/** Who is asked, each with a mark for whether they have seen it. */
const AskedRows = ({
  approval,
  seen,
}: {
  approval: Approval;
  seen?: readonly string[];
}) => {
  const { t } = useLingui();
  return (
    <ItemGroup aria-label={t`Who is asked`}>
      {approval.asked.map((each) => (
        <Item key={each.id} size="sm">
          <ItemMedia>
            <Avatar decorative name={each.name} size="xs">
              <AvatarFallback />
            </Avatar>
          </ItemMedia>
          <ItemContent>
            <ItemTitle>{each.name}</ItemTitle>
            <ItemDescription>{each.kind}</ItemDescription>
          </ItemContent>
          {seen === undefined ? null : (
            <ItemActions>
              {seen.includes(each.id) ? (
                <Badge size="sm" variant="secondary">{t`Seen`}</Badge>
              ) : (
                <Text as="span" color="muted" size="sm">
                  {t`Not yet`}
                </Text>
              )}
            </ItemActions>
          )}
        </Item>
      ))}
    </ItemGroup>
  );
};

/** Health: the agent step's layout, for a step that waits on people. */
const PanelHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const approval = useApproval();
  return (
    <HealthPanel
      line={t`Approval · asks Finance`}
      mark={<IconTile icon={UsersIcon} />}
      name={t`Approve large invoices`}
      onClose={onClose}
      overview={
        <>
          <SidePanelSection
            card={false}
            title={t`Last 30 days, against the month before`}
          >
            <StatGroup aria-label={t`Last 30 days`} columns={2}>
              <Stat change="+3" label={t`Asked`} value="12" variant="default" />
              <Stat
                change={t`Same`}
                label={t`Approved`}
                value="10"
                variant="default"
              />
              <Stat
                change="+1"
                label={t`Rejected`}
                value="1"
                variant="warning"
              />
              <Stat
                change="−2 h"
                label={t`Answered in`}
                value="5 h"
                variant="success"
              />
            </StatGroup>
            <ChartSparkline
              aria-label={t`Hours to an answer, last 12 requests`}
              area
              size="lg"
              summary={t`Down from 9 hours to about 4`}
              values={[9, 8, 9, 7, 6, 7, 5, 6, 4, 5, 4, 4]}
            />
          </SidePanelSection>
          <SidePanelSection title={t`Quick actions`}>
            <ItemGroup aria-label={t`Quick actions`}>
              <ActionRow
                icon={InboxIcon}
                title={t`Open the request that waits`}
              />
              <ActionRow icon={BellIcon} title={t`Remind Finance`} />
              <ActionRow icon={HistoryIcon} title={t`Open the run log`} />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Details`}>
            <ItemGroup aria-label={t`Details`}>
              <Fact label={t`Step ID`} value="approve_invoice" />
              <Fact label={t`The first answer counts`} value={t`Yes`} />
              <Fact label={t`Changed`} value={t`Last week, by Joris`} />
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      runs={
        <>
          <SidePanelSection
            action={<Badge size="sm" variant="warning">{t`Waiting`}</Badge>}
            card={false}
            title={t`Run 320`}
          >
            <StatGroup aria-label={t`Run 320`} columns={3}>
              <Stat label={t`Waiting`} value={t`2 days`} />
              <Stat label={t`Asked`} value="3" />
              <Stat label={t`Seen by`} value="2" />
            </StatGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Who has seen it`}>
            <AskedRows approval={approval} seen={["finance", "sanne"]} />
          </SidePanelSection>
          <SidePanelSection card={false} title={t`What they see`}>
            <InInbox approval={approval} />
          </SidePanelSection>
        </>
      }
      settings={
        <>
          <SidePanelSection title={t`Waiting`}>
            <ItemGroup aria-label={t`Waiting`}>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{t`Waits for an answer`}</ItemTitle>
                  <ItemDescription>{t`Then the run goes on as not approved`}</ItemDescription>
                </ItemContent>
                <ItemFooter>
                  <ToggleGroup
                    aria-label={t`Waits for an answer`}
                    fullWidth
                    onValueChange={(next) => {
                      const [value] = next;
                      if (value !== undefined) {
                        approval.setWait(value);
                      }
                    }}
                    size="sm"
                    value={[approval.wait]}
                  >
                    <ToggleGroupItem value="1d">{t`1 day`}</ToggleGroupItem>
                    <ToggleGroupItem value="3d">{t`3 days`}</ToggleGroupItem>
                    <ToggleGroupItem value="1w">{t`1 week`}</ToggleGroupItem>
                  </ToggleGroup>
                </ItemFooter>
              </Item>
              <SwitchRow
                line={t`After a day without an answer`}
                start
                title={t`Remind them`}
              />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Step`}>
            <ItemGroup aria-label={t`Step`}>
              <SwitchRow
                line={t`Runs wait here until it is on again`}
                start={false}
                title={t`Paused`}
              />
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      setup={
        <>
          <SidePanelSection
            action={
              <Button size="xs" variant="ghost">
                <Icon icon={PlusIcon} />
                {t`Add`}
              </Button>
            }
            title={t`Who is asked`}
          >
            <AskedRows approval={approval} />
          </SidePanelSection>
          <SidePanelSection card={false} title={t`What they are asked`}>
            <Textarea
              aria-label={t`What they are asked`}
              autoResize
              onValueChange={(next) => {
                approval.setQuestion(next);
              }}
              rows={2}
              value={approval.question}
            />
          </SidePanelSection>
          <SidePanelSection card={false} title={t`In their Inbox`}>
            <InInbox approval={approval} />
          </SidePanelSection>
        </>
      }
      state={<Badge size="sm" variant="warning">{t`1 waiting`}</Badge>}
    />
  );
};

/** A's card: the question in the inset, and how long it may wait. */
const CardRequest = () => {
  const { t } = useLingui();
  const approval = useApproval();
  return (
    <StepCard
      status={{ word: t`Up to 3 days`, tone: "default" }}
      subtitle={t`Asks Finance`}
      tile={<IconTile icon={UsersIcon} />}
      title={t`Approve large invoices`}
    >
      <Text size="sm">{approval.question}</Text>
    </StepCard>
  );
};

/** B's card, as a run waits on it: who it waits on. */
const CardWaiting = () => {
  const { t } = useLingui();
  return (
    <StepCard
      status={{ word: t`Waiting`, tone: "info" }}
      subtitle={t`Approval`}
      tile={<IconTile icon={UsersIcon} />}
      title={t`Approve large invoices`}
    >
      <PillRow>
        <Pill lead={{ people: ["Sanne de Vries", "Joris Bakker"] }}>
          {t`Finance`}
        </Pill>
        <Pill lead={{ icon: ClockIcon }}>{t`2 days left`}</Pill>
      </PillRow>
    </StepCard>
  );
};

export const approvalNode: NodeEntry = {
  id: "approval",
  icon: UsersIcon,
  name: msg({
    message: "Approval",
    context: "a workflow step that asks someone to approve",
  }),
  sdk: "today",
  directions: [
    {
      id: "h",
      name: msg`Health`,
      idea: msg`The agent step's layout: a one-line head with how many wait, how quickly people answer, who is asked and what they see, who has seen the request that waits, and its settings.`,
      card: () => <CardWaiting />,
      panel: ({ onClose }) => <PanelHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`Request first`,
      idea: msg`Who and how long as rows, the question, and the request as it lands in their Inbox, so the setting reads as its result.`,
      card: () => <CardRequest />,
      panel: ({ onClose }) => <PanelRequest onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`People first`,
      idea: msg`Who is asked as a list of people, teams and roles, the question, and how long as a short choice; the card shows who a run waits on.`,
      card: () => <CardWaiting />,
      panel: ({ onClose }) => <PanelPeople onClose={onClose} />,
    },
  ],
};
