import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import { Textarea } from "@grasp-os/ui/components/textarea";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { hueStyles } from "./character-hues.ts";
import { hueVars } from "./character.stylex.ts";
import { firstNameOf } from "./drafting.ts";
import { LookPicker } from "./look-picker.tsx";
import { look } from "./look-styles.ts";
import { PageBar } from "./page-bar.tsx";
import { page as pageStyles } from "./page-styles.ts";
import { Failed } from "./parts.tsx";
import { ShadowDay } from "./shadow-day.tsx";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import { handleFrom, handlePattern, lookFrom } from "./teammates.ts";
import type {
  Idea,
  Look,
  NewTeammate,
  Person,
  Shadow,
  TeammatesPage,
  TeammatesPort,
} from "./teammates.ts";
import { unwaited, useAct } from "./use-act.ts";

// Making a teammate: what it looks like, its name and address, what it owns
// and how it should work, all on one quiet stage, with a few to start from.
// Then it shows, asleep, how it would have answered a recent email, and is
// woken up.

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
    paddingBlock: space["6"],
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
  form: {
    display: "flex",
    flexDirection: "column",
    gap: space["5"],
    width: "100%",
  },
  start: { alignSelf: "center" },
  ideas: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "62rem",
    gap: space["3"],
    paddingInline: space["4"],
    paddingBlockEnd: space["6"],
  },
  ideaRow: {
    display: "grid",
    gridAutoFlow: "column",
    gridAutoColumns: "minmax(10rem, 1fr)",
    gap: space["2"],
    margin: 0,
    // The ring round the first card in focus is never cut off.
    padding: space["1"],
    marginInline: `calc(-1 * ${space["1"]})`,
    listStyleType: "none",
    overflowX: "auto",
    scrollbarWidth: "none",
  },
  idea: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
    width: "100%",
    height: "100%",
    padding: space["3"],
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: {
      default: colors.border,
      ":hover": { default: null, [media.hover]: colors.borderStrongColor },
    },
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    transitionProperty: "border-color, transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
});

/** A few to start from: a press fills the stage in. */
const Ideas = ({
  ideas,
  busy,
  onChoose,
}: {
  ideas: readonly Idea[];
  busy: boolean;
  onChoose: (idea: Idea) => void;
}) =>
  ideas.length === 0 ? null : (
    <section
      aria-label="Suggestions"
      {...stylex.props(look.stack, styles.ideas)}
    >
      <Text as="span" color="muted" size="xs">
        Suggestions
      </Text>
      <ul
        // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- Safari drops a list's role once its markers are hidden
        role="list"
        {...stylex.props(styles.ideaRow)}
      >
        {ideas.map((idea) => (
          <li key={idea.id}>
            <button
              disabled={busy}
              onClick={() => {
                onChoose(idea);
              }}
              type="button"
              {...stylex.props(look.press, look.gives, styles.idea, focusRing)}
            >
              <TeammateAvatar look={idea.look} />
              <span {...stylex.props(look.small, look.medium)}>
                {idea.name}
              </span>
              <span {...stylex.props(look.tiny, look.muted)}>{idea.line}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );

interface Made {
  name: string;
  look: Look;
  role: string;
  /** As the person wrote it; undefined while it follows the name. */
  handle: string | undefined;
  instructions: string;
}

/** What it starts as: the one suggested for who it is for, else nothing yet. */
const firstOf = (
  listings: TeammatesPage["listings"],
  person: string | undefined
): Made => {
  const fit =
    person === undefined
      ? undefined
      : listings.find(({ fits }) => fits === person);
  return {
    name: fit?.name ?? "",
    look: fit?.look ?? { shape: "orb", hue: "coral" },
    role: fit?.line ?? "",
    handle: undefined,
    instructions: "",
  };
};

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

/** Its face, whose eyes follow the pointer over it where motion is welcome. */
const Face = ({
  drawn,
  person,
  onLook,
}: {
  drawn: Look;
  person: Person | undefined;
  /** None where its look follows from its handle. */
  onLook: ((look: Look) => void) | undefined;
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
        owner={person}
        pops
        size="hero"
        toward={still ? undefined : toward}
      />
      <span
        aria-hidden="true"
        {...stylex.props(hueStyles[drawn.hue], styles.ground)}
      />
      {onLook === undefined ? null : (
        <LookPicker look={drawn} onLook={onLook} />
      )}
    </div>
  );
};

/** Why `handle` can't be its address; undefined when it can, or none is written yet. */
const problemWith = (
  handle: string,
  taken: readonly string[]
): string | undefined => {
  if (handle === "") {
    return undefined;
  }
  if (!handlePattern.test(handle)) {
    return "Start with a letter, and use only small letters, digits and dashes.";
  }
  return taken.includes(handle)
    ? "Another teammate has this one. Choose another."
    : undefined;
};

const Form = ({
  made,
  handle,
  problem,
  mailDomain,
  busy,
  onMake,
  onStart,
}: {
  made: Made;
  handle: string;
  problem: string | undefined;
  mailDomain: string | undefined;
  busy: boolean;
  onMake: (made: Made) => void;
  onStart: () => Promise<void>;
}) => {
  const { name, role, instructions } = made;
  const ready =
    name.trim() !== "" &&
    role.trim() !== "" &&
    handle !== "" &&
    problem === undefined;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) {
          unwaited(onStart());
        }
      }}
      {...stylex.props(styles.form)}
    >
      <FieldGroup>
        <Field>
          <FieldLabel>Name</FieldLabel>
          <Input
            autoComplete="off"
            onValueChange={(next) => {
              onMake({ ...made, name: next });
            }}
            readOnly={busy}
            required
            value={name}
          />
        </Field>
        <Field>
          <FieldLabel>What should it own?</FieldLabel>
          <Input
            autoComplete="off"
            onValueChange={(next) => {
              onMake({ ...made, role: next });
            }}
            placeholder="Answer customer email"
            readOnly={busy}
            required
            value={role}
          />
        </Field>
        <Field data-invalid={problem !== undefined}>
          <FieldLabel>Email handle</FieldLabel>
          <InputGroup>
            <InputGroupInput
              autoCapitalize="none"
              autoComplete="off"
              onValueChange={(next) => {
                onMake({ ...made, handle: next.trim().toLowerCase() });
              }}
              readOnly={busy}
              required
              spellCheck={false}
              value={handle}
            />
            {mailDomain === undefined ? null : (
              <InputGroupAddon align="inline-end">
                <InputGroupText>{`@${mailDomain}`}</InputGroupText>
              </InputGroupAddon>
            )}
          </InputGroup>
          {problem === undefined ? null : (
            <FieldError match>{problem}</FieldError>
          )}
        </Field>
        <Field>
          <FieldLabel>How should it work?</FieldLabel>
          <Textarea
            onValueChange={(next) => {
              onMake({ ...made, instructions: next });
            }}
            readOnly={busy}
            rows={3}
            value={instructions}
          />
          <FieldDescription>
            One rule a line. You can change them at any time.
          </FieldDescription>
        </Field>
      </FieldGroup>
      <Button
        disabled={!ready || busy}
        focusableWhenDisabled
        size="lg"
        style={styles.start}
        type="submit"
      >
        {busy ? "One moment…" : "Get started"}
      </Button>
    </form>
  );
};

export const Creator = ({
  page: { you, people, teammates, ideas, listings, mailDomain, can },
  forPerson,
  port,
  onMade,
  onBack,
}: {
  page: TeammatesPage;
  /** Who it starts out being made for. */
  forPerson: string;
  port: TeammatesPort;
  onMade: (teammate: string) => void;
  onBack: () => void;
}) => {
  const [made, setMade] = useState<Made>(() =>
    firstOf(listings, forPerson === you ? undefined : forPerson)
  );
  const [owner, setOwner] = useState(forPerson);
  /** What it did with a recent email; null where there was none like it. */
  const [shadow, setShadow] = useState<Shadow | null>();
  const { act, busy, failed } = useAct();
  const person =
    owner === you ? undefined : people.find(({ id }) => id === owner);
  const taken = teammates.map(({ handle }) => handle);
  const handle = made.handle ?? handleFrom(made.name, taken);
  const drawn = can.look ? made.look : lookFrom(handle);
  const wanted: NewTeammate = {
    name: made.name.trim(),
    look: drawn,
    role: made.role.trim(),
    handle,
    instructions: made.instructions.trim(),
    owner,
  };
  const bar = (
    <PageBar
      onBack={onBack}
      preview={port.mode === "preview"}
      title="New teammate"
    />
  );
  if (shadow !== undefined) {
    return (
      <>
        {bar}
        <div {...stylex.props(pageStyles.scroll, styles.root)}>
          <ShadowDay
            made={wanted}
            onBack={() => {
              setShadow(undefined);
            }}
            onWake={async () => {
              onMade(await port.create(wanted));
            }}
            shadow={shadow}
            whose={person === undefined ? undefined : firstNameOf(person.name)}
          />
        </div>
      </>
    );
  }
  return (
    <>
      {bar}
      <div {...stylex.props(pageStyles.scroll, styles.root)}>
        <Face
          drawn={drawn}
          onLook={
            can.look
              ? (next) => {
                  setMade((before) => ({ ...before, look: next }));
                }
              : undefined
          }
          person={person}
        />
        {person === undefined ? null : (
          <Badge
            onRemove={() => {
              setOwner(you);
            }}
            variant="secondary"
          >
            {`For ${person.name}`}
          </Badge>
        )}
        <div {...stylex.props(styles.stage)}>
          <Form
            busy={busy}
            handle={handle}
            made={made}
            mailDomain={mailDomain}
            onMake={setMade}
            onStart={async () => {
              await act(async () => {
                setShadow(can.shadow ? await port.shadow(wanted) : null);
              });
            }}
            problem={problemWith(handle, taken)}
          />
          <Failed why={failed} />
        </div>
        <Ideas
          busy={busy}
          ideas={ideas}
          onChoose={({ name, look: next, owns }) => {
            setMade((before) => ({
              ...before,
              name,
              look: next,
              role: owns,
              handle: undefined,
            }));
          }}
        />
      </div>
    </>
  );
};
