import type {
  AssistantMessage,
  AssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { requestErrors } from "@grasp-os/shared/errors";
import {
  answerOf,
  checkedTurn,
  earlyNext,
  earlyOpening,
  earlyPlainLine,
  fileCalled,
  interviewTurnMaxBytes,
  interviewTurnRequestSchema,
  notesSchema,
  onlyLine,
  onlyNotes,
  plainLine,
  turnLinesMax,
  waitsForMore,
} from "@grasp-os/shared/interview-turn";
import type {
  EarlyNext,
  InterviewEvent,
  InterviewTurnRequest,
  TurnEvent,
} from "@grasp-os/shared/interview-turn";
import { log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { interviewerNames } from "@grasp-os/shared/onboarding";

import { errorResponse } from "../errors.ts";
import { modelSettings, modelForRole, models } from "../models.ts";
import type { ModelCall } from "../models.ts";
import { readOrganization } from "../organization.ts";
import { boundedText, jsonOf } from "../request-body.ts";
import { interviewCaller } from "./interview-caller.ts";
import { interviewerText, notesText } from "./interviewer-text.ts";
import { stephenVersion } from "./lab-marks.ts";
import { linkHeaders, linkRefusal, noCallerRefusal } from "./links.ts";
import { stillOpen } from "./still-open.ts";
import { onboardingStore } from "./store.ts";
import type { Took, TurnContext } from "./store.ts";

// One turn of someone's interview, `POST /api/interview/turn`, on their own
// link: Stephen's next line as soon as it is written, and, now and then,
// what was said written down. The deployment's quick model says his line,
// in plain named lines, because whoever he talks to is waiting for it; with
// it, he marks what of what is still open their answer gave (`COVERED`), so
// what he asks next never waits for notes. Its careful one writes down what
// was said, as checked JSON, a part at a time (`writePart`): once his line
// goes to another part or to the read-back, or a few answers went
// unwritten, from the person's lines not written down yet (`since`), after
// his line is out, because nobody waits for that. In the read-back, and
// when they are back to add something, it writes down each answer. Ported
// from the prototype (grasplabs/prototype, packages/grasp:
// worker/interview.ts).
//
// What it must not do, from the threat model (GRA-307), and what stops it:
//
// - Let the page say who it is or what Stephen knows: the link's secret
//   and the session of the account it belongs to are checked
//   (interview-caller.ts, the store), and who they are, their
//   team, their lead and what Stephen knows come from it (`turnContext`).
//   The page sends only the conversation, which it holds.
// - Tell the company who talked, and when: every gateway call is made by
//   the system for `onboarding.interview`, never in anyone's name, and
//   onboarding calls always count as carrying sensitive data
//   (model-rules.ts), so only models the rules allow for that are used.
// - Let a line out that breaks his rules: it is put right before it goes
//   (`asStephenSays`), and a fact whose words weren't said is left out
//   (`checkedTurn`), and counted in the log, never with its words.
// - Run up the bill: the body is bounded, the store limits calls per link,
//   the conversation sent is its last lines, and a turn given up halfway
//   is cut off at once, and still counted for what it took.

/** What the gateway is told every call of an interview is for. */
const purpose = "onboarding.interview";

/** The most the line's model writes: six short lines. */
const lineTokens = 400;
/** The most the notes' model writes: the facts of one answer. */
const notesTokens = 4000;
/** The most the notes of a part write: the facts of a few answers. */
const partNotesTokens = 8000;
/**
 * How many answers may go unwritten within a part before they are
 * written down anyway: the read-back waits for at most the last few.
 */
const notesEvery = 4;
/** How often a turn whose notes are still being written says it is still there: well within the page's patience. */
const aliveMs = 5000;
/**
 * How long the notes of a part may take, each try: two tries stay within
 * what the page waits for them before the read-back (loop.ts `writtenWaitMs`).
 */
const partNotesMs = 25_000;

/**
 * A turn as Stephen is asked for it: the page's request, without the link
 * it came on, and without the interviewer it names. The onboarding's pages
 * still send one until they drop the choice; Stephen holds every interview.
 */
export type TurnAsked = Omit<InterviewTurnRequest, "secret" | "interviewer">;

/** What happened, as Stephen is told it, for someone called `name`. */
const happenedOf = (
  turn: TurnAsked,
  name: string
): Record<InterviewEvent, string> => {
  const last = turn.lines.at(-1);
  return {
    start: `The interview starts now. ${name} has just pressed start. Say your first line.`,
    answer:
      last?.typed === true
        ? `${name} typed their answer.`
        : `${name} answered out loud; it is written as speech recognition heard it.`,
    resume: `${name} left and has just come back. Say in one short sentence where you were, then ask what comes next.`,
    file: `${name} shared a file. You see only what it is called, not what kind of file it is or what is in it. Speak of it by that name with the word for a file, as "the workflow file"; never say a file ending such as pdf. Say in a few words what you see, thank them, and ask whether it is a normal one or a difficult one.`,
    nudge: `${name} stopped mid-sentence and has stayed quiet since. Answer with what there is.`,
    readback: `You read these lines back to ${name}: ${(turn.reading ?? []).join(", ")}. Their last line is their answer to that.`,
    add: `${name} agreed to the read-back earlier and has just come back on their link to add something. Ask what they would like to add or put right.`,
  };
};

/** Their work as a whole takes 4 minutes at most: a talker can fill the whole interview with it. */
const weekPartMinutes = 4;

/**
 * What the record still misses, as Stephen is told it each turn
 * (`stillOpen`), as what was said about the work, never an order to him.
 * Not once the interview is at the read-back or they are back to add
 * something: nothing more is asked for then.
 */
const openOf = (turn: Situation, kind: TurnContext["kind"]): string[] => {
  if (turn.phase === "readback" || turn.adding) {
    return [];
  }
  const open = stillOpen(kind, turn.covered, turn.phase);
  // In the part about AI nothing is listed, and he is not sent on either:
  // the one follow-up his script allows there is his to ask.
  if (open.length === 0 && turn.phase === "you") {
    return [];
  }
  return [
    "",
    "What is still open, most important first, as it stood before their last answer:",
    open.length === 0
      ? "Nothing: go to the read-back."
      : open.map(({ key, ask }) => `- [${key}] ${ask}`).join("\n"),
  ];
};

/** What of a turn tells where the interview stands, without its conversation. */
export type Situation = Pick<
  TurnAsked,
  "phase" | "minutes" | "adding" | "facts" | "covered"
>;

/** Who they are and what the interview is about, as Stephen and the notes are told it. */
const aboutOf = (context: TurnContext, company: string): string[] => {
  const { name, team, lead, work, kind, known } = context;
  const toLearn =
    work === ""
      ? "The work to learn about: not named yet. In part 3, take the piece that repeats most and costs them most time, by what they said in part 2, and learn that one."
      : `The work to learn about: ${work}.`;
  const teamLead =
    lead === null
      ? ' You do not know who their team lead is: say "I was told" instead.'
      : ` Their team lead, who pointed you to them: ${lead}.`;
  return [
    `The company: ${company === "" ? "the company" : company}.`,
    kind === "lead"
      ? `You talk with: ${name}, who leads ${team === "" ? "the team" : team}. This is the interview about the work of the whole team.`
      : `You talk with: ${name}${team === "" ? "" : `, ${team}`}.${teamLead}`,
    kind === "lead"
      ? "The work to learn about: everything the team does, and who does which."
      : toLearn,
    ...(known === "" ? [] : ["", "What Grasp knows already:", known]),
  ];
};

/** What was written down so far, by id, as it is told; none while nothing is. */
const writtenOf = (facts: Situation["facts"]): string[] =>
  facts.length === 0
    ? []
    : [
        "",
        "What was written down so far:",
        facts
          .map((fact) => `- [${fact.id}] ${fact.tag}: ${fact.text}`)
          .join("\n"),
      ];

/**
 * Where the interview stands, as Stephen is told it: who he talks to and
 * about what, what Grasp knows already, how long it has run, what was
 * written down and what is still open. Who they are comes from the store.
 * The first part of every turn's brief (`briefOf`), and what a live voice
 * session is told, and told again after each answer (voice.ts).
 */
export const situationOf = (
  turn: Situation,
  context: TurnContext,
  company: string
): string[] => [
  ...aboutOf(context, company),
  `Minutes since they pressed start: ${turn.minutes.toFixed(1)}. The part you were in: ${turn.phase}.`,
  ...(context.kind === "own" &&
  turn.phase === "week" &&
  turn.minutes > weekPartMinutes
    ? [
        "Part 2 has taken more than 4 minutes. Your next line starts part 3: name the piece you now look at up close, and ask about it.",
      ]
    : []),
  ...(turn.adding
    ? [
        "They agreed to everything you wrote down before, and are back to add something: stay with that, then read back only what is new.",
      ]
    : []),
  ...writtenOf(turn.facts),
  ...openOf(turn, context.kind),
];

/**
 * What Stephen is told for one turn: where the interview stands
 * (`situationOf`), the conversation, and what just happened. The
 * conversation comes from the page, or, in a live voice session, from
 * what Mistral wrote down of it.
 */
export const briefOf = (
  turn: TurnAsked,
  context: TurnContext,
  company: string
): string => {
  const self = interviewerNames.stephen;
  const lines = turn.lines.slice(-turnLinesMax);
  return [
    ...situationOf(turn, context, company),
    "",
    "The conversation so far:",
    lines.length === 0
      ? "(nothing yet)"
      : lines
          .map(
            (line) =>
              `${line.from === "stephen" ? self : context.name}: ${answerOf(line.text)}${line.file === undefined ? "" : ` [shared a file called "${fileCalled(line.file)}"]`}`
          )
          .join("\n"),
    "",
    `What just happened: ${happenedOf(turn, context.name)[turn.event]}`,
  ].join("\n");
};

/** Marks a line of theirs that is not written down yet, for the notes of a part. */
const unwrittenMark = "»";

/**
 * What the notes of a part are told: who the interview is with, what was
 * written down so far, and the whole conversation, with each line of
 * theirs from `since` on marked as not written down yet.
 */
export const notesBriefOf = (
  turn: TurnAsked,
  context: TurnContext,
  company: string
): string => {
  const self = interviewerNames.stephen;
  return [
    ...aboutOf(context, company),
    ...writtenOf(turn.facts),
    "",
    `The conversation, with their answers not written down yet marked ${unwrittenMark}:`,
    ...turn.lines.map(
      (line, at) =>
        `${line.from === "person" && at >= turn.since ? `${unwrittenMark} ` : ""}${line.from === "stephen" ? self : context.name}: ${answerOf(line.text.replaceAll(unwrittenMark, ""))}${line.file === undefined ? "" : ` [shared a file called "${fileCalled(line.file)}"]`}`
    ),
  ].join("\n");
};

/** What the notes of a part are told last. */
const onlyPartNotes = `Answer only with what you write down from their answers marked ${unwrittenMark}: the facts, and the changes to facts from before. When they said nothing new about the work, both are empty.`;

/** Why a turn went wrong, as the page is told it. */
export class TurnFailedError extends Error {
  override name = "TurnFailedError";
  readonly status: number;

  constructor(message: string, status: number, options?: ErrorOptions) {
    super(message, options);
    this.status = status;
  }
}

const lostThread = () =>
  new TurnFailedError("Stephen lost his thread. Say it once more.", 502);

/** The gateway's own refusals, as the stream ends with them (models.ts). */
const gatewayRefusal = /^The model call was refused \((?<code>[a-z_.]+)\)/u;

/** What a gateway refusal tells the page: busy is worth a retry, the rest isn't. */
const refusalOf = (code: string | undefined): TurnFailedError =>
  code === "model.rate_limited"
    ? new TurnFailedError("Stephen is busy. Try again in a minute.", 429)
    : new TurnFailedError("Stephen could not be reached. Try again.", 502);

/** The text a finished answer holds; it throws when there is none to use. */
const textOfAnswer = (answer: AssistantMessage): string => {
  const text = answer.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");
  if (answer.stopReason === "error" || answer.stopReason === "aborted") {
    const code = gatewayRefusal.exec(answer.errorMessage ?? "")?.groups?.code;
    throw code === undefined
      ? new TurnFailedError(
          "Stephen could not answer that. Say it another way.",
          502,
          {
            cause: "declined",
          }
        )
      : refusalOf(code);
  }
  if (text.trim() === "" || answer.stopReason === "length") {
    throw lostThread();
  }
  return text;
};

/** What one call took, as the onboarding counts it. */
const tookOf = (
  model: string,
  usage: AssistantMessage["usage"] | undefined
): Took | null =>
  usage === undefined
    ? null
    : {
        purpose: "interviews",
        model,
        tokensIn: usage.input + usage.cacheRead + usage.cacheWrite,
        tokensCached: usage.cacheRead,
        tokensOut: usage.output,
      };

interface Turn {
  env: Env;
  turn: TurnAsked;
  context: TurnContext;
  requestId: string;
  system: string;
  brief: string;
  /** What the notes of a part are told (`notesBriefOf`). */
  notesBrief: string;
  quick: string;
  careful: string;
  signal: AbortSignal;
  send: (event: TurnEvent) => void;
  count: (took: Took | null) => void;
}

const session = (model: string) =>
  ({
    model,
    purpose,
    trigger: { type: "system" },
    work: { onboarding: true },
    effort: "low",
  }) as const;

/** Streams the line's model; `onText` sees everything written so far. */
const speak = async (
  { env, system, brief, signal, count }: Turn,
  model: string,
  onText: (written: string) => void
): Promise<string> => {
  const agent = await models(env).agent({
    ...session(model),
    maxTokens: lineTokens,
  });
  const stream: AssistantMessageEventStream = agent.stream(
    agent.model,
    normalizeContext({
      systemPrompt: system,
      messages: [
        {
          role: "user",
          content: `${brief}\n\n${onlyLine}`,
          timestamp: Date.now(),
        },
      ],
    }),
    { signal }
  );
  let written = "";
  for await (const event of stream) {
    if (event.type === "text_delta") {
      written += event.delta;
      onText(written);
    }
  }
  const answer = await stream.result();
  count(tookOf(model, answer.usage));
  return textOfAnswer(answer);
};

/**
 * Asks the notes' model what to write down from what was just said: in a
 * turn, and after each answer in a live voice session (voice.ts).
 */
export const write = async (
  {
    env,
    system,
    brief,
    signal,
    count,
  }: Pick<Turn, "env" | "system" | "brief" | "signal" | "count">,
  model: string
): Promise<unknown> => {
  const call: ModelCall<unknown> = {
    ...session(model),
    system,
    input: `${brief}\n\n${onlyNotes}`,
    schema: notesSchema,
    maxTokens: notesTokens,
    signal,
  };
  try {
    const { output, usage } = await models(env).call(call);
    count({
      purpose: "interviews",
      model,
      tokensIn: usage.inputTokens,
      tokensCached: usage.cacheRead,
      tokensOut: usage.outputTokens,
    });
    return output;
  } catch (error) {
    const code = modelErrors.codeOf(error);
    throw code === undefined ? lostThread() : refusalOf(code);
  }
};

/**
 * Asks the notes' model to write down a part of the interview: the
 * person's lines from `since` on, with a short text of its own
 * (`notesText`). Asked once more of the quick model when the careful one
 * fails: notes that never come are written down with the next part.
 */
const writePart = async (held: Turn): Promise<unknown> => {
  const { env, turn, notesBrief, signal, count, careful, quick } = held;
  const { text: system } = await notesText(turn.locale);
  const ask = async (model: string): Promise<unknown> => {
    const { output, usage } = await models(env).call({
      ...session(model),
      system,
      input: `${notesBrief}\n\n${onlyPartNotes}`,
      schema: notesSchema,
      maxTokens: partNotesTokens,
      timeoutMs: partNotesMs,
      signal,
    } satisfies ModelCall<unknown>);
    count({
      purpose: "interviews",
      model,
      tokensIn: usage.inputTokens,
      tokensCached: usage.cacheRead,
      tokensOut: usage.outputTokens,
    });
    return output;
  };
  try {
    try {
      return await ask(careful);
    } catch (error) {
      if (signal.aborted || careful === quick) {
        throw error;
      }
      return await ask(quick);
    }
  } catch (error) {
    const code = modelErrors.codeOf(error);
    throw code === undefined ? lostThread() : refusalOf(code);
  }
};

/** A promise's outcome, kept to be looked at later: started early, it never goes unhandled. */
type Settled = { ok: true; value: unknown } | { ok: false; error: unknown };

const settled = async (promise: Promise<unknown>): Promise<Settled> => {
  try {
    return { ok: true, value: await promise };
  } catch (error) {
    return { ok: false, error };
  }
};

/** For a line nobody hears as it is written: the one asked again. */
const unheard = (): void => undefined;

/** One of the person's lines from `since` on, by where it stands in the turn's lines. */
interface Unwritten {
  text: string;
  typed?: boolean;
  at: number;
}

/** The person's lines from `since` on: what the notes of a part write down. */
const unwrittenOf = ({ lines, since }: TurnAsked): Unwritten[] =>
  lines.flatMap(({ from, text, typed }, at) =>
    from === "person" && at >= since
      ? [{ text, ...(typed === true ? { typed } : {}), at }]
      : []
  );

/**
 * Whether the notes of a part are written in this turn: his line goes to
 * another part, to the read-back or to the end, or a few answers went
 * unwritten (`notesEvery`).
 */
const partEnds = (
  turn: TurnAsked,
  unwritten: number,
  next: EarlyNext | null
): boolean =>
  unwritten > 0 &&
  (unwritten >= notesEvery ||
    next?.wants === "readback" ||
    next?.wants === "end" ||
    (next !== null && next.phase !== null && next.phase !== turn.phase));

/**
 * One turn: the line as soon as it is written (its first short sentence
 * even sooner, then where the interview goes), what was written down once
 * the line is out, then the whole turn checked. A line the model declines
 * is asked once more of the careful one; anything else that fails is the
 * page's to try again. In the read-back and when they are back to add
 * something, each answer is written down, and notes that fail fail the
 * turn, as the read-back is where they are put right; otherwise a part at
 * a time (`partEnds`), and notes that fail leave the turn as it is: what
 * they would have held is written down with the next part.
 */
const holdTurn = async (held: Turn): Promise<void> => {
  const { turn, quick, careful, send, requestId } = held;
  const perAnswer = turn.event === "readback" || turn.adding;
  const unwritten = perAnswer ? [] : unwrittenOf(turn);
  let opened = false;
  let early = false;
  let steered = false;
  const noting: { notes: Promise<Settled> | null; readsBack: boolean } = {
    notes: null,
    readsBack: false,
  };
  const writeNotes = (): void => {
    if (noting.notes !== null) {
      return;
    }
    send({ noting: true });
    // Nothing else comes while they are written: the page hears it is
    // still there, by being told again.
    const alive = setInterval(() => {
      send({ noting: true });
    }, aliveMs);
    noting.notes = (async () => {
      try {
        return await settled(
          perAnswer ? write(held, careful) : writePart(held)
        );
      } finally {
        clearInterval(alive);
      }
    })();
  };
  /** Once his line is out and where it goes is known: the notes, when this turn writes them. */
  const noteAfter = (written: string, next: EarlyNext | null): void => {
    // He waits for the rest, or says nothing: nothing is written down yet.
    if (
      waitsForMore(written) ||
      (!perAnswer && earlyPlainLine(written) === false)
    ) {
      return;
    }
    if (perAnswer || partEnds(turn, unwritten.length, next)) {
      noting.readsBack = next?.wants === "readback" || next?.wants === "end";
      writeNotes();
    }
  };
  const onText = (written: string) => {
    if (!(opened || early)) {
      const opening = earlyOpening(written);
      opened = opening !== null;
      if (opening !== null) {
        send({ opening });
      }
    }
    if (!early) {
      const line = earlyPlainLine(written);
      early = line !== null;
      if (line !== null && line !== false) {
        send({ line });
      }
      // His line is out: each answer of the read-back is written down
      // from now on, unless he waits for the rest of it.
      if (early && perAnswer) {
        noteAfter(written, null);
      }
    }
    if (early && !steered) {
      const next = earlyNext(written);
      steered = next !== null;
      if (next !== null) {
        send({ next });
        noteAfter(written, next);
      }
    }
  };
  let said: string;
  try {
    said = await speak(held, quick, onText);
  } catch (error) {
    if (!(error instanceof TurnFailedError && error.cause === "declined")) {
      throw error;
    }
    // Declined: asked once more, of the careful model. His line then
    // comes with the whole turn.
    said = await speak(held, careful, unheard);
  }
  const line = plainLine(said);
  if (line.more !== true) {
    noteAfter(said, earlyNext(said));
  }
  const written = noting.notes === null ? null : await noting.notes;
  if (written?.ok === false) {
    // Going to the read-back, no later part writes them down: the page
    // asks for the turn again.
    if (perAnswer || noting.readsBack) {
      throw written.error;
    }
    log.warn("interview.notes_failed", { requestId });
  }
  const noted = written?.ok === true ? written.value : {};
  const { turn: checked, dropped } = checkedTurn(
    {
      ...line,
      ...(typeof noted === "object" ? noted : {}),
      noted: written?.ok === true && line.more !== true,
    },
    perAnswer
      ? {
          answers: turn.lines.filter(({ from }) => from === "person"),
          known: turn.facts.map(({ id }) => id),
          phase: turn.phase,
        }
      : {
          answers: unwritten,
          known: turn.facts.map(({ id }) => id),
          phase: turn.phase,
          whole: true,
        }
  );
  // What he wrote down and was left out used to go unseen: how many and
  // why, so a model that quotes badly shows. Never the words.
  if (dropped.unknownTag + dropped.noText + dropped.notSaid > 0) {
    log.info("interview.notes_dropped", { requestId, ...dropped });
  }
  send({
    turn: {
      ...checked,
      // Where each fact's words stand: among the turn's lines.
      facts: checked.facts.map(({ at, ...fact }) => {
        const line_ = at === undefined ? undefined : unwritten[at]?.at;
        return line_ === undefined ? fact : { ...fact, at: line_ };
      }),
    },
  });
};

const encoder = new TextEncoder();

/** The organization's name, as Stephen is told it. */
export const companyOf = async (env: Env): Promise<string> => {
  const { name } = await readOrganization(env);
  return name;
};

/** One turn to hold, from what is known of who it is with. */
export interface TurnInput {
  env: Env;
  turn: TurnAsked;
  context: TurnContext;
  /** The company's name, while it is read. */
  company: Promise<string>;
  requestId: string;
  ctx: Pick<ExecutionContext, "waitUntil">;
  /** Counts what each call took. */
  meter: (took: Took) => Promise<void>;
  /**
   * Keeps what the turn ran on, for the staff's numbers: the mark of the
   * text that speaks. A link's turn has one; the Stephen Lab's has none.
   */
  ran?: (mark: string) => Promise<void>;
}

/**
 * Holds one turn: the events, a line of JSON at a time, as the page reads
 * them. Someone's own link comes here once the store said who they are;
 * so does the Stephen Lab's fixed input (lab.ts), with who they are given.
 */
export const turnStream = async ({
  env,
  turn,
  context,
  company,
  requestId,
  ctx,
  meter,
  ran,
}: TurnInput): Promise<Response> => {
  const settings = await modelSettings(env);
  // No provider connected yet: the interview isn't set up, as the person
  // with the link is told; the log says why (`model.no_provider`).
  const connected = settings.models.length > 0;
  const quick = connected ? modelForRole(settings, "quick") : undefined;
  const careful = connected ? modelForRole(settings, "careful") : undefined;
  if (quick === undefined || careful === undefined) {
    log.error("interview.no_model", {
      requestId,
      ...(connected ? {} : { code: "model.no_provider" }),
    });
    return Response.json(
      { error: "The interview is not set up yet.", status: 503 },
      { status: 503, headers: linkHeaders }
    );
  }
  const [{ text: system, mark }, name] = await Promise.all([
    interviewerText(context.kind, turn.locale),
    company,
  ]);
  const cut = new AbortController();
  const counting: Promise<void>[] = ran === undefined ? [] : [ran(mark)];
  const count = (took: Took | null) => {
    if (took !== null) {
      counting.push(meter(took));
    }
  };
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const deliver = async (event: TurnEvent): Promise<void> => {
    try {
      await writer.write(encoder.encode(`${JSON.stringify(event)}\n`));
    } catch {
      // The page went away: the turn is given up (below).
      cut.abort();
    }
  };
  const send = (event: TurnEvent) => {
    if (!cut.signal.aborted) {
      void deliver(event);
    }
  };
  // Given up because they talked on, the page closes its end: both models
  // are cut off at once, and what they took is still counted, as the turn
  // runs on until it is (`waitUntil`).
  const given = async (): Promise<void> => {
    try {
      await writer.closed;
    } catch {
      cut.abort();
    }
  };
  void given();
  const held = (async () => {
    try {
      await holdTurn({
        env,
        turn,
        context,
        requestId,
        system,
        brief: briefOf(turn, context, name),
        notesBrief: notesBriefOf(turn, context, name),
        quick,
        careful,
        signal: cut.signal,
        send,
        count,
      });
    } catch (error) {
      const failed =
        error instanceof TurnFailedError
          ? error
          : refusalOf(modelErrors.codeOf(error));
      if (!(error instanceof TurnFailedError || cut.signal.aborted)) {
        log.error("interview.turn_failed", { requestId });
      }
      send({ error: failed.message, status: failed.status });
    }
    await Promise.allSettled(counting);
    await writer.close().catch(() => null);
  })();
  ctx.waitUntil(held);
  return new Response(readable, {
    headers: {
      ...linkHeaders,
      "content-type": "application/x-ndjson; charset=utf-8",
    },
  });
};

/** Someone's turn, as the page asks for it: the events, a line of JSON at a time. */
export const interviewTurnResponse = async (
  request: Request,
  env: Env,
  requestId: string,
  ctx: Pick<ExecutionContext, "waitUntil">
): Promise<Response> => {
  if (request.method !== "POST") {
    return errorResponse(
      405,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  // Who asks, before anything they sent is read (interview-caller.ts).
  const caller = await interviewCaller(env, request.headers);
  if (typeof caller === "string") {
    return noCallerRefusal(caller, requestId);
  }
  const length = Number(request.headers.get("content-length") ?? 0);
  const raw =
    length > interviewTurnMaxBytes
      ? undefined
      : await boundedText(request.body, interviewTurnMaxBytes);
  const parsed = interviewTurnRequestSchema.safeParse(
    raw === undefined ? undefined : jsonOf(raw)
  );
  if (!parsed.success) {
    return linkRefusal("interview.invalid", requestId);
  }
  const turn = parsed.data;
  const secretMark = await sha256Hex(turn.secret);
  const found = await onboardingStore(env).turnContext(
    secretMark,
    caller.account
  );
  if (!found.ok) {
    if (found.code === "interview.link_invalid") {
      log.warn("interview.link_invalid", { requestId });
    }
    return linkRefusal(found.code, requestId);
  }
  const store = onboardingStore(env);
  return await turnStream({
    env,
    turn,
    context: found.value,
    company: companyOf(env),
    requestId,
    ctx,
    // Counted through a stub of its own: the store may have restarted while
    // the turn ran, and a stub from before the restart reaches nothing.
    meter: async (took) => {
      await onboardingStore(env).meter(took);
    },
    ran: async (mark) => {
      await store.turnRan(secretMark, {
        mark,
        interviewer: "stephen",
        locale: turn.locale,
        version: stephenVersion,
      });
    },
  });
};
