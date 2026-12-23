import type { Input } from "@grasp-os/shared/teammates";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Field, FieldGroup, FieldLabel } from "@grasp-os/ui/components/field";
import { Heading } from "@grasp-os/ui/components/heading";
import { Input as TextInput } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { media, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { prose, surface } from "../home/home-mail-styles.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useCore } from "../use-core.ts";
import { Why } from "../why-tooltip.tsx";
import { hueStyles } from "./character-hues.ts";
import { hueVars } from "./character.stylex.ts";
import type { Person } from "./company.tsx";
import { beginWith } from "./composer.tsx";
import { useJobs } from "./jobs.ts";
import type { Job } from "./jobs.ts";
import { useKept } from "./kept.ts";
import { LookPicker } from "./look-picker.tsx";
import { look } from "./look-styles.ts";
import type { Look } from "./look.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import type { Listed } from "./pages.tsx";
import { Failed, Heroes } from "./parts.tsx";
import { PersonSelect } from "./person-select.tsx";
import { tellDesks } from "./sync.ts";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import type { Whom } from "./whom.ts";

// Making a teammate: choose a job by its face, then meet it, on one quiet
// stage, where its look and name can be changed. That is all it takes. A
// try on a made-up message is there for who wants one, and no change of
// look or name takes its answer away.

const styles = stylex.create({
  root: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    boxSizing: "border-box",
    // Whatever room is left stands evenly over and under it, and is none when it runs out.
    "::before": { content: "''", flexGrow: 1 },
    "::after": { content: "''", flexGrow: 1 },
  },
  stage: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "26rem",
    gap: space["5"],
    paddingInline: space["4"],
    paddingBlock: space["4"],
  },
  // The light it throws under itself, floating.
  ground: {
    width: "7rem",
    height: space["3"],
    marginBlockStart: `calc(-1 * ${space["2"]})`,
    borderRadius: radius.circle,
    opacity: 0.35,
    backgroundImage: {
      default: `radial-gradient(closest-side, ${hueVars.body}, transparent)`,
      [media.forcedColors]: "none",
    },
  },
  hello: { alignItems: "center", gap: space["1"], textAlign: "center" },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space["5"],
    width: "100%",
  },
  start: { alignSelf: "center" },
  try: { marginInline: "auto" },
  sample: { gap: space["3"], paddingBlockStart: space["3"] },
  answer: { padding: space["4"] },
  choose: { gap: space["6"], paddingBlockStart: space["4"] },
});

interface Made {
  name: string;
  look: Look;
  owner: Whom;
  /** Core makes it once by this key, however often it is asked. */
  key: string;
}

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

/** Its face, whose eyes follow the pointer over it where motion is welcome. */
const Face = ({
  drawn,
  onLook,
}: {
  drawn: Look;
  onLook: (look: Look) => void;
}) => {
  const [toward, setToward] = useState<{ x: number; y: number }>();
  const still = useReducedMotion();
  return (
    <div
      onPointerLeave={() => {
        setToward(undefined);
      }}
      onPointerMove={({ currentTarget, clientX, clientY }) => {
        const { left, top, width } = currentTarget.getBoundingClientRect();
        // Its face is about a third of the stage's width under the top.
        setToward({
          x: clamp(((clientX - left) / width - 0.5) * 2),
          y: clamp((clientY - top) / (width * 0.35) - 1),
        });
      }}
      {...stylex.props(styles.stage)}
    >
      <TeammateAvatar
        look={drawn}
        pops
        size="hero"
        toward={still ? undefined : toward}
      />
      <span
        aria-hidden="true"
        {...stylex.props(hueStyles[drawn.hue], styles.ground)}
      />
      <LookPicker look={drawn} onLook={onLook} />
    </div>
  );
};

/** A made-up message, and what it would write back: for who wants to see one first. */
const Sample = ({ job, setup }: { job: Job; setup: () => Input<"create"> }) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const [message, setMessage] = useState(job.sample.message);
  const [answer, setAnswer] = useState<string>();
  const [none, setNone] = useState(false);
  const { name } = job;
  const why = none ? t`${name} couldn’t write this one. Try again.` : failure;
  return (
    <Collapsible fitContent variant="plain">
      <CollapsibleTrigger style={styles.try} weight="normal">
        <Trans>Try a sample</Trans>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div {...stylex.props(look.stack, styles.sample)}>
          <Textarea
            aria-label={t`A customer’s message`}
            onValueChange={setMessage}
            readOnly={busy}
            rows={2}
            value={message}
          />
          <span>
            <Button
              disabled={busy || message.trim() === ""}
              focusableWhenDisabled
              onClick={async () => {
                setNone(false);
                await run(async (session) => {
                  const {
                    key: _key,
                    ownerId: _owner,
                    backupId: _backup,
                    ...made
                  } = setup();
                  const result = await session.teammates.rehearse({
                    setup: made,
                    sample: {
                      to: "buyer@example.com",
                      subject: job.sample.subject,
                      message,
                    },
                  });
                  setAnswer(
                    result.outcome === "written" ? result.body : undefined
                  );
                  setNone(result.outcome !== "written");
                });
              }}
              size="sm"
              status={busy ? "loading" : "idle"}
              variant="outline"
            >
              <Trans>See the reply</Trans>
            </Button>
          </span>
          <output>
            {answer === undefined ? null : (
              <div
                {...stylex.props(
                  surface.block,
                  surface.outgoing,
                  styles.answer,
                  fadeIn
                )}
              >
                <p {...stylex.props(prose.text)}>{answer}</p>
              </div>
            )}
          </output>
          <Failed why={why} />
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
};

const Meet = ({
  job,
  people,
  admin,
  you,
  owner: first,
}: {
  job: Job;
  people: Listed<Person>;
  admin: boolean;
  you: string;
  owner: Whom;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const navigate = useNavigate();
  const { busy, failure, run } = useCoreAction();
  // oxlint-disable-next-line react/hook-use-state -- made once, never set
  const [fresh] = useState<Made>(() => ({
    name: job.name,
    look: job.look,
    owner: first,
    key: crypto.randomUUID(),
  }));
  const [begun, setBegun] = useKept<Made>(`new ${job.starter} ${first.userId}`);
  const made = begun ?? fresh;
  const { name, look: drawn, owner } = made;
  const change = (next: Partial<Made>) => {
    setBegun({ ...made, ...next, key: crypto.randomUUID() });
  };
  const held = name.trim() === "" ? t`Give it a name first.` : undefined;
  const setup = (): Input<"create"> => ({
    name: name.trim() === "" ? job.name : name.trim(),
    role: job.role,
    ...drawn,
    starter: job.starter,
    playbook: job.playbook,
    outsideMail: "review",
    key: made.key,
    ...(owner.userId === you ? {} : { ownerId: owner.userId }),
  });
  const create = async () => {
    const created = await run(
      async (session) => await session.teammates.create(setup()),
      undefined,
      { repeatable: true }
    );
    if (created !== undefined) {
      setBegun(undefined);
      beginWith(core, created.teammateId);
      await navigate({
        to: "/teammates",
        search: { item: created.teammateId },
      });
      void tellDesks();
    }
  };
  return (
    <>
      <Face
        drawn={drawn}
        onLook={(next) => {
          change({ look: next });
        }}
      />
      <div {...stylex.props(styles.stage)}>
        <div {...stylex.props(look.stack, styles.hello)}>
          <Heading level={2} size="lg">
            {name.trim() === "" ? t`Hi!` : t`Hi, I’m ${name}.`}
          </Heading>
          <Text as="p" color="muted" size="sm">
            {job.hello}
          </Text>
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (held === undefined && !busy) {
              void create();
            }
          }}
          {...stylex.props(styles.form)}
        >
          <FieldGroup>
            <Field>
              <FieldLabel>
                <Trans>Name</Trans>
              </FieldLabel>
              <TextInput
                autoComplete="off"
                maxLength={60}
                onValueChange={(next) => {
                  change({ name: next });
                }}
                readOnly={busy}
                value={name}
              />
            </Field>
            {admin && (people.unread === true || people.items.length > 1) ? (
              <Field>
                <FieldLabel>
                  <Trans>Works for</Trans>
                </FieldLabel>
                <PersonSelect
                  chosen={owner}
                  onChoose={(person) => {
                    change({ owner: person ?? owner });
                  }}
                  people={people}
                />
              </Field>
            ) : null}
          </FieldGroup>
          <Why why={held}>
            <Button
              disabled={held !== undefined || busy}
              focusableWhenDisabled
              size="lg"
              status={busy ? "loading" : "idle"}
              style={styles.start}
              type="submit"
            >
              <Trans>Get started</Trans>
            </Button>
          </Why>
          <Failed why={failure} />
          {/* A quote needs a price list, which its first real request brings. */}
          {job.starter === "quotes" ? null : <Sample job={job} setup={setup} />}
        </form>
      </div>
    </>
  );
};

export const Creator = ({
  from,
  owner,
  people,
  admin,
  you,
}: {
  /** The job it has; none yet, and it is chosen first. */
  from: Job["starter"] | undefined;
  /** Whom it is made for. */
  owner: Whom | undefined;
  people: Listed<Person>;
  admin: boolean;
  you: string;
}) => {
  const { t } = useLingui();
  const job = useJobs().find(({ starter }) => starter === from);
  return (
    <>
      <PageBar title={t`New teammate`} />
      {job === undefined ? (
        <div {...stylex.props(pageStyles.scroll)}>
          <div {...stylex.props(look.stack, pageStyles.wide, styles.choose)}>
            <Text as="p" size="lg">
              <Trans>What should it do for you?</Trans>
            </Text>
            <Heroes owner={owner?.userId} />
          </div>
        </div>
      ) : (
        <div {...stylex.props(pageStyles.scroll, styles.root)}>
          <Meet
            admin={admin}
            job={job}
            key={`${job.starter} ${owner?.userId ?? you}`}
            owner={owner ?? { userId: you, name: t`You` }}
            people={people}
            you={you}
          />
        </div>
      )}
    </>
  );
};
