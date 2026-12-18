import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { Heading } from "@grasp-os/ui/components/heading";
import { Input } from "@grasp-os/ui/components/input";
import { Text } from "@grasp-os/ui/components/text";
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { hueStyles } from "./character-hues.ts";
import { hueVars } from "./character.stylex.ts";
import { firstNameOf } from "./drafting.ts";
import { LookPicker } from "./look-picker.tsx";
import { look } from "./look-styles.ts";
import { pane } from "./pane-styles.ts";
import { ShadowDay } from "./shadow-day.tsx";
import { TeammateAvatar } from "./teammate-avatar.tsx";
import type {
  Idea,
  Look,
  NewTeammate,
  Person,
  Shadow,
  TeammatesPage,
} from "./teammates.ts";
import type { Act } from "./use-teammates.ts";

// Making a teammate: what it looks like, its name and what it owns, all on
// one quiet stage, with a few to start from. Then it shows, asleep, how it
// would have answered a recent email, and is woken up.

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
    alignItems: "center",
    gap: space["3"],
    width: "100%",
  },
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
  onChoose,
}: {
  ideas: readonly Idea[];
  onChoose: (idea: Idea) => void;
}) => (
  <section aria-label="Suggestions" {...stylex.props(look.stack, styles.ideas)}>
    <Text as="span" color="muted" size="xs">
      Suggestions
    </Text>
    <ul {...stylex.props(styles.ideaRow)}>
      {ideas.map((idea) => (
        <li key={idea.id}>
          <button
            onClick={() => {
              onChoose(idea);
            }}
            type="button"
            {...stylex.props(look.press, look.gives, styles.idea, focusRing)}
          >
            <TeammateAvatar look={idea.look} />
            <span {...stylex.props(look.small, look.medium)}>{idea.name}</span>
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
  owns: string;
}

const clamp = (value: number) => Math.max(-1, Math.min(1, value));

const Stage = ({
  made,
  person,
  onMake,
  onStart,
  onForMe,
}: {
  made: Made;
  /** Who it is for, where that isn't whoever makes it. */
  person: Person | undefined;
  onMake: (made: Made) => void;
  onStart: () => void;
  onForMe: () => void;
}) => {
  const [toward, setToward] = useState<{ x: number; y: number }>();
  const { name, look: drawn, owns } = made;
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
        toward={toward}
      />
      <span
        aria-hidden="true"
        {...stylex.props(hueStyles[drawn.hue], styles.ground)}
      />
      <LookPicker
        look={drawn}
        onLook={(next) => {
          onMake({ ...made, look: next });
        }}
      />
      {person === undefined ? null : (
        <Badge onRemove={onForMe} variant="secondary">
          {`For ${person.name}`}
        </Badge>
      )}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          onStart();
        }}
        {...stylex.props(styles.form)}
      >
        <Input
          aria-label="Name"
          autoComplete="off"
          onValueChange={(next) => {
            onMake({ ...made, name: next });
          }}
          placeholder="Name"
          required
          size="lg"
          value={name}
        />
        <Input
          aria-label="What should it own?"
          autoComplete="off"
          onValueChange={(next) => {
            onMake({ ...made, owns: next });
          }}
          placeholder="What should it own?"
          required
          size="lg"
          value={owns}
        />
        <Button
          disabled={name.trim() === "" || owns.trim() === ""}
          size="lg"
          type="submit"
        >
          Get started
        </Button>
      </form>
    </div>
  );
};

/** What it starts as: the one suggested for who it is for, else nothing yet. */
const firstOf = (
  listings: TeammatesPage["listings"],
  person: string | undefined
): Made => {
  const fit =
    person === undefined
      ? undefined
      : listings.find(({ fits }) => fits === person);
  return fit === undefined
    ? { name: "", look: { shape: "orb", hue: "coral" }, owns: "" }
    : { name: fit.name, look: fit.look, owns: fit.line };
};

export const Creator = ({
  page: { you, people, ideas, listings },
  forPerson,
  act,
  onMade,
}: {
  page: TeammatesPage;
  /** Who it is for, where the person came from someone's name. */
  forPerson: string | undefined;
  act: Act;
  onMade: (teammate: string, owner: string) => void;
}) => {
  const [made, setMade] = useState<Made>(() => firstOf(listings, forPerson));
  const [owner, setOwner] = useState(forPerson ?? you);
  /** What it did with a recent email; null where there was none like it. */
  const [shadow, setShadow] = useState<Shadow | null>();
  const person = people.find(({ id }) => id === owner);
  const wanted: NewTeammate = {
    name: made.name.trim(),
    look: made.look,
    owns: made.owns.trim(),
    owner,
  };
  if (shadow !== undefined) {
    return (
      <div {...stylex.props(pane.scroll, styles.root)}>
        <ShadowDay
          made={wanted}
          onBack={() => {
            setShadow(undefined);
          }}
          onWake={async () => {
            const teammate = await act(async (port) => await port.hire(wanted));
            if (teammate !== undefined) {
              onMade(teammate, owner);
            }
          }}
          shadow={shadow}
          whose={
            owner === you || person === undefined
              ? undefined
              : firstNameOf(person.name)
          }
        />
      </div>
    );
  }
  return (
    <div {...stylex.props(pane.scroll, styles.root)}>
      <Heading level={2} size="lg">
        New teammate
      </Heading>
      <Stage
        made={made}
        onForMe={() => {
          setOwner(you);
        }}
        onMake={setMade}
        onStart={() => {
          void act(async (port) => {
            setShadow(await port.shadow(wanted));
          });
        }}
        person={owner === you ? undefined : person}
      />
      <Ideas
        ideas={ideas}
        onChoose={({ name, look: drawn, owns }) => {
          setMade({ name, look: drawn, owns });
        }}
      />
    </div>
  );
};
