import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Progress } from "@grasp-os/ui/components/progress";
import {
  RadioGroup,
  RadioGroupItem,
} from "@grasp-os/ui/components/radio-group";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import {
  SidePanel,
  SidePanelContent,
  SidePanelSection,
} from "@grasp-os/ui/components/side-panel";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import {
  BrainIcon,
  CableIcon,
  CalendarIcon,
  Icon,
  MailIcon,
  PauseIcon,
  PlayIcon,
} from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { PagePanel, PagePanelHeader } from "../frame/page-panel.tsx";
import { mailTime } from "../home/home-mail-words.ts";
import { useMinute } from "../use-minute.ts";
import { activityOf } from "./activity.ts";
import { look } from "./look-styles.ts";
import { Changes, Failed, moodSays, trustSays } from "./parts.tsx";
import { playbookText } from "./playbooks.ts";
import { disclosurePolicies } from "./teammates.ts";
import type {
  Desk,
  DisclosurePolicy,
  Grant,
  Playbook,
  Routine,
  Teammate,
  TeammatesPage,
  TeammatesPort,
  Trust,
} from "./teammates.ts";
import { unwaited, useAct } from "./use-act.ts";
import { ruleLine } from "./writing.ts";

// What is behind a teammate, in the page's own panel: what it did, the
// workflows it runs, its playbook, and what it may read and do by itself.
// Everything here is core's to decide; the panel shows it and asks.

const styles = stylex.create({
  box: { gap: space["3"], padding: space["4"] },
  group: { marginBlock: space["2"] },
  done: {
    display: "grid",
    gridTemplateColumns: "4.5rem minmax(0, 1fr)",
    columnGap: space["3"],
    paddingBlock: space["2"],
  },
  when: { fontVariantNumeric: "tabular-nums" },
  words: { gap: "0.125rem", overflowWrap: "anywhere" },
  rules: { gap: space["2"] },
  actions: { flexWrap: "wrap" },
  versions: { gap: space["4"], paddingBlockStart: space["3"] },
  version: { gap: space["2"] },

  ends: { justifyContent: "space-between" },
});

const Activity = ({
  teammate,
  desk,
  teammates,
}: {
  teammate: Teammate;
  desk: Desk;
  teammates: readonly Teammate[];
}) => {
  const now = useMinute();
  const done = activityOf(
    desk,
    (id) => teammates.find((each) => each.id === id)?.name ?? "a teammate"
  );
  const working = teammate.mood === "working";
  return (
    <SidePanelSection title="Live activity">
      <div {...stylex.props(look.stack, styles.box)}>
        <output {...stylex.props(look.small, look.medium)}>
          <Shimmer active={working}>
            {teammate.mood === "needs_yes" ? moodSays.needs_yes : teammate.line}
          </Shimmer>
        </output>
        {done.length === 0 ? (
          <Text as="p" color="muted" size="sm">
            What it does shows here, step by step.
          </Text>
        ) : (
          <ol
            aria-label="What it did"
            // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
            role="list"
            {...stylex.props(look.list)}
          >
            {done.map(({ id, at, what, about }) => (
              <li key={id} {...stylex.props(look.small, styles.done)}>
                <time
                  dateTime={at}
                  {...stylex.props(look.tiny, look.muted, styles.when)}
                >
                  {mailTime(at, now)}
                </time>
                <span {...stylex.props(look.stack, styles.words)}>
                  <span>{what}</span>
                  <span {...stylex.props(look.tiny, look.muted)}>{about}</span>
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </SidePanelSection>
  );
};

const Routines = ({
  routines,
  onTurn,
}: {
  routines: readonly Routine[];
  /** None where the person can't turn one on or off. */
  onTurn: ((routine: string, on: boolean) => Promise<void>) | undefined;
}) => (
  <SidePanelSection title="Routines">
    {routines.length === 0 ? (
      <div {...stylex.props(styles.box)}>
        <Text as="p" color="muted" size="sm">
          It runs nothing by itself yet.
        </Text>
      </div>
    ) : (
      <ItemGroup style={styles.group}>
        {routines.map(({ id, name, when, on }) => (
          <Item key={id} size="xs">
            <ItemContent>
              <ItemTitle>{name}</ItemTitle>
              <ItemDescription>{when}</ItemDescription>
            </ItemContent>
            <ItemActions>
              {onTurn === undefined ? (
                <Text as="span" color="muted" size="xs">
                  {on ? "On" : "Off"}
                </Text>
              ) : (
                <Switch
                  aria-label={name}
                  checked={on}
                  errorText="Couldn’t change it. Try again."
                  onSave={async (next) => {
                    await onTurn(id, next);
                  }}
                />
              )}
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    )}
  </SidePanelSection>
);

/** The playbook as one text to write in, saved from the version it was read at. */
const Editing = ({
  playbook,
  onSave,
  onDone,
}: {
  /** As it was when the person began: one that changed meanwhile refuses the save. */
  playbook: Playbook;
  onSave: (to: { version: number; text: string }) => Promise<void>;
  onDone: () => void;
}) => {
  const { act, busy, failed } = useAct();
  const first = playbookText(playbook);
  const [text, setText] = useState(first);
  const same = text.trim() === first.trim();
  return (
    <>
      <Textarea
        aria-label="Playbook"
        autoFocus
        onValueChange={setText}
        readOnly={busy}
        rows={8}
        value={text}
      />
      <div {...stylex.props(look.row, styles.actions)}>
        <Button
          disabled={same || text.trim() === "" || busy}
          focusableWhenDisabled
          onClick={async () => {
            await act(async () => {
              await onSave({ version: playbook.version, text });
            });
            onDone();
          }}
          size="sm"
        >
          Save
        </Button>
        <Button disabled={busy} onClick={onDone} size="sm" variant="ghost">
          Cancel
        </Button>
      </div>
      <Failed why={failed} />
    </>
  );
};

const Versions = ({ history }: Pick<Playbook, "history">) => {
  const now = useMinute();
  return history.length < 2 ? null : (
    <Collapsible fitContent variant="plain">
      <CollapsibleTrigger weight="normal">Earlier changes</CollapsibleTrigger>
      <CollapsibleContent>
        <ol
          // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
          role="list"
          {...stylex.props(look.list, styles.versions)}
        >
          {history.map(({ number, at, by, changes }) => (
            <li key={number} {...stylex.props(look.stack, styles.version)}>
              <span {...stylex.props(look.tiny, look.muted)}>
                {`Version ${number}, ${by}, ${mailTime(at, now)}`}
              </span>
              {changes.length === 0 ? null : <Changes changes={changes} />}
            </li>
          ))}
        </ol>
      </CollapsibleContent>
    </Collapsible>
  );
};

const PlaybookOf = ({
  playbook,
  onSave,
}: {
  playbook: Playbook;
  /** None for someone who only reads it. */
  onSave:
    | ((to: { version: number; text: string }) => Promise<void>)
    | undefined;
}) => {
  const [editing, setEditing] = useState<Playbook>();
  return (
    <SidePanelSection
      action={
        onSave === undefined || editing !== undefined ? undefined : (
          <Button
            aria-label="Edit the playbook"
            onClick={() => {
              setEditing(playbook);
            }}
            size="xs"
            variant="ghost"
          >
            Edit
          </Button>
        )
      }
      title="Playbook"
    >
      <div {...stylex.props(look.stack, styles.box)}>
        <span {...stylex.props(look.tiny, look.muted)}>
          {`${playbook.name}, version ${playbook.version}`}
        </span>
        {onSave !== undefined && editing !== undefined ? (
          <Editing
            onDone={() => {
              setEditing(undefined);
            }}
            onSave={onSave}
            playbook={editing}
          />
        ) : (
          <>
            <ul
              aria-label="Rules"
              // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
              role="list"
              {...stylex.props(look.list, look.small, styles.rules)}
            >
              {playbook.rules.map((rule) => (
                <li key={rule.id}>{ruleLine(rule)}</li>
              ))}
            </ul>
            <Versions history={playbook.history} />
          </>
        )}
      </div>
    </SidePanelSection>
  );
};

const grantIcons = {
  brain: BrainIcon,
  calendar: CalendarIcon,
  mail: MailIcon,
  connector: CableIcon,
} as const;

const Grants = ({ grants }: { grants: readonly Grant[] }) => (
  <SidePanelSection title="Access">
    {grants.length === 0 ? (
      <div {...stylex.props(styles.box)}>
        <Text as="p" color="muted" size="sm">
          It was given nothing but the company’s Brain.
        </Text>
      </div>
    ) : (
      <ItemGroup style={styles.group}>
        {grants.map(({ id, kind, name, reach }) => (
          <Item key={id} size="xs">
            <ItemMedia variant="icon">
              <Icon icon={grantIcons[kind]} />
            </ItemMedia>
            <ItemContent>
              <ItemTitle>{name}</ItemTitle>
              <ItemDescription>{reach}</ItemDescription>
            </ItemContent>
          </Item>
        ))}
      </ItemGroup>
    )}
  </SidePanelSection>
);

const policySays: Readonly<
  Record<DisclosurePolicy, { title: string; about: string }>
> = {
  confirm_each: {
    title: "Confirm each",
    about: "You say yes to every email that leaves the company.",
  },
  known_thread_allowed: {
    title: "Known threads",
    about: "It may answer people it already writes with.",
  },
  never_external: {
    title: "Never external",
    about: "It never sends outside the company by itself.",
  },
};

/** How near it is to sending by itself, and the step there or back. */
const Ladder = ({
  trust: { mode, cleanApprovals, requiredApprovals, eligible, blocked },
  manages,
  onPromote,
  onDemote,
}: {
  trust: Trust;
  manages: boolean;
  onPromote: () => Promise<void>;
  onDemote: () => Promise<void>;
}) => {
  const { act, busy, failed } = useAct();
  const asks = mode === "asks_first";
  const earned = Math.min(cleanApprovals, requiredApprovals);
  return (
    <>
      <span {...stylex.props(look.small, look.medium)}>{trustSays[mode]}</span>
      {asks ? (
        <>
          <Progress
            aria-label="Towards sending by itself"
            getAriaValueText={() =>
              `${earned} of ${requiredApprovals} approved`
            }
            max={requiredApprovals}
            size="sm"
            value={earned}
          />
          <span {...stylex.props(look.row, look.tiny, look.muted, styles.ends)}>
            <span>{blocked ?? "It has earned sending by itself."}</span>
            <span>{`${earned} of ${requiredApprovals}`}</span>
          </span>
        </>
      ) : (
        <Text as="p" color="muted" size="sm">
          It sends what it is sure of, and you can undo it right after.
        </Text>
      )}
      {manages && (eligible || !asks) ? (
        <span>
          <Button
            disabled={busy}
            focusableWhenDisabled
            onClick={async () => {
              await act(asks ? onPromote : onDemote);
            }}
            size="sm"
            variant="outline"
          >
            {asks ? "Let it send by itself" : "Make it ask first again"}
          </Button>
        </span>
      ) : null}
      <Failed why={failed} />
    </>
  );
};

const Policy = ({
  policy,
  waiting,
  onPolicy,
}: {
  policy: DisclosurePolicy;
  /** Drafts this makes void. */
  waiting: number;
  /** None for someone who can't change it. */
  onPolicy: ((policy: DisclosurePolicy) => Promise<void>) | undefined;
}) => {
  const { act, busy, failed } = useAct();
  return (
    <>
      <RadioGroup
        aria-label="Email to people outside"
        disabled={onPolicy === undefined || busy}
        onValueChange={(next) => {
          const to = disclosurePolicies.find((each) => each === next);
          if (to !== undefined && onPolicy !== undefined) {
            unwaited(
              act(async () => {
                await onPolicy(to);
              })
            );
          }
        }}
        value={policy}
      >
        {disclosurePolicies.map((each) => (
          <Field key={each} orientation="horizontal">
            <RadioGroupItem value={each} />
            <FieldContent>
              <FieldLabel>{policySays[each].title}</FieldLabel>
              <FieldDescription>{policySays[each].about}</FieldDescription>
            </FieldContent>
          </Field>
        ))}
      </RadioGroup>
      {waiting > 0 && onPolicy !== undefined ? (
        <Text as="p" color="muted" size="xs">
          {`Changing this makes ${waiting === 1 ? "the draft that waits" : `the ${waiting} drafts that wait`} void.`}
        </Text>
      ) : null}
      <Failed why={failed} />
    </>
  );
};

/** Stops it, or wakes it up; stopping says first what goes with it. */
const Running = ({
  teammate: { id, mood },
  port,
}: {
  teammate: Teammate;
  port: TeammatesPort;
}) => {
  const { act, busy, failed } = useAct();
  const paused = mood === "paused";
  return (
    <>
      <Text as="p" color="muted" size="sm">
        {paused
          ? "It is paused. Nothing runs, and it asks first once it wakes up."
          : "Pausing stops it at once. It asks first again, and drafts that wait become void."}
      </Text>
      <span>
        <Button
          disabled={busy}
          focusableWhenDisabled
          onClick={async () => {
            await act(async () => {
              await (paused ? port.resume(id) : port.pause(id));
            });
          }}
          size="sm"
          variant="outline"
        >
          <Icon icon={paused ? PlayIcon : PauseIcon} />
          {paused ? "Wake it up" : "Pause"}
        </Button>
      </span>
      <Failed why={failed} />
    </>
  );
};

export const Inspector = ({
  teammate,
  desk,
  page: { teammates, can },
  port,
}: {
  teammate: Teammate;
  desk: Desk;
  page: TeammatesPage;
  port: TeammatesPort;
}) => {
  const { id, name, access, waiting } = teammate;
  const { trust, playbook, routines, grants } = desk;
  const manages = access.canManage;
  const label = `Details of ${name}`;
  return (
    <PagePanel label={label}>
      <SidePanel aria-label={label}>
        <PagePanelHeader title="Details" />
        <SidePanelContent>
          <Activity desk={desk} teammate={teammate} teammates={teammates} />
          <Routines
            onTurn={
              manages && can.routines
                ? async (routine, on) => {
                    await port.setRoutine({ teammateId: id, routine, on });
                  }
                : undefined
            }
            routines={routines}
          />
          {playbook === undefined ? null : (
            <PlaybookOf
              key={id}
              onSave={
                manages
                  ? async (to) => {
                      await port.updatePlaybook({ teammateId: id, to });
                    }
                  : undefined
              }
              playbook={playbook}
            />
          )}
          <Grants grants={grants} />
          {trust === undefined ? null : (
            <>
              <SidePanelSection title="Trust">
                <div {...stylex.props(look.stack, styles.box)}>
                  <Ladder
                    manages={manages}
                    onDemote={async () => {
                      await port.demoteTrust(id);
                    }}
                    onPromote={async () => {
                      await port.promoteTrust(id);
                    }}
                    trust={trust}
                  />
                </div>
              </SidePanelSection>
              <SidePanelSection title="Email to people outside">
                <div {...stylex.props(look.stack, styles.box)}>
                  <Policy
                    onPolicy={
                      manages
                        ? async (policy) => {
                            await port.setDisclosurePolicy({
                              teammateId: id,
                              policy,
                            });
                          }
                        : undefined
                    }
                    policy={trust.policy}
                    waiting={waiting}
                  />
                </div>
              </SidePanelSection>
            </>
          )}
          {manages && trust !== undefined ? (
            <SidePanelSection title="Running">
              <div {...stylex.props(look.stack, styles.box)}>
                <Running port={port} teammate={teammate} />
              </div>
            </SidePanelSection>
          ) : null}
        </SidePanelContent>
      </SidePanel>
    </PagePanel>
  );
};
