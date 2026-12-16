// @vitest-environment happy-dom
import type {
  LabCommand,
  LabDetail,
  LabRecordingClip,
  LabResult,
} from "@grasp-os/shared/interview-lab";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ConversationMeasures } from "./conversation.tsx";
import { ListenAndRead, Timeline } from "./detail.tsx";
import { marksOf, sessionOf, wavOf } from "./recording.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const start = Date.UTC(2026, 11, 12, 10);
const clipId = (index: number) =>
  `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
const clip = (
  index: number,
  change: Partial<LabRecordingClip> = {}
): LabRecordingClip => ({
  id: clipId(index),
  at: start + index * 10_000,
  durationMs: 10_000,
  bytes: 640_044,
  channels: 2,
  ...change,
});

/** A clip as the participant's browser records it: a WAV header and a little silence. */
const wavBase64 = (channels = 2) => {
  const data = 64;
  const view = new DataView(new ArrayBuffer(44 + data));
  const text = (at: number, words: string) => {
    for (let index = 0; index < words.length; index += 1) {
      view.setUint8(at + index, words.codePointAt(index) ?? 0);
    }
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + data, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 16_000 * 2 * channels, true);
  view.setUint16(32, 2 * channels, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, data, true);
  return btoa(String.fromCodePoint(...new Uint8Array(view.buffer)));
};

describe("the recording as one", () => {
  it("joins clips end to end and places a line near where it was saved", () => {
    const session = sessionOf([
      clip(2),
      clip(0),
      // The participant muted for a minute between these.
      clip(1, { at: start + 70_000, durationMs: 4000 }),
    ]);
    expect(session.total).toBe(24_000);
    expect(session.clips.map((entry) => entry.start)).toStrictEqual([
      0, 10_000, 20_000,
    ]);
    expect(
      marksOf(
        session,
        [start + 8000, start + 15_000, null, start + 72_000, start + 40_000],
        [{}, { removed: true }, {}, {}, {}]
      )
    ).toStrictEqual([
      { line: 0, at: 0 },
      // Saved 2 s into the clip after the gap, 22 s into the recording.
      { line: 3, at: 12_000 },
      // Saved within a clip's length after clip 2 ended: from its end.
      { line: 4, at: 10_000 },
    ]);
  });

  it("plays only clips recorded as WAV", () => {
    expect(wavOf(wavBase64())?.type).toBe("audio/wav");
    expect(wavOf(wavBase64(1))?.type).toBe("audio/wav");
    expect(wavOf(btoa("<html>not a clip</html>".repeat(4)))).toBeNull();
    expect(wavOf("not base64!")).toBeNull();
  });
});

// The browser's media playback, which happy-dom doesn't do: each play is
// heard here, on the element the player made.
const media: HTMLMediaElement[] = [];
const urls = { made: new Set<string>(), let: new Set<string>() };
const browser = () => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(
    async function play(this: HTMLMediaElement) {
      media.push(this);
      // It plays at once, as a browser does once the clip is in.
      await Promise.resolve();
    }
  );
  let next = 0;
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
    next += 1;
    const url = `blob:test/${next}`;
    urls.made.add(url);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
    urls.let.add(url);
  });
};
const held = () => [...urls.made].filter((url) => !urls.let.has(url));
const forget = () => {
  vi.restoreAllMocks();
  media.length = 0;
  urls.made.clear();
  urls.let.clear();
  document.body.replaceChildren();
};

/**
 * Research answering reads of the interview's clips, each once asked;
 * `failing` it can't read, or with `once`, can't read the first time.
 */
const research = (failing: string[] = [], { once = false } = {}) => {
  const asked: string[] = [];
  const failed = new Set<string>();
  const waiting: ((value: null) => void)[] = [];
  const ask = async (command: LabCommand): Promise<LabResult> => {
    if (command.action !== "audio") {
      throw new Error(`Unexpected ${command.action}`);
    }
    asked.push(command.clip);
    const { promise, resolve } = Promise.withResolvers<null>();
    waiting.push(resolve);
    await promise;
    const fails =
      failing.includes(command.clip) && !(once && failed.has(command.clip));
    failed.add(command.clip);
    return fails
      ? { type: "error", message: "This interview isn’t available." }
      : { type: "audio", base64: wavBase64() };
  };
  /** Answers every read asked so far. */
  const answer = async () => {
    await act(async () => {
      for (const resolve of waiting.splice(0)) {
        resolve(null);
      }
      // oxlint-disable-next-line promise/avoid-new -- setTimeout has no promise form here
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
  };
  return { ask, asked, answer };
};

const configuration = (recordingEnabled: boolean) => ({
  promptVersion: "prompt 3",
  model: "model",
  voice: "Ruth",
  conversationSettings: "",
  rubricRevision: "rubric 1",
  activeVersions: ["Stephen v1"],
  assignmentMode: "manual" as const,
  recordingEnabled,
  trainingAllowed: false as const,
});

const interview = (change: Partial<LabDetail> = {}): LabDetail => ({
  id: "row-1",
  name: "Maya",
  team: "Finance",
  title: "",
  company: "Acme",
  locale: "en",
  kind: "own",
  version: "Stephen v1",
  retentionDays: 30,
  status: "completed",
  createdAt: start - 60_000,
  completedAt: start + 60_000,
  expiresAt: Date.UTC(2027, 0, 11),
  durationMs: 600_000,
  rating: 4,
  facts: 10,
  corrections: 0,
  turns: 12,
  review: null,
  agent: "test",
  build: "build",
  grader: null,
  access: [],
  consentAt: start - 30_000,
  feedback: null,
  notes: [],
  corrected: [],
  findings: [],
  reviewStatus: "ready",
  progress: {
    person: "completed",
    told: true,
    mode: "talk",
    phase: "readback",
    wants: "end",
    startedAt: start,
    confirmed: 0,
    adding: false,
    addedAt: 0,
    lines: [
      { from: "stephen", text: "What do you do each month?" },
      { from: "person", text: "I close the books." },
    ],
    facts: [],
  },
  lineTimes: [start + 4000, start + 33_000],
  configuration: configuration(true),
  recording: {
    consentedAt: start - 30_000,
    clips: [clip(0), clip(1), clip(2), clip(3, { durationMs: 6000 })],
  },
  ...change,
});

const keep = () => {
  // Nothing here reads the interview again.
};
const show = async (
  detail: LabDetail,
  ask?: (command: LabCommand) => Promise<LabResult>
) => {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  const root = createRoot(container);
  await act(async () => {
    // The recording with the transcript under it, as the interview's page
    // shows them: its lines play from the recording's player.
    root.render(
      <>
        <ListenAndRead interview={detail} ask={ask} refresh={keep} />
        <ConversationMeasures interview={detail} />
      </>
    );
    await Promise.resolve();
  });
  return root;
};
const button = (name: string) => {
  const found = [...document.querySelectorAll("button")].find(
    (element) => element.getAttribute("aria-label") === name
  );
  if (found === undefined) {
    throw new Error(`No button ${name}`);
  }
  return found;
};
const press = async (name: string) => {
  await act(async () => {
    button(name).click();
    await Promise.resolve();
  });
};
const clipEnds = async () => {
  await act(async () => {
    media.at(-1)?.dispatchEvent(new Event("ended"));
    await Promise.resolve();
  });
};
const text = () => document.body.textContent;
/** What the player shows and holds now: the clips read (by number), blobs held and let go. */
const look = (lab: { asked: string[] }) => ({
  asked: lab.asked.map((id) => Number(id.slice(-12))),
  held: held().length,
  let: urls.let.size,
  control:
    [...document.querySelectorAll("button")]
      .map((element) => element.getAttribute("aria-label") ?? "")
      .find((label) => label.endsWith(" recording")) ?? "",
  time: /(?:\d+:)?\d+:\d\d \/ (?:\d+:)?\d+:\d\d/u.exec(text())?.[0] ?? "",
  /** The transcript line marked as heard, and the player's words for it. */
  heard: document.querySelector('[aria-current="true"]')?.id ?? "",
  says: /Line \d+ · (?:Participant|Stephen)/u.exec(text())?.[0] ?? "",
});

describe("playing an interview's recording", () => {
  afterEach(forget);

  it("reads one clip at a time, at most one ahead, and lets each go once past it", async () => {
    browser();
    const lab = research();
    const root = await show(interview(), lab.ask);
    expect(
      [
        "0:36 (4 clips)",
        "Stereo (participant left, Stephen right)",
        "Audio training for StephenNot allowed",
        "Optional opt-in (staff quality review)",
      ].filter((words) => !text().includes(words))
    ).toStrictEqual([]);
    const steps = [look(lab)];
    await press("Play recording");
    steps.push(look(lab));
    await lab.answer();
    steps.push(look(lab));
    await lab.answer();
    steps.push(look(lab));
    await clipEnds();
    steps.push(look(lab));
    await lab.answer();
    steps.push(look(lab));
    const audio = media.at(-1);
    await act(async () => {
      if (audio !== undefined) {
        audio.currentTime = 4;
        audio.dispatchEvent(new Event("timeupdate"));
      }
      await Promise.resolve();
    });
    steps.push(look(lab));
    expect(steps).toStrictEqual([
      // Nothing is read before staff press play.
      {
        asked: [],
        held: 0,
        let: 0,
        control: "Play recording",
        time: "0:00 / 0:36",
        heard: "",
        says: "",
      },
      {
        asked: [0],
        held: 0,
        let: 0,
        control: "Loading recording",
        time: "0:00 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
      },
      // The next clip is read only once the first is in, one at a time.
      {
        asked: [0, 1],
        held: 1,
        let: 0,
        control: "Pause recording",
        time: "0:00 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
      },
      {
        asked: [0, 1],
        held: 2,
        let: 0,
        control: "Pause recording",
        time: "0:00 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
      },
      // The first clip is let go once the second plays.
      {
        asked: [0, 1, 2],
        held: 1,
        let: 1,
        control: "Pause recording",
        time: "0:10 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
      },
      {
        asked: [0, 1, 2],
        held: 2,
        let: 1,
        control: "Pause recording",
        time: "0:10 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
      },
      {
        asked: [0, 1, 2],
        held: 2,
        let: 1,
        control: "Pause recording",
        time: "0:14 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
      },
    ]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(held()).toStrictEqual([]);
  });

  it("plays from a transcript line, reading only the clip there and the next, and marks the line heard", async () => {
    browser();
    const lab = research();
    const root = await show(interview(), lab.ask);
    const slider = document.querySelector<HTMLInputElement>('[role="slider"]');
    const label = slider?.getAttribute("aria-labelledby");
    expect(document.querySelector(`[id="${label}"]`)?.textContent).toBe(
      "Playback position"
    );
    expect(text()).toContain("Play from a line’s time");
    // Line 2 was saved 33 s in: it plays from 23 s, 3 s into the third clip.
    await press("Play from 0:23 for line 2");
    await lab.answer();
    await lab.answer();
    const steps = [{ ...look(lab), at: media.at(-1)?.currentTime }];
    await press("Pause recording");
    await press("Play from 0:00 for line 1");
    await lab.answer();
    await lab.answer();
    steps.push({ ...look(lab), at: media.at(-1)?.currentTime });
    expect(steps).toStrictEqual([
      // The line heard is marked in the transcript and named in the player.
      {
        asked: [2, 3],
        held: 2,
        let: 0,
        control: "Pause recording",
        time: "0:23 / 0:36",
        heard: "line-1",
        says: "Line 2 · Participant",
        at: 3,
      },
      // Clips 2 and 3 are let go: only the one playing and the next are held.
      {
        asked: [2, 3, 0, 1],
        held: 2,
        let: 2,
        control: "Pause recording",
        time: "0:00 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
        at: 0,
      },
    ]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(held()).toStrictEqual([]);
  });

  it("plays a line from past the hour, its number and time kept together", async () => {
    browser();
    const lab = research();
    // One clip of an hour and a minute: line 2 was saved 1:00:33 in.
    const root = await show(
      interview({
        lineTimes: [start + 4000, start + 3_633_000],
        recording: {
          consentedAt: start - 30_000,
          clips: [clip(0, { durationMs: 3_660_000 })],
        },
      }),
      lab.ask
    );
    // Each line's own words for its number and time, and where it plays
    // from: each in one element, never broken into pieces.
    const heads = [...document.querySelectorAll('[id^="line-"] span')]
      .filter((element) => element.children.length === 0)
      .map((element) => element.textContent)
      .filter((words) => /^(?:Line \d|\d+:\d\d)/u.test(words));
    await press("Play from 1:00:23 for line 2");
    await lab.answer();
    expect({
      heads,
      ...look(lab),
      at: media.at(-1)?.currentTime,
    }).toStrictEqual({
      heads: [
        "Line 1 · 10:00:04 UTC",
        "0:00",
        "Line 2 · 11:00:33 UTC",
        "1:00:23",
      ],
      asked: [0],
      held: 1,
      let: 0,
      control: "Pause recording",
      time: "1:00:23 / 1:01:00",
      heard: "line-1",
      says: "Line 2 · Participant",
      at: 3623,
    });
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("reads a clip ahead that failed once it plays, and ahead again after a seek back", async () => {
    browser();
    const lab = research([clipId(1)], { once: true });
    const root = await show(interview(), lab.ask);
    await press("Play recording");
    await lab.answer();
    // The clip ahead fails: it isn't read again while it is only ahead.
    await lab.answer();
    const steps = [look(lab)];
    await clipEnds();
    await lab.answer();
    await lab.answer();
    steps.push(look(lab));
    // Clip 1 is let go on the way to line 2, then read ahead again from 0.
    await press("Play from 0:23 for line 2");
    await lab.answer();
    await press("Play from 0:00 for line 1");
    await lab.answer();
    await lab.answer();
    steps.push(look(lab));
    expect(steps).toStrictEqual([
      {
        asked: [0, 1],
        held: 1,
        let: 0,
        control: "Pause recording",
        time: "0:00 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
      },
      {
        asked: [0, 1, 1, 2],
        held: 2,
        let: 1,
        control: "Pause recording",
        time: "0:10 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
      },
      {
        asked: [0, 1, 1, 2, 3, 0, 1],
        held: 2,
        let: 4,
        control: "Pause recording",
        time: "0:00 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
      },
    ]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(held()).toStrictEqual([]);
  });

  it("says when a clip can't be read, and reads it again on play", async () => {
    browser();
    const lab = research([clipId(0)]);
    const root = await show(interview(), lab.ask);
    await press("Play recording");
    await lab.answer();
    expect(text()).toContain("This interview isn’t available.");
    expect(button("Play recording")).toBeDefined();
    expect(held()).toStrictEqual([]);

    await press("Play recording");
    expect(text()).not.toContain("This interview isn’t available.");
    expect(lab.asked).toStrictEqual([clipId(0), clipId(0)]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("says whether recording was required or opted in to, and never that the audio holds the whole interview", async () => {
    const base = interview();
    const lines = [
      ...(base.progress?.lines ?? []),
      { from: "stephen" as const, text: "Anything else?" },
    ];
    const cases = [
      [
        interview({
          recordingRequired: true,
          configuration: { ...configuration(true), trainingAllowed: true },
          status: "started",
          completedAt: null,
          progress: base.progress && { ...base.progress, lines },
          lineTimes: [start + 4000, start + 33_000, start + 120_000],
        }),
        [
          "Required to take part",
          "Audio training for StephenAllowed",
          "Agreed",
          "0:36 (4 clips)",
          "10:00",
          "Transcript lines near audio2 of 3",
          "Interview in progress.",
          "check the transcript for missing moments",
        ],
      ],
      [
        interview({}),
        [
          "Optional (earlier notice opt-in)",
          "Opted in",
          "Optional opt-in (staff quality review)",
        ],
      ],
      [
        interview({ recordingRequired: true, recording: undefined }),
        [
          "Removed by participant (interview ended)",
          "Audio training for StephenNot allowed",
          "the transcript stays until deletion or expiry.",
        ],
      ],
      [
        interview({
          recordingRequired: true,
          recording: undefined,
          configuration: configuration(false),
        }),
        [
          "Required — awaiting consent",
          "The participant hasn’t agreed to the current notice yet",
        ],
      ],
    ] as const;
    const missed: string[][] = [];
    for (const [detail, words] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      const root = await show(detail);
      const shown = text();
      missed.push(words.filter((each) => !shown.includes(each)));
      expect(shown).not.toMatch(/complete recording|whole conversation/iu);
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    }
    expect(missed).toStrictEqual([[], [], [], []]);
  });

  it("says plainly when there is no audio to play", async () => {
    const cases = [
      [
        interview({ recording: undefined }),
        "The participant removed the recording.",
      ],
      [
        interview({
          recording: undefined,
          configuration: configuration(false),
        }),
        "The participant declined optional audio recording under an earlier notice.",
      ],
      [
        interview({ recording: { consentedAt: start, clips: [] } }),
        "No audio clips saved yet. Audio captures only live conversation with Stephen",
      ],
      [
        interview({ recording: undefined, configuration: undefined }),
        "Held before audio recording was available.",
      ],
    ] as const;
    const shown: boolean[] = [];
    for (const [detail, words] of cases) {
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      const root = await show(detail);
      shown.push(
        text().includes(words) &&
          text().includes("Add a private staff note to a line.") &&
          document.querySelector('[aria-label="Play recording"]') === null
      );
      // oxlint-disable-next-line no-await-in-loop -- one page at a time
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    }
    expect(shown).toStrictEqual([true, true, true, true]);
  });
});

describe("an interview's timeline", () => {
  afterEach(forget);

  it("marks as current only the stage that waits now, and says what each still waits for", async () => {
    const base = interview();
    const cases = [
      interview({
        status: "invited",
        consentAt: null,
        completedAt: null,
        awaitingChoice: true,
      }),
      interview({
        status: "opened",
        consentAt: null,
        completedAt: null,
        awaitingChoice: true,
      }),
      interview({ status: "opened", consentAt: null, completedAt: null }),
      interview({ status: "started", completedAt: null }),
      base,
      interview({ status: "revoked", consentAt: null, completedAt: null }),
      interview({ status: "revoked", completedAt: null }),
    ];
    const seen: string[][] = [];
    for (const detail of cases) {
      const container = document.createElement("div");
      document.body.replaceChildren(container);
      const root = createRoot(container);
      // oxlint-disable-next-line no-await-in-loop -- one timeline at a time
      await act(async () => {
        root.render(<Timeline interview={detail} />);
        await Promise.resolve();
      });
      seen.push(
        [...document.querySelectorAll("li")].map(
          (step) =>
            `${step.getAttribute("aria-current") === "step" ? "> " : ""}${step.textContent}`
        )
      );
      // oxlint-disable-next-line no-await-in-loop -- one timeline at a time
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    }
    expect(seen).toStrictEqual([
      // Not opened: the invitation waits; consent is never shown as reached.
      [
        "> Invitation, current step12 Dec 2026, 09:59 UTC · Link not opened yet",
        "Consent, not startedNot agreed yet",
        "Interview, not startedNot started yet",
      ],
      [
        "Invitation, done12 Dec 2026, 09:59 UTC",
        "> Consent, current stepLink opened. Hasn’t chosen their language and role yet.",
        "Interview, not startedNot started yet",
      ],
      [
        "Invitation, done12 Dec 2026, 09:59 UTC",
        "> Consent, current stepLink opened. Hasn’t agreed yet.",
        "Interview, not startedNot started yet",
      ],
      [
        "Invitation, done12 Dec 2026, 09:59 UTC",
        "Consent, done12 Dec 2026, 09:59 UTC",
        "> Interview, current stepIn progress",
      ],
      [
        "Invitation, done12 Dec 2026, 09:59 UTC",
        "Consent, done12 Dec 2026, 09:59 UTC",
        "Interview, doneCompleted 12 Dec 2026, 10:01 UTC",
      ],
      // Revoked: it stops at the first stage it never reached.
      [
        "Invitation, done12 Dec 2026, 09:59 UTC",
        "Consent, failedLink revoked",
        "Interview, not startedNot reached",
      ],
      [
        "Invitation, done12 Dec 2026, 09:59 UTC",
        "Consent, done12 Dec 2026, 09:59 UTC",
        "Interview, failedLink revoked",
      ],
    ]);
  });
});
