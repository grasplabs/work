import { speakerOf } from "@grasp-os/shared/brain";
import type { ChatMessage } from "@grasp-os/shared/chat";
import { hoursPerWeek } from "@grasp-os/shared/thinking";
import type { ThinkingStep } from "@grasp-os/shared/thinking";
import { describe, expect, it } from "vite-plus/test";

import { testWorkspace } from "../test-workspace.ts";
import { BEAT, readFor, sayLength } from "./beats.ts";
import { CARD_ROOM, cardView, linesOf, printed, VIEW } from "./card-print.ts";
import { cardGround } from "./ground.ts";
import { hoursAt, hoursBeats, hoursMap } from "./hours.ts";
import type { FigureWork, HoursFigure } from "./hours.ts";
import type { ThinkingMap } from "./layout.ts";
import { thinkingIn, thinkingSchedule } from "./play.ts";
import { samePainBeats } from "./same-pain.ts";
import type { SamePainFigure } from "./same-pain.ts";
import { figureAt, paceOf, thinkingMap } from "./shapes.ts";
import type { ThinkingFigure } from "./shapes.ts";

// Grasp's thinking in an answer's card, as pure numbers: the same-pain
// shape from what core reads for it (its teams, what they said, in the
// brain's order), what the brain says beat by beat and how long each line
// stays up, where every neuron sits in rooms from a phone's to a large
// monitor's, and when each step plays as the steps come.

const ws = testWorkspace();
// What core's `brain.thinking` reads of the company: its teams, what each
// said by who said it (`speakerOf`), and its workflows with their hours.
const ground = cardGround({
  teams: ws.teams.map(({ id, name }) => ({ id, name })),
  statements: ws.statements.flatMap((statement) => {
    const speaker = speakerOf(
      ws.teams,
      ws.sources.find(({ id }) => id === statement.sourceId)
    );
    return speaker === undefined
      ? []
      : [
          {
            id: statement.id,
            text: statement.text,
            kind: statement.kind,
            sourceId: statement.sourceId,
            teamId: speaker.team.id,
          },
        ];
  }),
  workflows: ws.workflows.map((workflow) => ({
    id: workflow.id,
    name: workflow.name,
    hours: hoursPerWeek(workflow),
  })),
});

const step = (
  move: ThinkingStep["move"],
  notes: string[],
  text = `Step ${move}`
): ThinkingStep => ({ text, notes, shape: "same-pain", move });

const trace: ThinkingStep[] = [
  step(
    "teams",
    ws.teams.map(({ id }) => id),
    "Reading what each team says slows it down"
  ),
  step("said", ["st-forward", "st-email-mortgage"]),
  step("together", [
    "team-service",
    "team-mortgage",
    "st-forward",
    "st-email-mortgage",
  ]),
];
/** A figure of the same pain, or nothing. */
const samePain = (
  figure: ThinkingFigure | undefined
): SamePainFigure | undefined =>
  figure?.shape === "same-pain" ? figure : undefined;

const [teams, said, together] = trace.map((_, at) =>
  samePain(figureAt(trace, at, ground))
);

/** The card's width on screen, from a phone's to a large monitor's. */
const SHOWN = [300, 390, 600, 760];

/** The neurons whose soma the card's camera leaves outside its picture, at `shown` pixels wide. */
const outsideCard = (map: ThinkingMap, shown: number): string[] => {
  const [x0 = 0, y0 = 0, zoom = 1, dx = 0, dy = 0] = [
    ...cardView(map, shown).camera.matchAll(/-?\d+(?:\.\d+)?(?:e-?\d+)?/gu),
  ].map(([number]) => Number(number));
  return map.neurons
    .filter((neuron) => {
      const x = x0 + zoom * (neuron.x + dx);
      const y = y0 + zoom * (-neuron.y + dy);
      const r = zoom * neuron.r;
      return (
        x - r < 0 || x + r > VIEW.width || y - r < 0 || y + r > VIEW.height
      );
    })
    .map(({ id }) => id);
};

describe("the same pain in more than one team", () => {
  it("looks only at what is in the brain", () => {
    const made = [step("said", ["team-finance", "made-up", "st-approvals"])];
    const shown = samePain(figureAt(made, 0, ground));
    expect({
      teams: shown?.teams.map(({ id }) => id),
      words: shown?.words.map(({ id }) => id),
      nothing: figureAt([step("said", ["made-up"])], 0, ground),
    }).toStrictEqual({
      teams: ["team-finance"],
      words: ["st-approvals"],
      nothing: undefined,
    });
  });

  it("reads every team, finds what was said, and pulls the teams that said it together with a nerve between them", () => {
    expect({
      read: teams?.teams.map(({ id }) => id),
      readWords: teams?.words,
      found: said?.words.map(({ id }) => id),
      involved: said?.teams.filter((team) => team.involved).map(({ id }) => id),
      // Pulled together, one nerve between the pair, what they said beads on it.
      nerves:
        together === undefined
          ? undefined
          : thinkingMap(together, CARD_ROOM).nerves.length,
    }).toStrictEqual({
      read: ws.teams.map(({ id }) => id),
      readWords: [],
      found: ["st-forward", "st-email-mortgage"],
      involved: ["team-service", "team-mortgage"],
      nerves: 1,
    });
  });

  it("keeps a line up long enough to read: a short one two seconds or so, a long one longer, none for ever", () => {
    expect([5, 40, 200].map((letters) => readFor(letters))).toStrictEqual([
      1800, 2820, 5200,
    ]);
  });

  it("says each team's pain, then which team says the same as each thread runs, each line up as long as it takes to read", () => {
    if (teams === undefined || said === undefined || together === undefined) {
      throw new Error("The trace shows nothing");
    }
    const reading = samePainBeats(teams);
    const looking = samePainBeats(said);
    expect({
      lit: reading.map(({ lit }) => lit),
      kinds: looking.map(({ say }) => say.kind),
      last: looking.at(-1)?.say,
      found: samePainBeats(together),
      lead: teams.lead,
    }).toStrictEqual({
      lit: teams.teams.map(({ id }) => [id]),
      kinds: said.probes.map(({ holds }) => (holds ? "same" : "other")),
      last: { kind: "same", team: "Mortgage advice" },
      found: [],
      lead: readFor(trace[0]?.text.length ?? 0),
    });
    // Each beat after the step's own sentence, each line up as long as it takes to read.
    const paced = [
      { beats: reading, figure: teams },
      { beats: looking, figure: said },
    ].map(({ beats, figure }) => ({
      first: beats[0]?.at === (figure.lead ?? BEAT.lead),
      read: beats.every(
        (beat, at) =>
          at === 0 ||
          beat.at - (beats[at - 1]?.at ?? 0) ===
            readFor(sayLength(beats[at - 1]?.say ?? beat.say))
      ),
    }));
    expect(paced).toStrictEqual([
      { first: true, read: true },
      { first: true, read: true },
    ]);
    // Looking takes longest, while threads are tried and let go.
    expect(paceOf(trace[1] ?? step("said", []), [])).toBeGreaterThan(
      paceOf(trace[0] ?? step("teams", []), [])
    );
  });

  it("lays out each step's teams, and the pair's words, inside the card's room and its picture, from a phone's to a large monitor's", () => {
    const everyTeam = ws.teams.map(({ id }) => id);
    const room = CARD_ROOM;
    const laid = [teams, said, together].map((figure) => {
      const map: ThinkingMap =
        figure === undefined
          ? { neurons: [], nerves: [] }
          : thinkingMap(figure, room);
      return {
        ids: map.neurons.map(({ id }) => id),
        outside: map.neurons
          .filter(
            (neuron) =>
              Math.abs(neuron.x) + neuron.r > room.width / 2 ||
              Math.abs(neuron.y) + neuron.r > room.height / 2
          )
          .map(({ id }) => id),
        cut: SHOWN.flatMap((shown) => outsideCard(map, shown)),
      };
    });
    expect(laid).toStrictEqual([
      { ids: everyTeam, outside: [], cut: [] },
      { ids: everyTeam, outside: [], cut: [] },
      {
        ids: [
          "team-service",
          "team-mortgage",
          "st-forward",
          "st-email-mortgage",
        ],
        outside: [],
        cut: [],
      },
    ]);
  });
});

const work = (id: string, hours: number | null): FigureWork => ({
  id,
  name: `Workflow ${id}`,
  hours,
});
const works = [
  work("a", 40),
  work("b", 10),
  work("c", null),
  work("d", 100),
  work("e", 4.5),
  work("f", null),
];
const weighed = (
  move: HoursFigure["move"],
  most: string[] = []
): HoursFigure => ({ shape: "hours", move, works, most });

describe("where the hours go", () => {
  it("reads the brain's workflows, each with its note and its hours as the brain counts them", () => {
    const reading: ThinkingStep = {
      text: "Reading the work",
      notes: ["email-triage", "client-onboarding"],
      shape: "hours",
      move: "work",
    };
    const steps = [reading];
    // What core counted of one; of the other, nothing yet.
    const counted = cardGround({
      teams: [],
      statements: [],
      workflows: ws.workflows.map(({ id, name }) => ({
        id,
        name,
        hours: id === "email-triage" ? 10 : null,
      })),
    });
    expect({
      figure: hoursAt(steps, 0, counted),
      none: hoursAt([{ ...reading, notes: ["made-up"] }], 0, ground),
    }).toStrictEqual({
      figure: {
        shape: "hours",
        move: "work",
        works: [
          {
            id: "email-triage",
            name: "Email triage",
            hours: 10,
          },
          {
            id: "client-onboarding",
            name: "Client onboarding",
            hours: null,
          },
        ],
        most: [],
      },
      none: undefined,
    });
  });

  it("weighs each, a thread from the one before, then says what isn't counted and the hours in all; found, the share the most take", () => {
    const adding = hoursBeats(weighed("hours"));
    const found = hoursBeats(weighed("most", ["d", "a"]));
    expect({
      adding: adding.map(({ say }) => say),
      threads: adding.map(({ thread }) => thread),
      found: found.at(-1)?.say,
      lit: found.map(({ lit }) => lit),
    }).toStrictEqual({
      adding: [
        { kind: "weighing", name: "Workflow a", hours: 40 },
        { kind: "weighing", name: "Workflow b", hours: 10 },
        { kind: "weighing", name: "Workflow d", hours: 100 },
        { kind: "weighing", name: "Workflow e", hours: 4.5 },
        { kind: "unknown", count: 2 },
        { kind: "total", hours: 154.5 },
      ],
      threads: [
        undefined,
        ["a", "b"],
        ["b", "d"],
        ["d", "e"],
        undefined,
        undefined,
      ],
      found: { kind: "share", hours: 140, of: 154.5 },
      lit: [["a"], ["a", "d"], ["a", "d"]],
    });
  });

  it("grows each to its hours, steps what isn't known down to a quiet row at the foot, and stands in rows of three where a ring would crowd", () => {
    const many = Array.from({ length: 12 }, (_, at) => work(`w${at}`, at + 1));
    const crowded = hoursMap({ ...weighed("hours"), works: many }, CARD_ROOM);
    const wide = hoursMap(weighed("hours"), CARD_ROOM);
    const sized = (id: string): number =>
      wide.neurons.find((neuron) => neuron.id === id)?.r ?? 0;
    const foot = wide.neurons.filter((neuron) => neuron.quiet === true);
    expect({
      grows: sized("d") > sized("a") && sized("a") > sized("e"),
      foot: foot.map(({ id, state }) => [id, state]),
      under:
        Math.max(...foot.map(({ y }) => y)) <
        Math.min(
          ...wide.neurons
            .filter((neuron) => neuron.quiet !== true)
            .map(({ y }) => y)
        ),
      rows: new Set(
        crowded.neurons
          .filter((neuron) => neuron.quiet !== true)
          .map(({ x }) => Math.round(x))
      ).size,
    }).toStrictEqual({
      grows: true,
      foot: [
        ["c", "waiting"],
        ["f", "waiting"],
      ],
      under: true,
      rows: 3,
    });
  });

  it("keeps every workflow inside the card's room and its picture, from a phone's to a large monitor's", () => {
    const room = CARD_ROOM;
    const laid = [
      weighed("work"),
      weighed("hours"),
      weighed("most", ["d", "a", "b"]),
    ].map((figure) => {
      const map = hoursMap(figure, room);
      return {
        ids: map.neurons.map(({ id }) => id),
        outside: map.neurons
          .filter(
            (neuron) =>
              Math.abs(neuron.x) + neuron.r > room.width / 2 ||
              Math.abs(neuron.y) + neuron.r > room.height / 2
          )
          .map(({ id }) => id),
        cut: SHOWN.flatMap((shown) => outsideCard(map, shown)),
      };
    });
    expect(laid).toStrictEqual([
      { ids: ["a", "b", "c", "d", "e", "f"], outside: [], cut: [] },
      { ids: ["a", "b", "d", "e", "c", "f"], outside: [], cut: [] },
      { ids: ["a", "b", "d"], outside: [], cut: [] },
    ]);
  });
});

describe("the card in an answer", () => {
  it("names the finding under its neurons, a name on at most two lines, and only the hours where a name has no room", () => {
    const found = hoursMap(weighed("most", ["d", "a"]), {
      width: 720,
      height: 420,
    });
    const reading = hoursMap(weighed("work"), { width: 720, height: 420 });
    expect({
      finding: cardView(found, VIEW.width).naming,
      reading: cardView(reading, VIEW.width).naming,
      phone: cardView(found, 120).letters,
      lines: linesOf("Handing a signed mortgage file to onboarding", 18),
    }).toStrictEqual({
      finding: true,
      reading: false,
      phone: 0,
      lines: ["Handing a signed", "mortgage file to…"],
    });
  });

  it("prints a neuron from the brain's own designs, the same each time, its soma hollow while it waits", () => {
    const {
      neurons: [neuron],
    } = hoursMap(weighed("hours"), { width: 720, height: 420 });
    if (neuron === undefined) {
      throw new Error("The shape shows nothing");
    }
    const known = printed({ ...neuron, state: "known", bare: true }, 24);
    const waiting = printed({ ...neuron, state: "waiting", bare: true }, 24);
    expect({
      same: printed({ ...neuron, state: "known", bare: true }, 24),
      hollow: waiting.length < known.length,
    }).toStrictEqual({ same: known, hollow: true });
  });
});

const at = "2026-10-29T09:00:00.000Z";
describe("playing Grasp's thinking as it comes", () => {
  it("shows each step when it arrives, but never before the one before had its own time", () => {
    expect([
      thinkingSchedule(1000, [2600, 4600, 2600]),
      thinkingSchedule(1000, [2600, 4600, 2600], [1000, 1200, 20_000]),
    ]).toStrictEqual([
      [1000, 3600, 8200],
      [1000, 3600, 20_000],
    ]);
  });

  it("keeps each question's steps, in the order they came", () => {
    const shown = step("teams", ["team-service"]);
    const messages: ChatMessage[] = [
      { id: 1, role: "user", text: "Same pain anywhere?", at },
      {
        id: 2,
        role: "assistant",
        text: "",
        code: [],
        tools: [],
        end: "done",
        at,
      },
      {
        id: 3,
        role: "result",
        callId: "c1",
        text: "Shown in the card in your answer.",
        failed: false,
        thinking: shown,
        at,
      },
      {
        id: 4,
        role: "result",
        callId: "c2",
        text: "Not in the brain",
        failed: true,
        at,
      },
      {
        id: 5,
        role: "assistant",
        text: "Both forward.",
        code: [],
        tools: [],
        end: "done",
        at,
      },
    ];
    expect(thinkingIn(messages)).toStrictEqual([
      { questionId: 1, steps: [shown], calls: ["c1"] },
    ]);
  });
});
