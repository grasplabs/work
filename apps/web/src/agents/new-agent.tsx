import { agentAppOf, agentJobMax, agentNameMax } from "@grasp-os/shared/agents";
import type { Agent } from "@grasp-os/shared/agents";
import type { ChatAsked } from "@grasp-os/shared/chat";
import {
  instructionFileErrors,
  instructionsMaxLength,
  instructionsTooLong,
} from "@grasp-os/shared/instruction-files";
import type { StephenReach } from "@grasp-os/shared/stephen-reach";
import { Badge } from "@grasp-os/ui/components/badge";
import { Bubble, BubbleContent } from "@grasp-os/ui/components/bubble";
import { Button } from "@grasp-os/ui/components/button";
import {
  Message,
  MessageContent,
  MessageError,
  MessageResponse,
} from "@grasp-os/ui/components/message";
import {
  MessageScroller,
  MessageScrollerContent,
  MessageScrollerItem,
  MessageScrollerProvider,
  MessageScrollerViewport,
} from "@grasp-os/ui/components/message-scroller";
import { Shimmer } from "@grasp-os/ui/components/shimmer";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import { Text } from "@grasp-os/ui/components/text";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { answeredOf } from "../chat/answered.ts";
import { AskOrCompose } from "../chat/asked-questions.tsx";
import type { AskAnswer } from "../chat/asked-questions.tsx";
import { reading } from "../chat/reading.stylex.ts";
import { wait } from "../core.ts";
import { formatList } from "../format.ts";
import { useCoreAction } from "../use-core-action.ts";
import { useGone } from "../use-gone.ts";
import { briefOf, instructionsOf, ownBrief } from "./agent-brief.ts";
import { AgentCard } from "./agent-card.tsx";
import { agentTemplates } from "./agent-templates.ts";
import type { AgentTemplate } from "./agent-templates.ts";
import { faceOf, lookFromName } from "./figure/look.ts";
import { makeSetupAgent } from "./setup-agent.ts";
import { startingToolClasses } from "./setup-model.ts";
import type { Audience, CatalogApp } from "./setup-model.ts";
import type { AgentTab } from "./tabs.tsx";
import { saveFirstInstructions } from "./unsaved-instructions.ts";

// A new agent, made in a chat (Ruben, 10 Dec 2026: "the prompt should
// already be sent", "answers very quick", "uses the question modal in
// chat"). The page is Grasp's chat page as ever (chat/chat-page.tsx): its
// title in the top row, one reading column, the thread over the box. The
// person's ask is in the thread as they arrive, and Grasp answers it at
// once, a beat of thinking and no more: it asks, on Damsko's
// Questionnaire in the box's place, as the chat's own agent asks
// (chat/asked-questions.tsx, with Type instead and the keys), three
// rounds at most: the job (a starting point, or the person's own words);
// a short batch of who can use it, its apps and when it works; and its
// name, to create or change. A starting point picked on the empty Agents
// page (agent-start.tsx, `?template=`) is that first answer, already
// sent: the chat opens on the batch. Each answer stands in the thread as
// the person's message. Then Grasp makes the agent in core
// (makeSetupAgent, its apps, its first instructions, whom it answers, its
// schedule), as the eyeless orb in a palette from its name, and shows it
// in the thread as its card, with Open agent. The box stays: a follow-up
// is answered with where on the agent's page to do it. Nothing here calls
// a model: every reply is Grasp's own, so it is instant and never wanders.
// This chat is the only way to make an agent (Ruben, 10 Dec 2026).

/** How long each reply thinks before it comes: a beat, never a wait. */
const beats = { open: 320, reply: 350, step: 300, make: 600 } as const;

/** The starting points the first question offers, in order: the first recommended. */
const offeredJobs = ["inbox", "invoices", "report", "questions"] as const;

/** The kinds of app that suit each starting point, as the catalog's categories say. */
const suitedApps: Record<string, readonly string[]> = {
  inbox: ["mail", "email", "communication"],
  invoices: ["accounting", "finance", "payment", "mail", "email"],
  report: ["analytics", "crm", "project", "sales"],
  questions: ["doc", "knowledge", "wiki", "chat", "communication"],
};

/** When it works on its own, as the setup's batch offers it. */
const runs = ["asked", "weekdays", "monday"] as const;
type Runs = (typeof runs)[number];

/** Each way it runs as the five cron fields core keeps: none for only when asked. */
const scheduleOf: Record<Runs, string | undefined> = {
  asked: undefined,
  weekdays: "30 8 * * 1,2,3,4,5",
  monday: "0 9 * * 1",
};

/** The agent as the answers so far have it. */
interface Plan {
  template: AgentTemplate | undefined;
  job: string;
  audience: Audience;
  /** For `teams`: the teams it answers, by ID. */
  teams: readonly string[];
  /** Its apps, by their catalog ID. */
  apps: readonly string[];
  runs: Runs;
  name: string;
}

/** Where the making is: which question waits, or what Grasp is doing. */
type Stage = "job" | "setup" | "name" | "naming" | "making" | "made" | "failed";

/** A link to the agent made, under a reply: its page, on a tab. */
interface Opens {
  agent: string;
  name: string;
  tab?: AgentTab;
}

/** One row of the thread. */
type Row =
  | { id: number; kind: "you"; text: string; asked?: ChatAsked }
  | {
      id: number;
      kind: "grasp";
      text: string;
      /** Thinking for `ms`, then its words, and then what it asks, if anything. */
      thinking: boolean;
      ms: number;
      asks?: ChatAsked;
      /** What its words point to: the agent's page. */
      opens?: Opens;
    }
  | { id: number; kind: "making"; name: string; step: 0 | 1 }
  | { id: number; kind: "failed"; plan: Plan }
  | { id: number; kind: "made"; agent: Agent; told: boolean; plan: Plan };

/** The batch's questions, and how its answers read back into the plan. */
interface SetupForm {
  asked: ChatAsked;
  read: (given: readonly AskAnswer[]) => Partial<Plan>;
}

/** Where an answer leads: the plan and stage after it, and what Grasp says and asks. */
interface Turn {
  stage: Stage;
  plan: Plan;
  /** For `setup`: the batch asked. */
  form?: SetupForm;
  /** How many names Grasp has proposed. */
  rounds: number;
  text: string;
  asks: ChatAsked;
}

const styles = stylex.create({
  // The page down the card, as a chat's page: its title's row, then the column.
  page: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
  },
  header: {
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["3"],
    height: size.appShellBar,
    paddingInline: size.appShellPageInline,
  },
  headerWithTrigger: {
    paddingInlineStart: `calc(${size.appShellPageInline} + ${size.sidebarIconButton} + ${space["2"]})`,
  },
  title: {
    margin: 0,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  // One reading column in the middle: the thread over the box.
  column: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    width: "100%",
    maxWidth: reading.width,
    marginInline: "auto",
    paddingBlockStart: space["2"],
    paddingInline: space["4"],
  },
  thread: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  // The box's foot, as the chat page's (chat-body.tsx).
  footer: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: space["1"],
    paddingInline: space["4"],
    paddingBlockStart: space["2"],
    paddingBlockEnd: size.appShellPageInline,
  },
  box: { maxWidth: "none" },
  // The person's answers to a batch, compact, as the thread shows them.
  answered: { display: "grid", gap: space["2"], margin: 0 },
  answeredPair: { display: "grid", gap: space["1"] },
  flat: { margin: 0 },
  // The agent made: its card, then what it has, then the ways on.
  made: {
    display: "grid",
    gap: space["3"],
    width: "100%",
    maxWidth: "26rem",
  },
  facts: { display: "flex", flexWrap: "wrap", gap: space["1"] },
  actions: { display: "flex", flexWrap: "wrap", gap: space["2"] },
});

/** The words a name or a job may not end in, so a name drawn from them reads. */
const filler = new Set([
  "the",
  "and",
  "for",
  "our",
  "all",
  "every",
  "from",
  "with",
  "about",
  "into",
  "that",
  "this",
  "them",
  "their",
  "new",
]);

const wordBreak = /[^\p{L}\p{N}&]+/u;

/** A name from someone's own words for its job: two of its words, the first a capital. */
const nameFromJob = (job: string): string => {
  const words = job
    .split(wordBreak)
    .filter(
      (word) =>
        (word.length >= 3 || /^\p{Lu}{2,}$/u.test(word)) &&
        !filler.has(word.toLowerCase())
    );
  const picked = words.length >= 3 ? words.slice(1, 3) : words.slice(0, 2);
  const said = picked.join(" ");
  return said === ""
    ? ""
    : `${said.charAt(0).toLocaleUpperCase()}${said.slice(1)}`;
};

/** Whether `name` is another agent's, in any case or accent. */
const takenIn = (taken: readonly string[], name: string): boolean =>
  taken.some(
    (other) =>
      other.localeCompare(name.trim(), undefined, { sensitivity: "base" }) === 0
  );

/** `wanted`, or the first of it with a number after it that no agent has. */
const freeName = (taken: readonly string[], wanted: string): string => {
  if (!takenIn(taken, wanted)) {
    return wanted;
  }
  for (let count = 2; count < 100; count += 1) {
    const next = `${wanted} ${String(count)}`;
    if (!takenIn(taken, next)) {
      return next;
    }
  }
  return wanted;
};

/** The apps that suit `template` first: connected ones, then those of its kind. */
const appsFor = (
  apps: readonly CatalogApp[],
  template: AgentTemplate | undefined
): CatalogApp[] => {
  const kinds = suitedApps[template?.key ?? ""] ?? [];
  const score = (app: CatalogApp): number =>
    (app.connected ? 2 : 0) +
    (app.categories.some((category) =>
      kinds.some((kind) => category.toLowerCase().includes(kind))
    )
      ? 1
      : 0);
  return apps.toSorted((one, other) => score(other) - score(one));
};

/** A thread's next row ID, counted from the rows it starts with. */
const firstId = 3;

/** The person's message: their words, or a batch's answers as the questions and what was picked. */
const YourMessage = ({
  text,
  asked,
}: {
  text: string;
  asked: ChatAsked | undefined;
}) => {
  const answered = asked === undefined ? undefined : answeredOf(asked, text);
  return (
    <Message align="end">
      <MessageContent>
        <Bubble align="end" variant="secondary">
          <BubbleContent>
            {answered === undefined ? (
              text
            ) : (
              <dl {...stylex.props(styles.answered)}>
                {answered.map(({ question, answer }) => (
                  <div key={question} {...stylex.props(styles.answeredPair)}>
                    <dt>
                      <Text color="muted" size="sm">
                        {question}
                      </Text>
                    </dt>
                    <dd {...stylex.props(styles.flat)}>{answer}</dd>
                  </div>
                ))}
              </dl>
            )}
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  );
};

/** One row of the thread: the person's message, Grasp's reply, or the agent being made. */
const ThreadRow = ({
  row,
  failure,
  onRetry,
  audienceName,
  appNames,
  runNames,
}: {
  row: Row;
  failure: string | undefined;
  onRetry: (plan: Plan) => Promise<void>;
  audienceName: (plan: Plan) => string;
  appNames: (plan: Plan) => string;
  runNames: Record<Runs, string>;
}) => {
  const { t } = useLingui();
  if (row.kind === "you") {
    return <YourMessage asked={row.asked} text={row.text} />;
  }
  if (row.kind === "grasp") {
    return (
      <Message aria-label="Grasp" status={row.thinking ? "thinking" : "done"}>
        <MessageContent>
          {row.thinking ? (
            <Shimmer>{t`Thinking…`}</Shimmer>
          ) : (
            <span {...stylex.props(fadeIn)}>
              <MessageResponse>{row.text}</MessageResponse>
            </span>
          )}
          {row.thinking || row.opens === undefined ? null : (
            <div {...stylex.props(styles.actions)}>
              <Button asChild size="sm" variant="outline">
                <Link
                  params={{ agent: row.opens.agent }}
                  search={
                    row.opens.tab === undefined ? {} : { tab: row.opens.tab }
                  }
                  to="/agents/$agent"
                >
                  {t`Open ${row.opens.name}`}
                </Link>
              </Button>
            </div>
          )}
        </MessageContent>
      </Message>
    );
  }
  if (row.kind === "making") {
    return (
      <Message aria-label="Grasp" status="thinking">
        <MessageContent>
          <Shimmer>
            {row.step === 0
              ? t`Creating ${row.name}…`
              : t`Writing instructions and connecting apps…`}
          </Shimmer>
        </MessageContent>
      </Message>
    );
  }
  if (row.kind === "failed") {
    return (
      <Message aria-label="Grasp" status="error">
        <MessageContent>
          <MessageError
            onRetry={async () => {
              await onRetry(row.plan);
            }}
          >
            {failure ?? t`${row.plan.name} wasn't created.`}
          </MessageError>
          <Text color="muted" size="sm">
            {t`Try again, or type another name below.`}
          </Text>
        </MessageContent>
      </Message>
    );
  }
  const { agent, told, plan } = row;
  const tools = appNames(plan);
  return (
    <Message aria-label="Grasp">
      <MessageContent>
        <span {...stylex.props(fadeIn)}>
          <MessageResponse>
            {t`**${agent.name}** is ready. It's in your agents now.`}
          </MessageResponse>
        </span>
        <div {...stylex.props(styles.made, fadeIn)}>
          <AgentCard
            audience={audienceName(plan)}
            details={[
              { key: t`Apps`, value: tools === "" ? t`None yet` : tools },
              {
                key: t`Works`,
                value: runNames[plan.audience === "me" ? "asked" : plan.runs],
              },
            ]}
            headingLevel={2}
            job={agent.job}
            look={{ shape: "orb", palette: lookFromName(agent.name).palette }}
            name={agent.name}
            status={
              <Badge size="sm" variant="outline">
                {runNames[plan.audience === "me" ? "asked" : plan.runs]}
              </Badge>
            }
          />
          <div {...stylex.props(styles.facts)}>
            <Text color="muted" size="sm">
              {tools === "" ? t`No apps yet` : t`Uses ${tools}`}
            </Text>
          </div>
          <div {...stylex.props(styles.actions)}>
            <Button asChild size="sm">
              <Link
                params={{ agent: agent.id }}
                search={told ? {} : { tab: "instructions" }}
                to="/agents/$agent"
              >
                {t`Open agent`}
              </Link>
            </Button>
            <Button asChild size="sm" variant="ghost">
              <Link to="/agents">{t`All agents`}</Link>
            </Button>
          </div>
        </div>
      </MessageContent>
    </Message>
  );
};

/** A new agent, made in a chat with Grasp: see the file's head. */
export const NewAgent = ({
  apps,
  company,
  initialTemplate,
  own,
  personId,
  taken,
  teams,
  quick = false,
}: {
  /** The company's catalog of apps, connected ones marked. */
  apps: readonly CatalogApp[];
  /** Whether they may make one for the company: its admins. */
  company: boolean;
  /** A starting point's key (agent-templates.ts), picked before the chat opened: its first answer. */
  initialTemplate?: string | undefined;
  /** Whether the company lets people have agents of their own. */
  own: boolean;
  /** The person making it: a schedule chosen here works for them. */
  personId: string;
  /** The names other agents have: core keeps each name to one agent. */
  taken: readonly string[];
  teams: StephenReach["teams"];
  /** No beats at all: every reply at once (tests). */
  quick?: boolean;
}) => {
  const { t, i18n } = useLingui();
  const still = useReducedMotion();
  const gone = useGone();
  const { failure, run } = useCoreAction();
  const { state, isMobile } = useSidebar();
  const away = isMobile || state === "collapsed";
  /** How long a beat of `ms` lasts here: none with reduced motion. */
  const beat = (ms: number): number => (quick || still ? 0 : ms);

  // ---- What Grasp asks --------------------------------------------------

  const jobTemplates = offeredJobs.flatMap(
    (key) => agentTemplates.find((each) => each.key === key) ?? []
  );
  const jobAsk: ChatAsked = {
    callId: "new-agent-job",
    questions: [
      {
        kind: "choice",
        question: t`What job should this agent take on?`,
        options: jobTemplates.map((template) => ({
          label: i18n._(template.label),
          description: i18n._(template.description),
        })),
        recommended: 0,
      },
    ],
  };

  /** Whom it may be for: the company's people for an admin, theirs alone otherwise. */
  const audienceOptions = (): {
    label: string;
    description: string;
    audience: Audience;
    team?: string;
  }[] => [
    {
      label: t`Everyone`,
      description: t`Anyone in the company can ask it.`,
      audience: "everyone",
    },
    ...teams.slice(0, own ? 2 : 3).map(({ teamId, name }) => ({
      label: name,
      description: t`Only people in ${name}.`,
      audience: "teams" as const,
      team: teamId,
    })),
    ...(own
      ? [
          {
            label: t`Just me`,
            description: t`Only you see and ask it.`,
            audience: "me" as const,
          },
        ]
      : []),
  ];

  const runNames: Record<Runs, string> = {
    asked: t`Only when asked`,
    weekdays: t`Every weekday at 08:30`,
    monday: t`Every Monday at 09:00`,
  };

  /** The batch: who can use it (an admin's), its apps, and when it works (the company's). */
  const setupFor = (plan: Plan): SetupForm => {
    const questions: ChatAsked["questions"] = [];
    const readers: ((given: AskAnswer | undefined) => Partial<Plan>)[] = [];
    if (company) {
      const options = audienceOptions();
      questions.push({
        kind: "choice",
        question: t`Who can use it?`,
        options: options.map(({ label, description }) => ({
          label,
          description,
        })),
        recommended: 0,
      });
      readers.push((given) => {
        const picked = options[given?.picked[0] ?? 0] ?? options[0];
        return picked?.team === undefined
          ? { audience: picked?.audience ?? "everyone", teams: [] }
          : { audience: "teams", teams: [picked.team] };
      });
    }
    const suited = appsFor(apps, plan.template).slice(0, 3);
    if (suited.length > 0) {
      questions.push({
        kind: "choice",
        question: t`Which apps should it use?`,
        options: [
          ...suited.map((app) => ({
            label: app.name,
            description: app.connected
              ? (app.account ?? t`Connected`)
              : t`Connect it on the agent's page`,
          })),
          { label: t`No apps for now`, description: t`Add them any time.` },
        ],
        multiple: true,
        recommended: 0,
      });
      readers.push((given) => ({
        apps: (given?.picked ?? [0]).flatMap(
          (index) => suited[index]?.id ?? []
        ),
      }));
    }
    if (company) {
      questions.push({
        kind: "choice",
        question: t`When should it work?`,
        options: runs.map((each) => ({
          label: runNames[each],
          description:
            each === "asked"
              ? t`It works whenever someone asks it.`
              : t`It reads on its own; changes wait for you.`,
        })),
        recommended: 0,
      });
      readers.push((given) => ({
        runs: runs[given?.picked[0] ?? 0] ?? "asked",
      }));
    }
    return {
      asked: { callId: "new-agent-setup", questions },
      read: (given) => {
        const read: Partial<Plan> = {};
        for (const [index, reader] of readers.entries()) {
          Object.assign(read, reader(given[index]));
        }
        return read;
      },
    };
  };

  /** The question to create it, by the name Grasp suggests. */
  const nameAsk = (name: string, round: number): ChatAsked => ({
    callId: `new-agent-name-${String(round)}`,
    questions: [
      {
        kind: "choice",
        question: t`Ready to create ${name}?`,
        options: [
          {
            label: t`Create ${name}`,
            description: t`You can change anything on its page later.`,
          },
          {
            label: t`Rename it first`,
            description: t`Type the name you want below.`,
          },
        ],
        recommended: 0,
      },
    ],
  });

  /** The name Grasp suggests for `next`, and the question to create it. */
  const nameTurn = (next: Plan, round: number, before?: string): Turn => {
    const suggested =
      next.template === undefined
        ? nameFromJob(next.job)
        : i18n._(next.template.names[0] ?? next.template.label);
    const name = freeName(taken, suggested === "" ? t`New agent` : suggested);
    const lines = [
      before,
      t`I'd call it **${name}**, ready to go with what you picked.`,
    ].filter((line) => line !== undefined);
    return {
      stage: "name",
      plan: { ...next, name },
      rounds: round,
      text: lines.join("\n\n"),
      asks: nameAsk(name, round),
    };
  };

  /** Once the job is known: the batch, or its name where there is nothing to ask. */
  const jobTurn = (next: Plan, rounds: number): Turn => {
    const setup = setupFor(next);
    const count = setup.asked.questions.length;
    const what = `**${next.job.replace(/[.!?]$/u, "")}.**`;
    if (count === 0) {
      return nameTurn(next, rounds + 1, t`Got it: ${what}`);
    }
    return {
      stage: "setup",
      plan: next,
      form: setup,
      rounds,
      text: `${t`Got it: ${what}`}\n\n${t`${plural(count, { one: "One quick choice and it's ready.", other: "# quick choices and it's ready." })}`}`,
      asks: setup.asked,
    };
  };

  // ---- The thread -------------------------------------------------------

  /** The agent before any answer. */
  const blankPlan: Plan = {
    template: undefined,
    job: "",
    audience: company ? "everyone" : "me",
    teams: [],
    apps: [],
    runs: "asked",
    name: "",
  };

  // A starting point picked before the chat opened is its first answer,
  // already sent: the chat opens on what comes after it.
  const startingPoint = agentTemplates.find(
    ({ key }) => key === initialTemplate
  );
  const seeded =
    startingPoint === undefined
      ? undefined
      : {
          label: i18n._(startingPoint.label),
          turn: jobTurn(
            {
              ...blankPlan,
              template: startingPoint,
              job: i18n._(startingPoint.job),
            },
            0
          ),
        };
  const [rows, setRows] = useState<Row[]>(() =>
    seeded === undefined
      ? [
          { id: 1, kind: "you", text: t`Help me set up a new agent.` },
          {
            id: 2,
            kind: "grasp",
            thinking: true,
            ms: beats.open,
            text: t`Let's build it together. Tell me what it should handle and I'll take care of the rest.`,
            asks: jobAsk,
          },
        ]
      : [
          { id: 1, kind: "you", text: seeded.label },
          {
            id: 2,
            kind: "grasp",
            thinking: true,
            ms: beats.open,
            text: seeded.turn.text,
            asks: seeded.turn.asks,
          },
        ]
  );
  const ids = useRef(firstId);
  const nextId = (): number => {
    const id = ids.current;
    ids.current += 1;
    return id;
  };
  const [asking, setAsking] = useState<ChatAsked>();
  const [stage, setStage] = useState<Stage>(seeded?.turn.stage ?? "job");
  const [plan, setPlan] = useState<Plan>(seeded?.turn.plan ?? blankPlan);
  const [form, setForm] = useState<SetupForm | undefined>(seeded?.turn.form);
  const [rounds, setRounds] = useState(seeded?.turn.rounds ?? 0);
  const [text, setText] = useState("");
  // The agent made by an earlier try, deleted when it is tried again.
  const [created, setCreated] = useState<Agent>();

  // Grasp's reply that is thinking: its words once its beat is over, then
  // what it asks. Never two at once.
  const thinking = rows.find(
    (row): row is Extract<Row, { kind: "grasp" }> =>
      row.kind === "grasp" && row.thinking
  );
  const thinkingId = thinking?.id;
  const thinkingAsks = thinking?.asks;
  const thinkingMs = thinking === undefined ? 0 : beat(thinking.ms);
  useEffect(() => {
    if (thinkingId === undefined) {
      return () => {
        // Nothing thinks.
      };
    }
    const timer = setTimeout(() => {
      setRows((was) =>
        was.map((row) =>
          row.id === thinkingId && row.kind === "grasp"
            ? { ...row, thinking: false }
            : row
        )
      );
      setAsking(thinkingAsks);
    }, thinkingMs);
    return () => {
      clearTimeout(timer);
    };
  }, [thinkingId, thinkingAsks, thinkingMs]);

  /** The person's message, and Grasp's reply thinking under it. */
  const reply = (
    said: { text: string; asked?: ChatAsked } | undefined,
    answer: string,
    then?: { asks?: ChatAsked; opens?: Opens }
  ): void => {
    setAsking(undefined);
    setRows((was) => [
      ...was,
      ...(said === undefined
        ? []
        : [{ id: nextId(), kind: "you" as const, ...said }]),
      {
        id: nextId(),
        kind: "grasp" as const,
        thinking: true,
        ms: beats.reply,
        text: answer,
        ...then,
      },
    ]);
  };

  // ---- Making it --------------------------------------------------------

  /** The agent `next` says, in core. */
  const make = async (next: Plan): Promise<void> => {
    const left = gone();
    setAsking(undefined);
    setStage("making");
    const id = nextId();
    setRows((was) => [
      ...was.filter((row) => row.kind !== "failed"),
      { id, kind: "making", name: next.name, step: 0 },
    ]);
    const stepping = setTimeout(() => {
      setRows((was) =>
        was.map((row) =>
          row.id === id && row.kind === "making" ? { ...row, step: 1 } : row
        )
      );
    }, beat(beats.step));
    const brief =
      next.template === undefined
        ? ownBrief(next.job, i18n)
        : briefOf(next.template, i18n);
    const instructions = instructionsOf(brief, i18n);
    const mine = next.audience === "me";
    const [made] = await Promise.all([
      run(async (session) => {
        if (instructionsTooLong(instructions)) {
          throw instructionFileErrors.create("instructions.too_large", {
            maxLength: instructionsMaxLength,
          });
        }
        const agent = await makeSetupAgent(
          session.connections,
          {
            name: next.name,
            job: next.job,
            face: faceOf({
              shape: "orb",
              palette: lookFromName(next.name).palette,
            }),
            model: null,
            modelRole: null,
          },
          mine,
          created,
          () => {
            setCreated(undefined);
          }
        );
        setCreated(agent);
        await Promise.all(
          apps
            .filter(({ id: app }) => next.apps.includes(app))
            .map(async ({ source, id: app }) => {
              await session.connections.setAgentApp(
                agent.id,
                agentAppOf(source, app),
                true
              );
            })
        );
        const told = await saveFirstInstructions(
          session,
          agent.id,
          instructions
        );
        if (mine) {
          return { agent, told };
        }
        // What it may do from the start: reading on, changing and
        // reaching others off.
        await Promise.all(
          startingToolClasses.map(async ({ toolClass, on }) => {
            await session.connections.setAgentToolClass(
              agent.id,
              toolClass,
              on ? { who: "asClass" } : { who: "nobody" }
            );
          })
        );
        if (next.audience === "everyone") {
          await session.connections.setAgentReach(agent.id, true, {
            who: "everyone",
          });
        }
        if (next.audience === "teams") {
          await session.connections.setAgentReach(agent.id, true, {
            who: "teams",
            teams: [...next.teams],
          });
        }
        const cron = scheduleOf[next.runs];
        if (cron !== undefined) {
          await session.connections.makeAgentWake(agent.id, {
            cron,
            personId,
            opening: next.job === "" ? next.name : next.job,
          });
        }
        return { agent, told };
      }),
      wait(beat(beats.make), left),
    ]);
    clearTimeout(stepping);
    if (left.aborted) {
      return;
    }
    if (made === undefined) {
      setStage("failed");
      setRows((was) =>
        was.map((row) =>
          row.id === id ? { id, kind: "failed", plan: next } : row
        )
      );
      return;
    }
    setCreated(undefined);
    setStage("made");
    setRows((was) =>
      was.map((row) =>
        row.id === id
          ? {
              id,
              kind: "made",
              agent: made.agent,
              told: made.told,
              plan: next,
            }
          : row
      )
    );
  };

  // ---- Each answer, and what Grasp says to it ---------------------------

  /** Takes the turn an answer leads to: its plan and stage, and Grasp's reply. */
  const take = (
    said: { text: string; asked?: ChatAsked },
    turn: Turn
  ): void => {
    setPlan(turn.plan);
    setStage(turn.stage);
    setRounds(turn.rounds);
    if (turn.form !== undefined) {
      setForm(turn.form);
    }
    reply(said, turn.text, { asks: turn.asks });
  };

  /** The name Grasp suggests, and the question to create it. */
  const proposeName = (
    next: Plan,
    said: { text: string; asked?: ChatAsked },
    before?: string
  ): void => {
    take(said, nameTurn(next, rounds + 1, before));
  };

  /** A name of the person's own: taken, too long or empty asks again. */
  const takeName = (
    said: { text: string; asked?: ChatAsked },
    typed: string
  ) => {
    const name = typed.trim();
    if (name === "") {
      setStage("naming");
      reply(said, t`What should I call it? Type the name below.`);
      return;
    }
    if (name.length > agentNameMax) {
      setStage("naming");
      reply(
        said,
        t`That's a little long. Try a name of at most ${String(agentNameMax)} characters.`
      );
      return;
    }
    if (takenIn(taken, name)) {
      setStage("naming");
      reply(
        said,
        t`Another agent is already called ${name}. Try another name.`
      );
      return;
    }
    const next = { ...plan, name };
    setPlan(next);
    setRows((was) => [...was, { id: nextId(), kind: "you", ...said }]);
    void make(next);
  };

  /** The job, from a starting point or the person's own words. */
  const takeJob = (
    said: { text: string; asked?: ChatAsked },
    template: AgentTemplate | undefined,
    words: string
  ): void => {
    const job =
      template === undefined
        ? words.trim().slice(0, agentJobMax)
        : i18n._(template.job);
    take(said, jobTurn({ ...plan, template, job }, rounds));
  };

  /** The answers a question card sent, read for the stage it asked at. */
  const onAnswer = async (
    sent: string,
    given: readonly AskAnswer[]
  ): Promise<boolean> => {
    await Promise.resolve();
    const asked = asking;
    const said = { text: sent, ...(asked === undefined ? {} : { asked }) };
    const [first] = given;
    if (stage === "job") {
      const picked = first?.picked[0];
      const template = picked === undefined ? undefined : jobTemplates[picked];
      const ownWords = first?.own?.trim() ?? "";
      takeJob(said, ownWords === "" ? template : undefined, ownWords);
      return true;
    }
    if (stage === "setup" && form !== undefined) {
      proposeName({ ...plan, ...form.read(given) }, said);
      return true;
    }
    if (stage === "name") {
      const ownWords = first?.own?.trim() ?? "";
      if (ownWords !== "") {
        takeName(said, ownWords);
        return true;
      }
      if (first?.picked[0] === 1) {
        setStage("naming");
        reply(said, t`What should I call it? Type the name below.`);
        return true;
      }
      setRows((was) => [...was, { id: nextId(), kind: "you", ...said }]);
      void make(plan);
    }
    return true;
  };

  /** Where on the agent's page a follow-up is done, and what Grasp says of it. */
  const followUp = (said: string, agent: Agent): void => {
    const lower = said.toLowerCase();
    const { name } = agent;
    const opens = (tab?: AgentTab): Opens => ({
      agent: agent.id,
      name,
      ...(tab === undefined ? {} : { tab }),
    });
    const message = { text: said };
    if (/\b(?:rename|name|call)/u.test(lower)) {
      reply(
        message,
        t`You can rename ${name} from the menu on its page. It takes a second.`,
        { opens: opens() }
      );
      return;
    }
    if (/\b(?:pause|stop|turn off|disable)/u.test(lower)) {
      reply(
        message,
        t`You can pause ${name} with Pause at the top of its page, and turn it on again any time.`,
        { opens: opens() }
      );
      return;
    }
    if (/\b(?:schedule|every|daily|weekly|morning|when)/u.test(lower)) {
      reply(
        message,
        t`${name}'s times are on its Schedule tab: add one and it works on its own.`,
        { opens: opens("schedule") }
      );
      return;
    }
    if (/\b(?:who|team|access|share|everyone)/u.test(lower)) {
      reply(message, t`Who can use ${name} is on its Access tab.`, {
        opens: opens("access"),
      });
      return;
    }
    reply(
      message,
      t`Noted. Open ${name} to fine-tune its instructions, apps and schedule; it's all there.`,
      { opens: opens("instructions") }
    );
  };

  /** What the box sends: its words answer whatever waits. */
  const onSend = (): void => {
    const said = text.trim();
    if (said === "") {
      return;
    }
    setText("");
    if (stage === "job") {
      takeJob({ text: said }, undefined, said);
      return;
    }
    if (stage === "setup") {
      // Typed instead of picked: the choices as recommended.
      proposeName(
        { ...plan, ...form?.read([]) },
        { text: said },
        t`I'll start from the recommended choices; change anything on its page.`
      );
      return;
    }
    if (stage === "name" || stage === "naming" || stage === "failed") {
      takeName({ text: said }, said);
      return;
    }
    const made = rows.findLast((row) => row.kind === "made");
    if (stage === "made" && made?.kind === "made") {
      followUp(said, made.agent);
    }
  };

  // ---- Drawn ------------------------------------------------------------

  const audienceName = (of: Plan): string => {
    if (of.audience === "me") {
      return t`Just me`;
    }
    if (of.audience === "teams") {
      return formatList(
        teams
          .filter(({ teamId }) => of.teams.includes(teamId))
          .map(({ name }) => name)
      );
    }
    return t`Everyone`;
  };
  const appNames = (of: Plan): string =>
    formatList(
      apps.filter(({ id }) => of.apps.includes(id)).map(({ name }) => name)
    );

  const placeholders: Record<Stage, string> = {
    job: t`Or describe the job in your own words`,
    setup: t`Reply to Grasp`,
    name: t`Or type another name`,
    naming: t`Type a name`,
    making: t`Reply to Grasp`,
    made: t`Ask a follow-up`,
    failed: t`Type another name`,
  };
  const busy = thinking !== undefined || stage === "making";

  return (
    <div {...stylex.props(styles.page)}>
      <header
        {...stylex.props(styles.header, away && styles.headerWithTrigger)}
      >
        <h1 {...stylex.props(styles.title)}>{t`New agent`}</h1>
      </header>
      <section aria-label={t`New agent`} {...stylex.props(styles.column)}>
        <div {...stylex.props(styles.thread)}>
          <MessageScrollerProvider autoScroll>
            <MessageScroller>
              <MessageScrollerViewport aria-label={t`Messages`}>
                <MessageScrollerContent aria-busy={busy}>
                  {rows.map((row) => (
                    <MessageScrollerItem
                      key={row.id}
                      messageId={String(row.id)}
                      scrollAnchor={row.kind === "you"}
                    >
                      <ThreadRow
                        appNames={appNames}
                        audienceName={audienceName}
                        failure={failure}
                        onRetry={make}
                        row={row}
                        runNames={runNames}
                      />
                    </MessageScrollerItem>
                  ))}
                </MessageScrollerContent>
              </MessageScrollerViewport>
            </MessageScroller>
          </MessageScrollerProvider>
        </div>
        <div {...stylex.props(styles.footer)}>
          <AskOrCompose
            asking={asking}
            busy={busy}
            key={stage}
            label={t`Your reply`}
            onAnswer={onAnswer}
            onSend={onSend}
            onText={setText}
            placeholder={placeholders[stage]}
            style={styles.box}
            text={text}
          />
        </div>
      </section>
    </div>
  );
};
