import { Badge } from "@grasp-os/ui/components/badge";
import { ChartSparkline } from "@grasp-os/ui/components/chart";
import { IconTile } from "@grasp-os/ui/components/icon-tile";
import { InlineEdit } from "@grasp-os/ui/components/inline-edit";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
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
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  CircleAlertIcon,
  CircleCheckIcon,
  CircleMinusIcon,
  HistoryIcon,
  MessageSquareIcon,
  PlayIcon,
} from "@grasp-os/ui/lib/icons";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { HealthPanel } from "./health-panel.tsx";
import type { NodeEntry } from "./node-entry.ts";
import { ActionRow, Fact, SwitchRow } from "./panel-parts.tsx";
import { EndPill, StepCard } from "./step-card.tsx";

// Stop early (concept/workflow-nodes only; the SDK has `raise`, which
// ends a run as failed, and no calm way out): ends the run here because
// there is nothing left to do, with the reason the run shows. Kept tiny:
// the words, and whether the run counts as done. Two directions:
//
// A, End pill: the canvas's end, with the reason in it; the panel is two
//    rows.
// B, Short card: a card named by its reason; the panel shows the run as
//    the runs list will show it, so the choice reads as its result.
// C, Calm or failed: one panel for both ways to stop: calmly (new), or
//    failed with a named failure, the SDK's `raise` today, which a Try
//    step around it can catch.

/** The reason and how the run ends, shared by both directions. */
const useStop = () => {
  const { t } = useLingui();
  const [reason, setReason] = useState(
    t`Nothing to do: the supplier is already known.`
  );
  const [done, setDone] = useState(true);
  return { reason, setReason, done, setDone };
};

/** The panel's head: the step's tile and its name. */
const Head = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  return (
    <SidePanelHeader
      icon={<IconTile icon={CircleMinusIcon} />}
      onClose={onClose}
      rename={{ label: t`Step name`, onSubmit: () => null }}
      title={t`Stop early`}
    />
  );
};

/** A: two rows, the words the run shows and whether it counts as done. */
const PanelRows = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const stop = useStop();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <KeyValueList
          items={[
            {
              id: "reason",
              icon: MessageSquareIcon,
              label: t`The run says`,
              value: (
                <InlineEdit
                  aria-label={t`The run says`}
                  onSubmit={(next) => {
                    stop.setReason(next);
                  }}
                  value={stop.reason}
                />
              ),
            },
            {
              id: "done",
              icon: CircleCheckIcon,
              label: t`Counts as done`,
              value: (
                <Switch
                  aria-label={t`Counts as done`}
                  checked={stop.done}
                  onCheckedChange={(next) => {
                    stop.setDone(next);
                  }}
                />
              ),
            },
          ]}
          orientation="horizontal"
        />
      </SidePanelContent>
    </SidePanel>
  );
};

/** B: the words, how it ends, and the run as the runs list will show it. */
const PanelPreview = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const stop = useStop();
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <SidePanelSection flat title={t`The run says`}>
          <Textarea
            aria-label={t`The run says`}
            autoResize
            onValueChange={(next) => {
              stop.setReason(next);
            }}
            rows={2}
            value={stop.reason}
          />
        </SidePanelSection>
        <SidePanelSection flat title={t`The run ends as`}>
          <ToggleGroup
            fullWidth
            aria-label={t`The run ends as`}
            onValueChange={(next) => {
              const [value] = next;
              if (value !== undefined) {
                stop.setDone(value === "done");
              }
            }}
            size="sm"
            value={[stop.done ? "done" : "stopped"]}
          >
            <ToggleGroupItem value="done">
              {t({ message: "Done", context: "how a run ended" })}
            </ToggleGroupItem>
            <ToggleGroupItem value="stopped">
              {t({ message: "Stopped", context: "how a run ended" })}
            </ToggleGroupItem>
          </ToggleGroup>
        </SidePanelSection>
        <SidePanelSection flat title={t`In the list of runs`}>
          <ItemGroup aria-label={t`In the list of runs`}>
            <Item size="xs" variant="outline">
              <ItemContent>
                <ItemTitle>{t`Today, 14:02`}</ItemTitle>
                <ItemDescription>{stop.reason}</ItemDescription>
              </ItemContent>
              <ItemActions>
                {stop.done ? (
                  <Badge size="sm" variant="success">
                    {t({ message: "Done", context: "how a run ended" })}
                  </Badge>
                ) : (
                  <Badge size="sm">
                    {t({ message: "Stopped", context: "how a run ended" })}
                  </Badge>
                )}
              </ItemActions>
            </Item>
          </ItemGroup>
        </SidePanelSection>
      </SidePanelContent>
    </SidePanel>
  );
};

/** C: calm or failed; failed names the failure, the SDK's `raise`. */
const PanelRaise = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const stop = useStop();
  const [failed, setFailed] = useState(true);
  const [message, setMessage] = useState(
    t`Drukkerij Delta's invoice does not match the order.`
  );
  return (
    <SidePanel aria-label={t`Step`} framed>
      <Head onClose={onClose} />
      <SidePanelContent>
        <SidePanelSection flat title={t`The run ends as`}>
          <ToggleGroup
            fullWidth
            aria-label={t`The run ends as`}
            onValueChange={(next) => {
              const [value] = next;
              if (value !== undefined) {
                setFailed(value === "failed");
              }
            }}
            size="sm"
            value={[failed ? "failed" : "done"]}
          >
            <ToggleGroupItem value="done">
              {t({ message: "Done", context: "how a run ended" })}
            </ToggleGroupItem>
            <ToggleGroupItem value="failed">
              {t({ message: "Failed", context: "how a run ended" })}
            </ToggleGroupItem>
          </ToggleGroup>
        </SidePanelSection>
        {failed ? (
          <>
            <SidePanelSection flat title={t`The failure`}>
              <Input
                aria-label={t`The failure`}
                defaultValue={t`Invoice rejected`}
                size="sm"
              />
              <Text color="muted" size="sm">
                {t`A Try step around this one can catch this failure by its name.`}
              </Text>
            </SidePanelSection>
            <SidePanelSection flat title={t`The run says`}>
              <Textarea
                aria-label={t`The run says`}
                autoResize
                onValueChange={(next) => {
                  setMessage(next);
                }}
                rows={2}
                value={message}
              />
            </SidePanelSection>
          </>
        ) : (
          <SidePanelSection flat title={t`The run says`}>
            <Textarea
              aria-label={t`The run says`}
              autoResize
              onValueChange={(next) => {
                stop.setReason(next);
              }}
              rows={2}
              value={stop.reason}
            />
          </SidePanelSection>
        )}
      </SidePanelContent>
    </SidePanel>
  );
};

/** The run as the list of runs shows it: when, what it says, how it ended. */
const RunRow = ({ reason, done }: { reason: string; done: boolean }) => {
  const { t } = useLingui();
  return (
    <ItemGroup aria-label={t`In the list of runs`}>
      <Item size="sm" variant="outline">
        <ItemContent>
          <ItemTitle>{t`Today, 14:02`}</ItemTitle>
          <ItemDescription>{reason}</ItemDescription>
        </ItemContent>
        <ItemActions>
          {done ? (
            <Badge size="sm" variant="success">
              {t({ message: "Done", context: "how a run ended" })}
            </Badge>
          ) : (
            <Badge size="sm" variant="destructive">
              {t({ message: "Failed", context: "how a run ended" })}
            </Badge>
          )}
        </ItemActions>
      </Item>
    </ItemGroup>
  );
};

/** Health: the agent step's layout, for a step that ends the run. */
const PanelHealth = ({ onClose }: { onClose: () => void }) => {
  const { t } = useLingui();
  const stop = useStop();
  const ends = stop.done
    ? t({ message: "Done", context: "how a run ended" })
    : t({ message: "Failed", context: "how a run ended" });
  return (
    <HealthPanel
      line={t`Stop early · ${ends}`}
      mark={<IconTile icon={CircleMinusIcon} />}
      name={t`Stop for known suppliers`}
      onClose={onClose}
      overview={
        <>
          <SidePanelSection
            card={false}
            title={t`Last 7 days, against the week before`}
          >
            <StatGroup aria-label={t`Last 7 days`} columns={2}>
              <Stat
                change="+2"
                label={t`Runs stopped here`}
                value="6"
                variant="default"
              />
              <Stat
                change={t`Same`}
                label={t`Of all runs`}
                value="12%"
                variant="default"
              />
              <Stat
                change="+2"
                label={t`Ended as done`}
                value="6"
                variant="success"
              />
              <Stat
                change={t`Same`}
                label={t`Ended as failed`}
                value="0"
                variant="default"
              />
            </StatGroup>
            <ChartSparkline
              aria-label={t`Runs stopped here, each day`}
              area
              size="lg"
              summary={t`About one a day`}
              values={[1, 0, 2, 1, 0, 1, 1]}
            />
          </SidePanelSection>
          <SidePanelSection title={t`Quick actions`}>
            <ItemGroup aria-label={t`Quick actions`}>
              <ActionRow
                icon={PlayIcon}
                title={t`Test with the last invoice`}
              />
              <ActionRow
                icon={HistoryIcon}
                title={t`Open the runs that stopped here`}
              />
            </ItemGroup>
          </SidePanelSection>
          <SidePanelSection title={t`Details`}>
            <ItemGroup aria-label={t`Details`}>
              <Fact label={t`Step ID`} value="stop_known_supplier" />
              <Fact label={t`The run ends as`} value={ends} />
              <Fact label={t`Changed`} value={t`Monday, by Sanne`} />
            </ItemGroup>
          </SidePanelSection>
        </>
      }
      runs={
        <>
          <SidePanelSection
            action={
              <Badge size="sm" variant="success">
                {t({ message: "Done", context: "how a run ended" })}
              </Badge>
            }
            card={false}
            title={t`Run 318, today at 14:02`}
          >
            <StatGroup aria-label={t`Run 318`} columns={3}>
              <Stat label={t`At step`} value={t`3 of 9`} />
              <Stat label={t`Skipped`} value="6" />
              <Stat label={t`Took`} value="1 ms" />
            </StatGroup>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`In the list of runs`}>
            <RunRow done={stop.done} reason={stop.reason} />
          </SidePanelSection>
        </>
      }
      settings={
        <>
          <SidePanelSection title={t`When it stops a run`}>
            <ItemGroup aria-label={t`When it stops a run`}>
              <SwitchRow
                line={t`Finance hears of each run it stops`}
                start={false}
                title={t`Tell someone`}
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
          <SidePanelSection card={false} title={t`The run ends as`}>
            <ToggleGroup
              aria-label={t`The run ends as`}
              fullWidth
              onValueChange={(next) => {
                const [value] = next;
                if (value !== undefined) {
                  stop.setDone(value === "done");
                }
              }}
              size="sm"
              value={[stop.done ? "done" : "failed"]}
            >
              <ToggleGroupItem value="done">
                {t({ message: "Done", context: "how a run ended" })}
              </ToggleGroupItem>
              <ToggleGroupItem value="failed">
                {t({ message: "Failed", context: "how a run ended" })}
              </ToggleGroupItem>
            </ToggleGroup>
          </SidePanelSection>
          <SidePanelSection card={false} title={t`The run says`}>
            <Textarea
              aria-label={t`The run says`}
              autoResize
              onValueChange={(next) => {
                stop.setReason(next);
              }}
              rows={2}
              value={stop.reason}
            />
          </SidePanelSection>
          <SidePanelSection card={false} title={t`In the list of runs`}>
            <RunRow done={stop.done} reason={stop.reason} />
          </SidePanelSection>
        </>
      }
      state={
        <Badge size="sm" variant="success">
          {t`Active`}
        </Badge>
      }
    />
  );
};

/** C's card: the failure, named by what the run says. */
const CardRaise = () => {
  const { t } = useLingui();
  return (
    <StepCard
      status={{
        word: t({ message: "Failed", context: "how a run ended" }),
        tone: "destructive",
      }}
      subtitle={t`Invoice rejected`}
      tile={<IconTile icon={CircleAlertIcon} />}
      title={t`Drukkerij Delta's invoice does not match the order.`}
    />
  );
};

/** A's card: the end pill, with the reason in it. */
const CardPill = () => {
  const stop = useStop();
  return <EndPill icon={CircleCheckIcon}>{stop.reason}</EndPill>;
};

/** B's card: a short card named by its reason, how it ends beside its line. */
const CardShort = () => {
  const { t } = useLingui();
  const stop = useStop();
  return (
    <StepCard
      status={{
        word: t({ message: "Done", context: "how a run ended" }),
        tone: "success",
      }}
      subtitle={t`Stop early`}
      tile={<IconTile icon={CircleMinusIcon} />}
      title={stop.reason}
    />
  );
};

export const stopNode: NodeEntry = {
  id: "stop",
  icon: CircleMinusIcon,
  name: msg({
    message: "Stop early",
    context: "a workflow step that ends the run",
  }),
  sdk: "new",
  directions: [
    {
      id: "h",
      name: msg`Health`,
      idea: msg`The agent step's layout: how many runs it stopped and how they ended, the words a run shows and how it ends, the last run it stopped, and its settings.`,
      card: () => <CardShort />,
      panel: ({ onClose }) => <PanelHealth onClose={onClose} />,
    },
    {
      id: "a",
      name: msg`End pill`,
      idea: msg`The end of the line with its reason in it, and two rows to set; unlike Raise, the run ends calmly, not as failed.`,
      card: () => <CardPill />,
      panel: ({ onClose }) => <PanelRows onClose={onClose} />,
    },
    {
      id: "b",
      name: msg`Short card`,
      idea: msg`A short card named by its reason; the panel shows the run as the list of runs will. Raise would show it as failed.`,
      card: () => <CardShort />,
      panel: ({ onClose }) => <PanelPreview onClose={onClose} />,
    },
    {
      id: "c",
      name: msg`Calm or failed`,
      idea: msg`One step for both ways to stop: calmly (new), or failed with a named failure, which Raise does today and a Try step can catch.`,
      card: () => <CardRaise />,
      panel: ({ onClose }) => <PanelRaise onClose={onClose} />,
    },
  ],
};
