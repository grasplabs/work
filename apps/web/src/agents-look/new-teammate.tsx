import { Button } from "@grasp-os/ui/components/button";
import {
  InputGroup,
  InputGroupButton,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import { Toggle } from "@grasp-os/ui/components/toggle";
import { ArrowRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { formatList } from "../format.ts";
import { PillTabs } from "../frame/pill-tabs.tsx";
import { arrival } from "../home/collapsible-section.tsx";
import { layout, prose, surface } from "../home/home-mail-styles.ts";
import { look } from "./look-styles.ts";
import { Cites, ReplyText } from "./parts.tsx";
import type { Doing } from "./parts.tsx";
import { PresenceHead } from "./presence-head.tsx";
import type { Job, Shadow, ShadowThread } from "./teammates.ts";
import type { Act } from "./use-teammates.ts";

// A new teammate, proof first: the person names a job, and sees at once what
// the teammate would have written to their own recent customers, beside what
// they sent themselves. Nothing is set up and nothing goes out. One press
// wakes it, and it starts by asking first.

const beside = "@container (width >= 38rem)";

const styles = stylex.create({
  pick: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingBlock: space["4"],
  },
  tabs: { marginInline: space["4"], marginBlockStart: space["1"] },
  threads: { marginBlockStart: space["1"] },
  room: { containerType: "inline-size", minWidth: 0 },
  sides: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "minmax(0, 1fr) minmax(0, 1fr)",
    },
    alignItems: "start",
    gap: space["2"],
  },
  side: { gap: space["3"], padding: space["4"] },
  sideHead: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: space["2"],
  },
  terms: { paddingBlock: space["4"] },
});

/** What the person sent, and what the teammate would have, to the same email. */
const Comparison = ({
  thread: { mail, sent, sentAfter, wrote, gain },
}: {
  thread: ShadowThread;
}) => (
  <div {...stylex.props(look.stack)}>
    <div {...stylex.props(surface.block, surface.raised)}>
      <div {...stylex.props(look.stack, look.pad, layout.edge)}>
        <Text color="muted" size="sm">
          {`${mail.from} wrote`}
        </Text>
        <p {...stylex.props(prose.text)}>{mail.text}</p>
      </div>
    </div>
    <div {...stylex.props(styles.sides)}>
      <section
        aria-label="What you sent"
        {...stylex.props(surface.block, surface.raised, styles.side)}
      >
        <div {...stylex.props(styles.sideHead)}>
          <Text color="default" size="sm" weight="medium">
            What you sent
          </Text>
          <Text color="muted" size="xs">
            {sentAfter}
          </Text>
        </div>
        <p {...stylex.props(prose.text)}>{sent}</p>
      </section>
      <section
        aria-label="What this teammate would have written"
        {...stylex.props(surface.block, surface.outgoing, styles.side)}
      >
        <div {...stylex.props(styles.sideHead)}>
          <Text color="default" size="sm" weight="medium">
            What this teammate would have written
          </Text>
        </div>
        <ReplyText cites={wrote.cites} text={wrote.text} />
      </section>
    </div>
    <div {...stylex.props(look.stack, look.onTray)}>
      <Cites cites={wrote.cites} />
      <Text color="muted" size="sm">
        {gain}
      </Text>
    </div>
  </div>
);

/** The job: one of those on offer, or a plain sentence. */
const PickJob = ({
  jobs,
  picked,
  onAsk,
}: {
  jobs: readonly Job[];
  picked: string | undefined;
  onAsk: (ask: string) => void;
}) => {
  const [sentence, setSentence] = useState("");
  return (
    <div {...stylex.props(surface.block, surface.raised)}>
      <div {...stylex.props(styles.pick, layout.edge)}>
        {jobs.length === 0 ? null : (
          <fieldset aria-label="Jobs" {...stylex.props(look.pills)}>
            {jobs.map(({ id, ask }) => (
              <Toggle
                key={id}
                onPressedChange={() => {
                  onAsk(id);
                }}
                pressed={id === picked}
                size="sm"
                variant="outline"
              >
                {ask}
              </Toggle>
            ))}
          </fieldset>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (sentence.trim() !== "") {
              onAsk(sentence);
            }
          }}
        >
          <InputGroup>
            <InputGroupInput
              aria-label="The job, in your own words"
              autoComplete="off"
              onValueChange={setSentence}
              placeholder="Or say it yourself: remind customers who pay late"
              value={sentence}
            />
            <InputGroupButton aria-label="Show me" size="icon-xs" type="submit">
              <Icon icon={ArrowRightIcon} />
            </InputGroupButton>
          </InputGroup>
        </form>
      </div>
    </div>
  );
};

const saysOf = (awake: boolean, shadow: Shadow | null | undefined): string => {
  if (awake) {
    return "Hi Ruben, I’m awake. You read everything I write before it goes out.";
  }
  if (shadow === undefined) {
    return "What should I take off your plate?";
  }
  return shadow === null
    ? "I found no recent customer email about that. Say which emails it should answer, or pick a job."
    : "Still asleep. Beside each reply you sent is the one it would have written.";
};

/** The one press that wakes it, and then the way to its desk. */
const Wake = ({
  made,
  onWake,
  onStir,
  onMeet,
}: {
  made: string | undefined;
  onWake: () => void;
  /** Whether the pointer or focus is on it. */
  onStir: (stirring: boolean) => void;
  onMeet: (teammate: string) => void;
}) =>
  made === undefined ? (
    <Button
      onBlur={() => {
        onStir(false);
      }}
      onClick={onWake}
      onFocus={() => {
        onStir(true);
      }}
      onPointerEnter={() => {
        onStir(true);
      }}
      onPointerLeave={() => {
        onStir(false);
      }}
      size="sm"
    >
      Wake it up
    </Button>
  ) : (
    <Button
      onClick={() => {
        onMeet(made);
      }}
      size="sm"
    >
      Go to its desk
    </Button>
  );

/** What it does as it goes: it listens for a job, thinks along, and wakes. */
const doingNow = (
  awake: boolean,
  shadow: Shadow | null | undefined,
  stirring: boolean
): Doing => {
  if (awake) {
    return "pleased";
  }
  if (shadow === undefined || shadow === null) {
    return "waiting";
  }
  return stirring ? "waiting" : "paused";
};

export const NewTeammate = ({
  jobs,
  act,
  onMeet,
}: {
  jobs: readonly Job[];
  act: Act;
  /** To the desk of the one just made. */
  onMeet: (teammate: string) => void;
}) => {
  /** What it showed; null when no thread fits the job. */
  const [shadow, setShadow] = useState<Shadow | null>();
  const [at, setAt] = useState("0");
  /** The pointer or focus is on the button that wakes it: it stirs. */
  const [stirring, setStirring] = useState(false);
  const [made, setMade] = useState<string>();
  const awake = made !== undefined;
  const ask = async (words: string) => {
    const given = await act(async (port) => await port.shadow(words));
    if (given.went) {
      setShadow(given.value);
      setAt("0");
    }
  };
  const wake = async (job: string) => {
    const given = await act(async (port) => await port.hire(job));
    if (given.went) {
      setMade(given.value);
    }
  };
  const proof = shadow ?? undefined;
  const thread = proof?.threads[Number(at)];
  const line = saysOf(awake, shadow);
  return (
    <article aria-label="New teammate" {...stylex.props(surface.tray)}>
      <PresenceHead
        doing={doingNow(awake, shadow, stirring)}
        end={
          proof === undefined ? undefined : (
            <Wake
              made={made}
              onMeet={onMeet}
              onStir={setStirring}
              onWake={() => {
                void wake(proof.job.id);
              }}
            />
          )
        }
        lines={[line]}
        name={proof?.job.name ?? "New teammate"}
        palette={proof?.job.palette ?? "meadow"}
        state={
          awake ? "Awake, and asks first" : "Shadow mode: nothing goes out"
        }
      />
      {awake ? null : (
        <PickJob
          jobs={jobs}
          onAsk={(words) => {
            void ask(words);
          }}
          picked={proof?.job.id}
        />
      )}
      {proof === undefined || thread === undefined ? null : (
        <div
          key={proof.job.id}
          {...stylex.props(look.stack, styles.room, arrival.rise)}
        >
          {awake ? null : (
            <PillTabs
              label="Recent customer threads"
              onChange={setAt}
              panelStyle={styles.threads}
              style={styles.tabs}
              tabs={proof.threads.map(({ mail }, index) => ({
                value: String(index),
                label: mail.from,
              }))}
              value={at}
            >
              <Comparison key={thread.mail.id} thread={thread} />
            </PillTabs>
          )}
          <div {...stylex.props(surface.block, surface.raised)}>
            <div {...stylex.props(styles.terms, layout.edge)}>
              <Text color="default" size="sm">
                {awake
                  ? "It asks first, so nothing goes out without your yes."
                  : "It starts by asking first, so nothing goes out without your yes."}
              </Text>
              <Text color="muted" size="sm">
                {`It may see: ${formatList(proof.grants.map(({ name }) => name))}. Never your personal Brain or private mail.`}
              </Text>
            </div>
          </div>
        </div>
      )}
    </article>
  );
};
