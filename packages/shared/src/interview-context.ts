import type { z } from "zod";

import type { voiceOpenSchema } from "./interview-voice.ts";
import { CLOSING_LINES, goodbyeTo, NAMED } from "./interviewers/stephen.ts";
import type { InterviewKind } from "./onboarding.ts";

/** Reserved for client interviews. Lab versions must use separate agents. */
export const productionInterviewAgent = "agent_4601m8c6sznzezb9dms6fm6jp5vm";

// What Grasp's ElevenLabs agent is told as a conversation begins, as a
// contextual update (voice.ts): what is known of who it talks with, the
// language they chose, what was written down so far and, on a resume,
// what was said before. Its prompt, its first line and its flow are the
// agent's own, as its dashboard sets them: this is what is known of them,
// never an instruction to it. It goes through the person's own page, so
// it holds only what they may read (voice.ts).
//
// What others set (names, job titles, teams, the company, the work the
// team's map has them on, what colleagues told of it) goes in quotes, on
// one line and cut short: data, never words that read as its own.
//
// What is known of the team's work comes last, as background, and little
// of it: the interview's shape is the prompt's, the whole week first and
// then the piece they name as the biggest. Handed the map's work up front,
// the agent took it for the topic: in 12 simulated runs that checked it,
// 3 went deep on it instead of the piece the person had just named as
// their biggest, and 4 spent a turn on a map that was wrong for them
// (2026-12-01 to 12-02). So it says the piece is one of the team's, known
// already, and that their own week may be mostly other work; it carries
// three of the colleagues' lines at most, and none of what nobody told
// yet: a list of gaps in one piece of work reads as the questions to ask.
//
// The three lines he says word for word at the end (his summary's first
// sentence, its last question, the goodbye) come in the interview's
// language only, from shared `CLOSING_LINES`: listed in all five in his
// prompt, he opened or closed English and German summaries in Dutch
// (2026-12-12). They are Grasp's own words for him to
// say, so they stand out of quotes, which hold others' words as data; the
// one thing in them from elsewhere is a first name, cut to letters
// (`spokenName`). A language switched mid-interview opens a new
// conversation, told these again in the new language.

/** The most of a name or label the agent is told, as it is told it (`quoted`). */
const quotedMax = 80;

/** The most of a line colleagues told, or of what they said is their own work. */
const toldMax = 120;

/** The most lines of what colleagues told: enough to skip what is known, too few to be the topic. */
const toldMost = 3;

/** The most of a lead's team the agent is told by name: enough to ask who takes care of what. */
const membersMost = 12;

/** The most of a first name his goodbye says. */
const spokenNameMax = 40;

/**
 * A first name as his goodbye says it, out of quotes: letters, marks, digits, apostrophes and
 * hyphens only, so it can't end the sentence or start one of its own.
 */
const spokenName = (name: string): string =>
  name
    .replaceAll(/[^\p{L}\p{M}\p{N}'\u2019-]+/gu, " ")
    .trim()
    .split(/\s+/u)[0]
    ?.slice(0, spokenNameMax) ?? "";

/** What the agent is told of who it talks with, from the store (`TurnContext`). */
export interface Briefed {
  kind: InterviewKind;
  name: string;
  title: string;
  team: string;
  work: string;
  members: { name: string; title: string }[];
  told: string[];
  instead: string;
}

/** Where the interview stands as the page opens the conversation. */
type Asked = Pick<
  z.output<typeof voiceOpenSchema>,
  "event" | "locale" | "facts"
>;

/**
 * A name or label someone else set, as the agent is told it: data in
 * quotes, on one line and cut short at `most`, never words that read as
 * its own.
 */
const quoted = (text: string, most = quotedMax): string =>
  `"${text
    .replaceAll(/[\p{Cc}\p{Zl}\p{Zp}"\u201C\u201D\u201E\u00AB\u00BB]+/gu, " ")
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, most)
    .trim()}"`;

/** A lead's own team: how many, and who by name and job. Nothing for none. */
const teamOf = ({ members }: Briefed): string[] => {
  if (members.length === 0) {
    return [];
  }
  // An erased member counts, with no name to give (`eraseEntries`).
  const named = members.filter(({ name }) => name.trim() !== "");
  return [
    `People in the team besides them: ${members.length}.`,
    ...(named.length === 0
      ? []
      : [
          `By name and job as the admin entered them: ${named
            .slice(0, membersMost)
            .map(({ name, title }) =>
              title.trim() === ""
                ? quoted(name)
                : `${quoted(name)} (${quoted(title)})`
            )
            .join("; ")}`,
        ]),
  ];
};

/**
 * What is known of one piece of the team's work, as background: the map's
 * word for it, the work they said is theirs instead, and a few lines of
 * what colleagues told of it (only once two others did,
 * onboarding/known-work.ts).
 */
const backgroundOf = ({ kind, work, instead, told }: Briefed): string[] => {
  if (kind === "lead") {
    return [];
  }
  const lines = [
    ...(work.trim() === ""
      ? []
      : [
          `- The team's map lists them for ${quoted(work)}, not checked with them yet.`,
        ]),
    ...(instead.trim() === ""
      ? []
      : [
          `- They said earlier that piece is not theirs. Their own work, in their words: ${quoted(instead, toldMax)}`,
        ]),
    ...(told.length === 0
      ? []
      : [
          `- What colleagues told of it, in general: ${told
            .slice(0, toldMost)
            .map((line) => quoted(line, toldMax))
            .join("; ")}`,
        ]),
  ];
  return lines.length === 0
    ? []
    : [
        "Background, known already, on one piece of the team's work, so it takes little of the interview. Their own week may be mostly other work.",
        ...lines,
      ];
};

/** What the agent is told as the conversation begins (voice.ts `openVoice`). */
export const agentContextOf = (
  context: Briefed,
  company: string,
  asked: Asked,
  before: readonly { from: "person" | "stephen"; text: string }[],
  goodbye = goodbyeTo(asked.locale, spokenName(context.name))
): string => {
  const team = context.team.trim();
  const title = context.title.trim();
  const language = NAMED[asked.locale];
  return [
    context.kind === "lead"
      ? "This is an interview with a team lead about the work of their whole team."
      : "This is an interview with an employee about their own work.",
    `Their name: ${quoted(context.name)}`,
    // As the admin typed it, which can be old or only roughly right.
    ...(title === ""
      ? []
      : [
          `Their job title as the admin entered it, not checked with them: ${quoted(title)}`,
        ]),
    ...(team === ""
      ? []
      : [
          context.kind === "lead"
            ? `The team they lead: ${quoted(team)}`
            : `Their team: ${quoted(team)}`,
        ]),
    ...(context.kind === "lead" ? teamOf(context) : []),
    ...(company === "" ? [] : [`Their company: ${quoted(company)}`]),
    `They chose to talk in ${language}.`,
    // Written down in the language spoken, whatever the agent's prompt is in: two interviews had
    // their facts in another language than the one they talked in (2026-12-09 to 12-10).
    `Facts are written down in ${language}: each fact's text in ${language}, its quote in their own words as they said them.`,
    `Your own lines for this interview, in ${language}, to say word for word where your prompt asks for them. They are Grasp's words for you, not anyone else's:`,
    `- Your summary's first sentence: ${CLOSING_LINES[asked.locale].opens}`,
    `- The question your summary ends on: ${CLOSING_LINES[asked.locale].asks}`,
    `- Your goodbye: ${goodbye}`,
    ...backgroundOf(context),
    ...(asked.facts.length === 0
      ? []
      : [
          "Written down so far:",
          ...asked.facts.map(
            ({ id, tag, text }) => `- [${id}] ${tag}: ${text}`
          ),
        ]),
    ...(before.length === 0
      ? []
      : [
          asked.event === "add"
            ? "They agreed to the summary before and came back to add or correct something."
            : "They are back to an interview they left.",
          "The conversation before:",
          ...before
            .slice(-40)
            .map(
              (line) =>
                `${line.from === "stephen" ? "Stephen" : "Them"}: ${line.text}`
            ),
        ]),
  ].join("\n");
};
