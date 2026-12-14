import type { Agent } from "@grasp-os/shared/agents";
import type { ChatAsked } from "@grasp-os/shared/chat";
import {
  instructionFileErrors,
  instructionsMaxLength,
  instructionsTooLong,
} from "@grasp-os/shared/instruction-files";
import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { Button } from "@grasp-os/ui/components/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemGroup,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Message,
  MessageContent,
  MessageResponse,
} from "@grasp-os/ui/components/message";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@grasp-os/ui/components/message-scroller";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Navigate, useNavigate } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { AskedQuestions } from "../chat/asked-questions.tsx";
import type { AskAnswer } from "../chat/asked-questions.tsx";
import { chatColumn } from "../chat/chat-body.tsx";
import { CrumbBand } from "../frame/calm-page.tsx";
import { PageNotLoaded } from "../frame/page-states.tsx";
import { useAnswered } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCoreAction } from "../use-core-action.ts";
import { briefOf, instructionsOf } from "./agent-brief.ts";
import { firstStartingPoints } from "./agent-empty.tsx";
import { AgentFailure } from "./agent-facts.tsx";
import { usePaletteNames } from "./agent-look.tsx";
import { agentTemplates } from "./agent-templates.ts";
import { cronOf } from "./agent-wakes.tsx";
import { AgentOrb } from "./orb/agent-orb.tsx";
import {
  agentPalettes,
  faceOf,
  paletteFrom,
  stephensPalette,
} from "./orb/palette.ts";
import type { AgentPalette } from "./orb/palette.ts";
import { makeSetupAgent } from "./setup-agent.ts";
import { saveFirstInstructions } from "./unsaved-instructions.ts";

// A new agent is a chat: one of the company's, for its admins, or one of the person's own, for
// anyone (core's agents.ts). The page is laid out as a chat's own page (chat/chat-page.tsx): at
// its top-left the new agent itself, its Orb (orb/) listening and its name, "New agent" until it
// has one, where the Agents page's crumb stood; the Orb arrives there from the New agent card that
// was pressed, or from the first-run page's own Orb (styles.css `agent-new`). Under it Grasp asks, one question at a time, in the chat's
// own way: each question and its choices in the box's place (chat/asked-questions.tsx), the
// person's answer then standing in the conversation as their message under Grasp's question. What
// it should do (a starting point or the person's own words), what to call it, its colours, who may
// ask it, whether it works on its own and what it should always know. An answer that can't be
// taken (a name another agent has, words that are none of the choices) is said by Grasp, and the
// question asked again. Once all are answered, Grasp lists them, each with Change, and Make agent
// makes it, through the same calls as ever: core makes one of the company's on, reaching nobody
// and with nothing it may do (agent-builder.ts); the answers then set who may ask it and its
// schedule, and its page opens. One of the person's own ("Just for me") is theirs to ask at once,
// and is never asked who may ask it or when it works. Its instructions are saved as its
// instruction file once it is made; should that fail, its page opens on Instructions with them as
// an unsaved draft (unsaved-instructions.ts). Nothing is made before Make agent: leaving half-way
// leaves nothing behind.
//
// The questions are the page's, not a model's: a chat with Grasp's model would need a tool in core
// to make an agent, and an agent is made here through exactly the calls the Agents pages make.

/** The questions, in the order they are asked. */
const steps = [
  "job",
  "name",
  "palette",
  "audience",
  "schedule",
  "instructions",
] as const;
type Step = (typeof steps)[number];

/** How often it may work on its own, as the first question about it offers. */
const schedules = ["asked", "weekdays", "daily", "mondays"] as const;
type Schedule = (typeof schedules)[number];

/** The hour a schedule chosen here runs at, in the company's time zone. */
const scheduledAt = "09:00";

/** The agent as the answers so far have it. */
interface Draft {
  /** The starting point chosen, by its key; undefined for the person's own words. */
  template: string | undefined;
  job: string;
  name: string;
  palette: AgentPalette;
  /** `me`: one of the person's own. */
  audience: "everyone" | "nobody" | "me";
  schedule: Schedule;
  instructions: string;
  /** The name is the person's own words, not one a starting point suggested. */
  ownName: boolean;
  /** The instructions are the person's own words, not a starting point's. */
  ownInstructions: boolean;
}

/** One answer a question offers. */
interface Option {
  value: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

/** What a question asks: its words and its choices; words of one's own are always taken. */
interface Asked {
  question: string;
  /** Why the answer before couldn't be taken, as Grasp says it over the question asked again. */
  refusal?: string;
  options: Option[];
  /** Answers taken when their words are typed, not offered (the other starting points). */
  typedToo?: Option[];
}

/** A question's answer: what was picked, by value, or words of one's own. */
interface Given {
  value: string | undefined;
  words: string;
}

/** A line in the conversation: Grasp's, or the person's. */
interface Line {
  id: number;
  from: "grasp" | "person";
  text: string;
}

const styles = stylex.create({
  // A chat's own page down the card (chat-page.tsx).
  page: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
  },
  // The new agent where the page's crumb stands: its Orb and its name, one line.
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  orb: { flexShrink: 0, width: space["8"], height: space["8"] },
  name: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  room: { display: "flex", flexDirection: "column", flexGrow: 1, minHeight: 0 },
  foot: {
    display: "grid",
    gap: space["3"],
    flexShrink: 0,
    paddingBlock: space["4"],
  },
  ready: { display: "flex", justifyContent: "flex-end", gap: space["2"] },
  // A fieldset with none of its own frame.
  summary: {
    display: "grid",
    gap: space["3"],
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
});

/** Whether `typed` says the same as `other` in `locale`, whatever its case. */
const says = (typed: string, other: string, locale: string) =>
  typed.localeCompare(other, locale, { sensitivity: "base" }) === 0;

/**
 * What stands answered once `of` is answered, `before` becoming `after`: a
 * name asked again when there is none, or when a changed starting point
 * changed it or it was only that starting point's suggestion (one of the
 * person's own never is); the instructions when a changed job changed them.
 */
const answeredAfter = (
  answered: ReadonlySet<Step>,
  of: Step,
  before: Draft,
  after: Draft
): Set<Step> => {
  const done = new Set([...answered, of]);
  const newJob = of === "job";
  if (
    after.name === "" ||
    (newJob && after.name !== before.name) ||
    (newJob && after.template !== before.template && !after.ownName)
  ) {
    done.delete("name");
  }
  if (newJob && after.instructions !== before.instructions) {
    done.delete("instructions");
  }
  return done;
};

/** The starting point whose key is `key`. */
const templateOf = (key: string | undefined) =>
  agentTemplates.find((each) => each.key === key);

/** The words each question, choice and answer is said in. */
const useWording = () => {
  const { t } = useLingui();
  const paletteNames = usePaletteNames();
  const scheduleNames: Record<Schedule, string> = {
    asked: t`Only when asked`,
    weekdays: t`Every weekday at 9:00`,
    daily: t`Every day at 9:00`,
    mondays: t`Every Monday at 9:00`,
  };
  const audienceNames: Record<Draft["audience"], string> = {
    everyone: t`Everyone in the company`,
    nobody: t`Nobody yet`,
    me: t`Just for me`,
  };
  const short: Record<Step, string> = {
    job: t`What it does`,
    name: t`Name`,
    palette: t`Colours`,
    audience: t`Who may ask it`,
    schedule: t`On its own`,
    instructions: t`What it always knows`,
  };
  const answerOf = (step: Step, draft: Draft): string => {
    const byStep: Record<Step, () => string> = {
      job: () => draft.job,
      name: () => draft.name,
      palette: () => paletteNames[draft.palette],
      audience: () => audienceNames[draft.audience],
      schedule: () => scheduleNames[draft.schedule],
      // Named, never shown as their source: a starting point's are Markdown
      // with headings, and the person's own may run over lines.
      instructions: () => {
        if (draft.instructions === "") {
          return t`Nothing more`;
        }
        return draft.ownInstructions
          ? t`What you wrote`
          : t`What the starting point says`;
      },
    };
    return byStep[step]();
  };
  return { paletteNames, scheduleNames, audienceNames, short, answerOf };
};

/** The question as the chat asks one (`ChatAsked`), its call named by `callId`. */
const chatAskedOf = (asked: Asked, callId: string): ChatAsked => {
  const recommended = asked.options.findIndex(
    (option) => option.recommended === true
  );
  return {
    callId,
    questions: [
      {
        kind: "choice",
        question: asked.question,
        // Grasp's refusal describes the question asked again, so it is read with it.
        ...(asked.refusal === undefined ? {} : { header: asked.refusal }),
        options: asked.options.map(({ label, description }) =>
          description === undefined ? { label } : { label, description }
        ),
        ...(recommended === -1 ? {} : { recommended }),
      },
    ],
  };
};

/** One line of the conversation, as a chat's thread draws it (chat/thread.tsx). */
const ConversationLine = ({ line }: { line: Line }) =>
  line.from === "grasp" ? (
    <Message aria-label="Grasp">
      <MessageContent>
        <MessageResponse streaming={false}>{line.text}</MessageResponse>
      </MessageContent>
    </Message>
  ) : (
    <Message align="end">
      <MessageContent>
        <Bubble align="end" variant="secondary">
          <BubbleContent>{line.text}</BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  );

/**
 * A new agent's chat as a chat's own page: the agent at its top-left, its
 * Orb (decoration: the heading's name is its words) and its `name`, New
 * agent until it has one; under it the chat's column.
 */
const NewAgentFrame = ({
  palette,
  name,
  children,
}: {
  palette: AgentPalette;
  name: string | undefined;
  children?: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.page)}>
      <CrumbBand>
        <h1 data-slot="new-agent-head" {...stylex.props(styles.head)}>
          <AgentOrb
            live
            palette={palette}
            size="sm"
            state="listen"
            style={styles.orb}
            turnOn={palette}
          />
          <span {...stylex.props(styles.name)}>{name ?? t`New agent`}</span>
        </h1>
      </CrumbBand>
      <section aria-label={t`New agent`} {...stylex.props(chatColumn.column)}>
        {children}
      </section>
    </div>
  );
};

/**
 * The colours the head starts in before core has answered: those of the
 * starting point's first name, which the draft takes unless another agent
 * has that name already.
 */
const startingPalette = (
  key: string | undefined,
  i18n: ReturnType<typeof useLingui>["i18n"]
): AgentPalette => {
  const first = templateOf(key)?.names[0];
  return first === undefined ? stephensPalette : paletteFrom(i18n._(first));
};

/** What the head shows of the new agent: its colours, and its name once it has one. */
interface Head {
  palette: AgentPalette;
  name: string | undefined;
}

/** What the page reads from core before Grasp asks. */
export interface NewAgentData {
  /** The names other agents have. */
  taken: readonly string[];
  /** Whether the company lets people have agents of their own. */
  ownOn: boolean;
}

/** The chat with Grasp that asks what the new agent should be, and makes it. */
const NewAgentChat = ({
  initialTemplate,
  onHead,
  personId,
  taken,
  company,
  own,
}: {
  initialTemplate?: string | undefined;
  /** Tells the page's head the agent's colours and name as they change. */
  onHead: (head: Head) => void;
  /** The person making it: a schedule chosen here works for them. */
  personId: string;
  /** The names other agents have: core keeps each name to one agent, in any case or accent. */
  taken: readonly string[];
  /** Whether they may make one for the company: its admins. */
  company: boolean;
  /** Whether the company lets people have agents of their own. */
  own: boolean;
}) => {
  const { t, i18n } = useLingui();
  const words = useWording();
  const navigate = useNavigate();
  const { busy, clear, failure, run } = useCoreAction();
  const jobQuestion = t`What should it do? Pick a starting point or say it in your own words.`;
  const opening: Line = {
    id: 0,
    from: "grasp",
    text: t`Let's make a new agent. I'll ask a few short questions, one at a time.`,
  };
  const isTaken = (name: string): boolean =>
    taken.some(
      (other) =>
        other.localeCompare(name.trim(), undefined, { sensitivity: "base" }) ===
        0
    );
  /** The names the starting point suggests that no other agent has. */
  const freeNames = (key: string | undefined): string[] =>
    (templateOf(key)?.names ?? [])
      .map((name) => i18n._(name))
      .filter((name) => !isTaken(name));

  const empty: Draft = {
    template: undefined,
    job: "",
    name: "",
    palette: stephensPalette,
    schedule: "asked",
    instructions: "",
    ownName: false,
    ownInstructions: false,
    // An admin's starts as the company's.
    audience: company ? "everyone" : "me",
  };
  /**
   * The draft a starting point makes: its job, its colours, and, where the
   * person hasn't said their own, the first of its names no other agent has
   * (none when all are taken) and its instructions.
   */
  const fromTemplate = (from: Draft, key: string, colours: boolean): Draft => {
    const chosen = templateOf(key);
    if (chosen === undefined) {
      return from;
    }
    const name =
      from.ownName || (chosen.key === from.template && from.name !== "")
        ? from.name
        : (freeNames(chosen.key)[0] ?? "");
    return {
      ...from,
      template: chosen.key,
      job: i18n._(chosen.job),
      name,
      // A colour of its own from its name, so two agents made in a row
      // differ and none is Stephen's, until colours were chosen.
      palette: colours ? from.palette : paletteFrom(name),
      instructions: from.ownInstructions
        ? from.instructions
        : instructionsOf(briefOf(chosen, i18n), i18n),
    };
  };

  // A starting point chosen on the Agents page is the first answer, given already.
  const started = templateOf(initialTemplate);
  const [draft, setDraft] = useState<Draft>(() =>
    started === undefined ? empty : fromTemplate(empty, started.key, false)
  );
  const [lines, setLines] = useState<Line[]>(() =>
    started === undefined
      ? [opening]
      : [
          opening,
          { id: 1, from: "grasp", text: jobQuestion },
          { id: 2, from: "person", text: i18n._(started.label) },
        ]
  );
  // The question asked now, or the whole agent to make (`ready`).
  const [now, setNow] = useState<Step | "ready">(
    started === undefined ? "job" : "name"
  );
  // The answers given, so a changed one goes back to the whole agent, and
  // the name stands at the top only once it is given.
  const [answered, setAnswered] = useState<ReadonlySet<Step>>(
    () => new Set(started === undefined ? [] : ["job"])
  );
  // Each question asked anew is another call, so its choices start afresh.
  const [round, setRound] = useState(0);
  // Why the last answer couldn't be taken, over the question asked again.
  const [refusal, setRefusal] = useState<string>();
  // The agent once made, while its other saves are still to go through.
  const [created, setCreated] = useState<Agent>();

  // Only one of the company's is asked who may ask it and when it works.
  const askedFor = (of: Draft): Step[] =>
    steps.filter(
      (each) =>
        (each !== "audience" || company) &&
        (each !== "schedule" || of.audience !== "me")
    );

  // Each question as Grasp asks it.
  const questionOf = (of: Step): Asked => {
    const byStep: Record<Step, () => Asked> = {
      job: () => ({
        question: jobQuestion,
        // The first-run page's starting points, in its order; the others
        // are taken by their words.
        options: agentTemplates
          .filter(({ key }) => firstStartingPoints.includes(key))
          .map(({ key, label }): Option => ({
            value: key,
            label: i18n._(label),
          })),
        typedToo: agentTemplates
          .filter(({ key }) => !firstStartingPoints.includes(key))
          .map(({ key, label }): Option => ({
            value: key,
            label: i18n._(label),
          })),
      }),
      name: () => ({
        question: t`What should we call it?`,
        options: freeNames(draft.template).map((name, index): Option => ({
          value: name,
          label: name,
          recommended: index === 0,
        })),
      }),
      palette: () => ({
        question: t`Which colours should it have?`,
        options: agentPalettes.map((palette): Option => ({
          value: palette,
          label: words.paletteNames[palette],
          recommended: palette === draft.palette,
        })),
      }),
      audience: () => ({
        question: t`Who may ask it?`,
        options: [
          {
            value: "everyone",
            label: words.audienceNames.everyone,
            recommended: true,
          },
          {
            value: "nobody",
            label: words.audienceNames.nobody,
            description: t`You choose who later.`,
          },
          ...(own
            ? [
                {
                  value: "me",
                  label: words.audienceNames.me,
                  description: t`Only you see and ask it.`,
                },
              ]
            : []),
        ],
      }),
      schedule: () => ({
        question: t`Should it work on its own?`,
        options: schedules.map((each): Option => ({
          value: each,
          label: words.scheduleNames[each],
          ...(each === "asked"
            ? { recommended: true }
            : {
                description: t`Its changes wait for you.`,
              }),
        })),
      }),
      // Words alone, over lines (the agent's instruction file); keeping
      // what it has is one press beside Send (`keepInstructions`).
      instructions: () => ({
        question: t`Anything it should always know? Say it in your own words.`,
        options: [],
      }),
    };
    return { ...byStep[of](), ...(refusal === undefined ? {} : { refusal }) };
  };
  /** The one press that keeps the instructions as they are: none, a starting point's, or the person's. */
  const keepInstructions = words.answerOf("instructions", draft);
  /** The one press that leaves it none, beside keeping those it has. */
  const nothingMore = t`Nothing more`;

  /** What `given` makes of the agent at `of`; a reason Grasp says instead when it can't be taken. */
  const take = (given: Given, of: Step): Draft | string => {
    const typed = given.words.trim();
    const chosenColours = answered.has("palette");
    const byStep: Record<Step, () => Draft | string> = {
      job: () =>
        given.value === undefined
          ? {
              ...draft,
              template: undefined,
              job: typed,
              palette: chosenColours ? draft.palette : paletteFrom(draft.name),
              // A starting point's instructions were for its job, not this one.
              instructions: draft.ownInstructions ? draft.instructions : "",
            }
          : fromTemplate(draft, given.value, chosenColours),
      name: () => {
        const name = given.value ?? typed;
        if (isTaken(name)) {
          return t`Another agent is called ${name}. What else should we call it?`;
        }
        return {
          ...draft,
          name,
          ownName: given.value === undefined,
          palette: chosenColours ? draft.palette : paletteFrom(name),
        };
      },
      palette: () => {
        const palette = agentPalettes.find((each) => each === given.value);
        return palette === undefined
          ? t`Pick one of the colours, please.`
          : { ...draft, palette };
      },
      audience: () => {
        const audience = given.value;
        return audience === "everyone" ||
          audience === "nobody" ||
          audience === "me"
          ? { ...draft, audience }
          : t`Pick one of the answers, please.`;
      },
      schedule: () => {
        const schedule = schedules.find((each) => each === given.value);
        return schedule === undefined
          ? t`Pick one of the answers, please.`
          : { ...draft, schedule };
      },
      // Keep pressed (no words), or its words typed: as they are.
      instructions: () => {
        if (typed === "" || says(typed, keepInstructions, i18n.locale)) {
          return draft;
        }
        return says(typed, nothingMore, i18n.locale)
          ? { ...draft, instructions: "", ownInstructions: false }
          : { ...draft, instructions: typed, ownInstructions: true };
      },
    };
    return byStep[of]();
  };

  const say = (...said: Omit<Line, "id">[]) => {
    setLines((before) => [
      ...before,
      ...said.map((line, index) => ({ ...line, id: before.length + index })),
    ]);
  };

  /**
   * The person's answer to the question asked now: the choice they picked,
   * or the one whose words they typed, or their own words. Grasp's question
   * and their answer then stand in the conversation; an answer that can't be
   * taken asks the question again under Grasp's reason. A changed job that
   * changes the name or the instructions asks those again, and a name is
   * asked again whenever there is none.
   */
  const answer = (text: string, given: readonly AskAnswer[]): boolean => {
    if (now === "ready") {
      return false;
    }
    const asked = questionOf(now);
    const [first] = given;
    const index = first?.picked[0];
    const ownWords = first?.own?.trim() ?? "";
    const typed = [...asked.options, ...(asked.typedToo ?? [])].find((option) =>
      says(option.label, ownWords, i18n.locale)
    );
    const picked = index === undefined ? undefined : asked.options[index];
    const value = (ownWords === "" ? picked : typed)?.value;
    const next = take(
      { value, words: value === undefined ? ownWords : "" },
      now
    );
    say(
      { from: "grasp", text: asked.refusal ?? asked.question },
      { from: "person", text: text === "" ? keepInstructions : text }
    );
    setRound(round + 1);
    if (typeof next === "string") {
      setRefusal(next);
      return true;
    }
    setRefusal(undefined);
    const done = answeredAfter(answered, now, draft, next);
    setDraft(next);
    setAnswered(done);
    // On to the next question not answered yet, or the whole agent.
    setNow(askedFor(next).find((each) => !done.has(each)) ?? "ready");
    return true;
  };

  const make = async (): Promise<void> => {
    const { instructions } = draft;
    const mine = draft.audience === "me";
    const made = await run(async (session) => {
      // Refused before anything is made, as their save would be.
      if (instructionsTooLong(instructions)) {
        throw instructionFileErrors.create("instructions.too_large", {
          maxLength: instructionsMaxLength,
        });
      }
      const input = {
        name: draft.name,
        job: draft.job,
        face: faceOf(draft.palette),
        model: null,
        modelRole: null,
      };
      // Made anew from the answers as they are now, the one an earlier try
      // made deleted first (setup-agent.ts).
      const agent = await makeSetupAgent(
        session.connections,
        input,
        mine,
        created,
        () => {
          setCreated(undefined);
        }
      );
      setCreated(agent);
      const told =
        instructions.trim() === "" ||
        (await saveFirstInstructions(session, agent.id, instructions));
      if (mine) {
        return { agent, told };
      }
      if (draft.audience === "everyone") {
        await session.connections.setAgentReach(agent.id, true, {
          who: "everyone",
        });
      }
      const cron =
        draft.schedule === "asked"
          ? undefined
          : cronOf(draft.schedule, scheduledAt);
      if (cron !== undefined) {
        await session.connections.makeAgentWake(agent.id, {
          cron,
          personId,
          opening: draft.job === "" ? draft.name : draft.job,
        });
      }
      return { agent, told };
    });
    if (made === undefined) {
      // The button says it failed; why stands over the answers, from core.
      throw new Error("The agent wasn't made.");
    }
    // If the instructions failed to save, leave the editor in view for retry.
    const chooseAccess = made.told && draft.audience === "nobody";
    await navigate({
      to: "/agents/$agent",
      params: { agent: made.agent.id },
      search: chooseAccess ? { tab: "access" } : {},
    });
  };

  // Reaching the whole agent, focus goes to it from the question that held
  // it: it is said, and the next Tab is on its first Change.
  const summaryPlace = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    if (now === "ready") {
      summaryPlace.current?.focus();
    }
  }, [now]);

  const named = answered.has("name") && draft.name !== "";
  const headName = named ? draft.name : undefined;
  // Before paint: the head never shows other colours or name than the answers do.
  useLayoutEffect(() => {
    onHead({ palette: draft.palette, name: headName });
  }, [onHead, draft.palette, headName]);
  const { name } = draft;
  const summary = askedFor(draft);
  const here = t`Here is ${name}. Make it, or change an answer first.`;
  const shown: Line[] =
    now === "ready"
      ? [
          ...lines,
          // Its own key: the lines a Change adds come after it.
          { id: -1, from: "grasp", text: here },
        ]
      : lines;
  return (
    <>
      <div {...stylex.props(styles.room)}>
        <MessageScrollerProvider autoScroll>
          <MessageScroller>
            <MessageScrollerViewport aria-label={t`Messages`}>
              <MessageScrollerContent>
                {shown.map((line) => (
                  <MessageScrollerItem
                    key={line.id}
                    messageId={String(line.id)}
                  >
                    <ConversationLine line={line} />
                  </MessageScrollerItem>
                ))}
              </MessageScrollerContent>
            </MessageScrollerViewport>
          </MessageScroller>
        </MessageScrollerProvider>
      </div>
      <div {...stylex.props(styles.foot)}>
        {now === "ready" ? (
          <fieldset
            aria-label={here}
            ref={summaryPlace}
            tabIndex={-1}
            {...stylex.props(styles.summary)}
          >
            {/* Why it wasn't made, from core, above what to change. */}
            <AgentFailure>{failure}</AgentFailure>
            <ItemGroup separated aria-label={t`The new agent`}>
              {summary.map((each) => {
                const question = words.short[each];
                return (
                  <Item key={each} size="sm">
                    <ItemContent>
                      <ItemTitle>{words.short[each]}</ItemTitle>
                      <ItemDescription>
                        {words.answerOf(each, draft)}
                      </ItemDescription>
                    </ItemContent>
                    <ItemActions>
                      <Button
                        aria-label={t`Change: ${question}`}
                        // Not while it is being made from the answers as they are.
                        disabled={busy}
                        focusableWhenDisabled={busy}
                        tooltip={busy ? t`The agent is being made.` : undefined}
                        onClick={() => {
                          clear();
                          setRound(round + 1);
                          setRefusal(undefined);
                          setNow(each);
                        }}
                        size="sm"
                        variant="ghost"
                      >
                        {t`Change`}
                      </Button>
                    </ItemActions>
                  </Item>
                );
              })}
            </ItemGroup>
            <div {...stylex.props(styles.ready)}>
              <Button
                errorText={t`Couldn't make it`}
                loadingText={t`Making`}
                onClick={make}
              >
                {t`Make agent`}
              </Button>
            </div>
          </fieldset>
        ) : (
          <AskedQuestions
            asked={chatAskedOf(questionOf(now), `${now}-${round}`)}
            busy={false}
            failure={undefined}
            focusOnShow
            hidden={false}
            key={`${now}-${round}`}
            // No Type instead: each question takes the person's own words itself.
            onSend={async (text, given) =>
              await Promise.resolve(answer(text, given))
            }
          >
            {now === "instructions" ? (
              <Button onClick={() => answer("", [])} size="sm" variant="ghost">
                {keepInstructions}
              </Button>
            ) : null}
            {now === "instructions" && draft.instructions !== "" ? (
              <Button
                onClick={() =>
                  answer(nothingMore, [{ picked: [], own: nothingMore }])
                }
                size="sm"
                variant="ghost"
              >
                {nothingMore}
              </Button>
            ) : null}
          </AskedQuestions>
        )}
      </div>
    </>
  );
};

/**
 * The new agent's page, drawn at once: its head (the Orb and "New agent")
 * needs nothing from core, so it is there as the page is, and the Orb that
 * glides to it (styles.css `agent-new`) has it to land on, however long
 * core takes. Grasp asks once core has answered what the page reads
 * (`page`, handed on unawaited by its route); a read that failed is the
 * page's failure, as any page's.
 */
export const NewAgent = ({
  page,
  initialTemplate,
  personId,
  company,
}: {
  page: Promise<Loaded<NewAgentData>>;
  initialTemplate?: string | undefined;
  /** The person making it: a schedule chosen here works for them. */
  personId: string;
  /** Whether they may make one for the company: its admins. */
  company: boolean;
}) => {
  const { i18n, t } = useLingui();
  const answer = useAnswered(page);
  // What the page shows: the last read that answered. A read again (the
  // router reads every page anew when something changes in the sidebar,
  // and on Try again) is a new promise, unanswered at first; until it
  // answers the page stays as it was, so the conversation isn't lost and a
  // failed read keeps saying so. A read that fails after one that loaded
  // doesn't end the conversation either: its answers are the person's, and
  // the names it knew are enough, as core refuses a name taken since.
  const [read, setRead] = useState<Loaded<NewAgentData>>();
  const keeps = read?.state === "ready" && answer?.state !== "ready";
  if (answer !== undefined && answer !== read && !keeps) {
    setRead(answer);
  }
  const [head, setHead] = useState<Head>(() => ({
    palette: startingPalette(initialTemplate, i18n),
    name: undefined,
  }));
  if (read !== undefined && read.state !== "ready") {
    return (
      <PageNotLoaded
        crumbs={[{ label: t`Agents`, to: "/agents" }, { label: t`New agent` }]}
        page={read}
      />
    );
  }
  if (read !== undefined && !read.data.ownOn && !company) {
    // Their organization turned agents of their own off: none to make here.
    return <Navigate replace to="/agents" />;
  }
  return (
    <NewAgentFrame palette={head.palette} name={head.name}>
      {read === undefined ? null : (
        <NewAgentChat
          company={company}
          initialTemplate={initialTemplate}
          onHead={setHead}
          own={read.data.ownOn}
          personId={personId}
          taken={read.data.taken}
        />
      )}
    </NewAgentFrame>
  );
};
