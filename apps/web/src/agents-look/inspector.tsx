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
import { Heading } from "@grasp-os/ui/components/heading";
import { Switch } from "@grasp-os/ui/components/switch";
import { Text } from "@grasp-os/ui/components/text";
import {
  BrainIcon,
  CalendarIcon,
  ClockIcon,
  Icon,
  MailIcon,
  PauseIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRingInset } from "@grasp-os/ui/lib/styles";
import { colors, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { mailTime } from "../home/home-mail-words.ts";
import { useMinute } from "../use-minute.ts";
import { firstNameOf } from "./drafting.ts";
import { look } from "./look-styles.ts";
import { pane } from "./pane-styles.ts";
import { Changes, Note } from "./parts.tsx";
import { ScreenCard } from "./screen-card.tsx";
import type {
  Grant,
  Playbook,
  Routine,
  Teammate,
  TeammatesPage,
  TeammateWorkflow,
  Trust,
} from "./teammates.ts";
import type { Act } from "./use-teammates.ts";
import { ruleLine } from "./writing.ts";

// A teammate's details beside its thread: what it has before it now, what
// it does at set times, and behind a line each how it works, how far it may
// go, what it reads and the workflows it is in.

const styles = stylex.create({
  top: { display: "flex", alignItems: "center", minHeight: "3.5rem" },
  body: { gap: space["5"], paddingInline: space["4"] },
  end: { paddingBlockEnd: space["6"] },
  section: { gap: space["1"] },
  // The rows' own room hangs out past the column's edge, so their words stand on it.
  rows: { marginInline: `calc(-1 * ${space["2"]})` },
  routine: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    width: "100%",
    paddingBlock: space["2"],
    paddingInline: space["2"],
    borderRadius: radius.base,
    cornerShape: radius.shape,
  },
  locked: { cursor: "default" },
  words: { gap: "0.125rem" },
  trigger: {
    display: "flex",
    flexGrow: 1,
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["3"],
    minWidth: 0,
    marginInlineEnd: space["2"],
  },
  about: { fontWeight: "normal" },
  panel: {
    gap: space["3"],
    paddingBlockStart: space["1"],
    paddingBlockEnd: space["3"],
    color: colors.foreground,
  },
  rules: { gap: space["2"] },
  change: { gap: space["2"] },
  pills: { display: "flex", flexWrap: "wrap", gap: space["2"] },
  flows: { gap: space["4"] },
  flow: { gap: space["1"] },
  steps: { columnGap: space["1"], flexWrap: "wrap" },
});

const RoutineRow = ({
  routine: { name, when, on },
  own,
  onToggle,
}: {
  routine: Routine;
  own: boolean;
  onToggle: () => void;
}) => (
  <li>
    <button
      aria-checked={on}
      aria-disabled={own ? undefined : true}
      aria-label={name}
      onClick={own ? onToggle : undefined}
      role="switch"
      type="button"
      {...stylex.props(
        look.press,
        own ? look.lights : styles.locked,
        styles.routine,
        focusRingInset
      )}
    >
      <span {...stylex.props(look.quietIcon)}>
        <Icon icon={on ? ClockIcon : PauseIcon} />
      </span>
      <span {...stylex.props(look.stack, look.grow, styles.words)}>
        <span {...stylex.props(look.small, !on && look.muted)}>{name}</span>
        <span {...stylex.props(look.tiny, look.muted)}>
          {on ? when : "Paused"}
        </span>
      </span>
    </button>
  </li>
);

/** One line that opens on what it is about. */
const Row = ({
  name,
  about,
  open,
  onOpen,
  children,
}: {
  name: string;
  /** How it stands, in a word or two. */
  about: string;
  open?: boolean;
  onOpen?: (open: boolean) => void;
  children: ReactNode;
}) => (
  <Collapsible
    {...(open === undefined ? {} : { open })}
    {...(onOpen === undefined ? {} : { onOpenChange: onOpen })}
  >
    <CollapsibleTrigger>
      <span {...stylex.props(styles.trigger)}>
        <span>{name}</span>
        <span {...stylex.props(look.tiny, look.muted, styles.about)}>
          {about}
        </span>
      </span>
    </CollapsibleTrigger>
    <CollapsibleContent asChild>
      <div>
        <div {...stylex.props(look.stack, look.small, styles.panel)}>
          {children}
        </div>
      </div>
    </CollapsibleContent>
  </Collapsible>
);

const PlaybookRow = ({
  playbook: { version, rules, history },
}: {
  playbook: Playbook;
}) => {
  // Taught something while it stands here, it opens on what changed.
  const now = useMinute();
  const [seen, setSeen] = useState(version);
  const [open, setOpen] = useState(false);
  if (version !== seen) {
    setSeen(version);
    setOpen(true);
  }
  const [last] = history;
  return (
    <Row
      about={`Version ${version}`}
      name="Playbook"
      onOpen={setOpen}
      open={open}
    >
      {last === undefined || last.changes.length === 0 ? null : (
        <div {...stylex.props(look.stack, styles.change)}>
          <Text as="span" color="muted" size="xs">
            {`Changed by ${last.by}, ${mailTime(last.at, now)}`}
          </Text>
          <Changes changes={last.changes} />
        </div>
      )}
      <ol {...stylex.props(look.list, styles.rules)}>
        {rules.map((rule) => (
          <li key={rule.id}>{ruleLine(rule)}</li>
        ))}
      </ol>
    </Row>
  );
};

const trustSays = ({ sends, external }: Trust): string => {
  if (!sends) {
    return "Asks first";
  }
  return external ? "Sends to anyone" : "Sends to colleagues";
};

const TrustRow = ({
  trust,
  own,
  onTrust,
}: {
  trust: Trust;
  own: boolean;
  onTrust: (trust: Trust) => void;
}) => (
  <Row about={trustSays(trust)} name="Trust">
    <Field disabled={!own} orientation="horizontal">
      <FieldContent>
        <FieldLabel>Send without asking</FieldLabel>
        <FieldDescription>
          {trust.sends ? "It sends by itself." : "It drafts. You say yes."}
        </FieldDescription>
      </FieldContent>
      <Switch
        checked={trust.sends}
        onCheckedChange={(sends) => {
          onTrust({ ...trust, sends });
        }}
      />
    </Field>
    <Field disabled={!own || !trust.sends} orientation="horizontal">
      <FieldContent>
        <FieldLabel>To people outside too</FieldLabel>
        <FieldDescription>
          {trust.sends && trust.external
            ? "Customers and partners as well."
            : "Outside the company, it asks you."}
        </FieldDescription>
      </FieldContent>
      <Switch
        checked={trust.sends && trust.external}
        onCheckedChange={(external) => {
          onTrust({ ...trust, external });
        }}
      />
    </Field>
  </Row>
);

const grantIcons = {
  brain: BrainIcon,
  calendar: CalendarIcon,
  mail: MailIcon,
} as const;

const AccessRow = ({ grants }: { grants: readonly Grant[] }) => (
  <Row about={String(grants.length)} name="Access">
    <ul
      // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
      role="list"
      {...stylex.props(look.list, styles.pills)}
    >
      {grants.map(({ id, kind, name, reach }) => (
        <li key={id}>
          <Note
            about={reach}
            ground={kind === "mail" ? "channel" : kind}
            icon={grantIcons[kind]}
            says={name}
          />
        </li>
      ))}
    </ul>
  </Row>
);

const Flows = ({
  title,
  flows,
}: {
  title: string;
  flows: readonly TeammateWorkflow[];
}) =>
  flows.length === 0 ? null : (
    <div {...stylex.props(look.stack, styles.change)}>
      <Text as="span" color="muted" size="xs">
        {title}
      </Text>
      {flows.map(({ id, name, line, steps }) => (
        <div key={id} {...stylex.props(look.stack, styles.flow)}>
          <span {...stylex.props(look.medium)}>{name}</span>
          <span {...stylex.props(look.row, look.tiny, styles.steps)}>
            {steps.map(({ text, own }, index) => (
              <span key={text} {...stylex.props(!own && look.muted)}>
                {index === 0 ? text : `→ ${text}`}
              </span>
            ))}
          </span>
          <span {...stylex.props(look.tiny, look.muted)}>{line}</span>
        </div>
      ))}
    </div>
  );

export const Inspector = ({
  page: { you, people },
  teammate,
  act,
}: {
  page: TeammatesPage;
  teammate: Teammate;
  act: Act;
}) => {
  const { id, name, owner, generation, playbook, routines, trust } = teammate;
  const { grants, runs, stepOf } = teammate;
  const own = owner === you;
  const person = people.find((each) => each.id === owner);
  return (
    <aside
      aria-label={`${name}’s details`}
      {...stylex.props(pane.scroll, pane.details)}
    >
      <div {...stylex.props(look.stack, styles.body, styles.end)}>
        <section {...stylex.props(look.stack)}>
          <div {...stylex.props(styles.top)}>
            <Heading level={3} size="2xs">
              {`${name}’s screen`}
            </Heading>
          </div>
          <ScreenCard teammate={teammate} />
        </section>
        {routines.length === 0 ? null : (
          <section {...stylex.props(look.stack, styles.section)}>
            <Heading level={3} size="2xs">
              Routines
            </Heading>
            <ul {...stylex.props(look.list, styles.rows)}>
              {routines.map((routine) => (
                <RoutineRow
                  key={routine.id}
                  onToggle={() => {
                    void act(async (port) => {
                      await port.setRoutine({
                        teammate: id,
                        generation,
                        routine: routine.id,
                        on: !routine.on,
                      });
                    });
                  }}
                  own={own}
                  routine={routine}
                />
              ))}
            </ul>
          </section>
        )}
        <div {...stylex.props(look.stack)}>
          <PlaybookRow playbook={playbook} />
          <TrustRow
            onTrust={(next) => {
              void act(async (port) => {
                await port.setTrust({ teammate: id, generation, trust: next });
              });
            }}
            own={own}
            trust={trust}
          />
          <AccessRow grants={grants} />
          {runs.length + stepOf.length === 0 ? null : (
            <Row about={String(runs.length + stepOf.length)} name="Workflows">
              <Flows flows={runs} title="It runs" />
              <Flows flows={stepOf} title="It is a step in" />
            </Row>
          )}
        </div>
        {own || person === undefined ? null : (
          <Text color="muted" size="xs">
            {`It works for ${person.name}. Only ${firstNameOf(person.name)} can change this.`}
          </Text>
        )}
      </div>
    </aside>
  );
};
