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
type Sound = [channel: "person" | "stephen", startMs: number, endMs: number];
const wavBase64 = (channels = 2, sounds: Sound[] = []) => {
  const data = sounds.length === 0 ? 64 : 16_000 * 10 * channels * 2;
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
  for (const [channel, begin, end] of sounds) {
    for (let frame = begin * 16; frame < end * 16; frame += 1) {
      view.setInt16(
        44 + frame * channels * 2 + (channel === "person" ? 0 : 2),
        5000 * Math.sin(frame / 10),
        true
      );
    }
  }
  const bytes = new Uint8Array(view.buffer);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCodePoint(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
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
        [
          { from: "stephen" },
          { from: "person", removed: true },
          { from: "stephen" },
          { from: "person" },
          { from: "stephen" },
        ]
      ).map(({ line, at }) => ({ line, at }))
    ).toStrictEqual([
      { line: 0, at: 8000 },
      // Saved 2 s into the clip after the gap. The estimated start stays inside it.
      { line: 3, at: 21_000 },
    ]);
  });

  it("plays only clips recorded as WAV", () => {
    expect(wavOf(wavBase64(), 0)?.wav.type).toBe("audio/wav");
    expect(wavOf(wavBase64(1), 0)?.wav.type).toBe("audio/wav");
    expect(wavOf(btoa("<html>not a clip</html>".repeat(4)), 0)).toBeNull();
    expect(wavOf("not base64!", 0)).toBeNull();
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
const research = (
  failing: string[] = [],
  { once = false, clips = [] }: { once?: boolean; clips?: string[] } = {}
) => {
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
      : {
          type: "audio",
          base64: clips[Number(command.clip.slice(-12))] ?? wavBase64(),
        };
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
        heard: "",
        says: "",
      },
      // The next clip is read only once the first is in, one at a time.
      {
        asked: [0, 1],
        held: 1,
        let: 0,
        control: "Pause recording",
        time: "0:00 / 0:36",
        heard: "",
        says: "",
      },
      {
        asked: [0, 1],
        held: 2,
        let: 0,
        control: "Pause recording",
        time: "0:00 / 0:36",
        heard: "",
        says: "",
      },
      // The first clip is let go once the second plays.
      {
        asked: [0, 1, 2],
        held: 1,
        let: 1,
        control: "Pause recording",
        time: "0:10 / 0:36",
        heard: "",
        says: "",
      },
      {
        asked: [0, 1, 2],
        held: 2,
        let: 1,
        control: "Pause recording",
        time: "0:10 / 0:36",
        heard: "",
        says: "",
      },
      {
        asked: [0, 1, 2],
        held: 2,
        let: 1,
        control: "Pause recording",
        time: "0:14 / 0:36",
        heard: "",
        says: "",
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
    const lab = research([], {
      clips: [
        wavBase64(2, [["stephen", 4000, 6200]]),
        wavBase64(),
        wavBase64(),
        wavBase64(2, [["person", 2200, 2900]]),
      ],
    });
    const root = await show(interview(), lab.ask);
    const slider = document.querySelector<HTMLInputElement>('[role="slider"]');
    const label = slider?.getAttribute("aria-labelledby");
    expect(document.querySelector(`[id="${label}"]`)?.textContent).toBe(
      "Playback position"
    );
    expect(text()).toContain("Play from a line’s estimated start");
    // Before either clip has loaded, the initial estimate uses the length of the answer.
    await press("Play from 0:31 for line 2");
    await lab.answer();
    await lab.answer();
    const steps = [{ ...look(lab), at: media.at(-1)?.currentTime }];
    await press("Pause recording");
    await press("Play from 0:04 for line 1");
    await lab.answer();
    await lab.answer();
    steps.push({ ...look(lab), at: media.at(-1)?.currentTime });
    expect(steps).toStrictEqual([
      // The line heard is marked in the transcript and named in the player.
      {
        asked: [3],
        held: 1,
        let: 0,
        control: "Pause recording",
        time: "0:32 / 0:36",
        heard: "line-1",
        says: "Line 2 · Participant",
        at: 2.2,
      },
      // Clip 3 is let go: only the one playing and the next are held.
      {
        asked: [3, 0, 1],
        held: 2,
        let: 1,
        control: "Pause recording",
        time: "0:04 / 0:36",
        heard: "line-0",
        says: "Line 1 · Stephen",
        at: 4,
      },
    ]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(held()).toStrictEqual([]);
  });

  it("uses channel starts for existing clips, even when two lines were saved together", async () => {
    browser();
    const lab = research([], {
      clips: [
        wavBase64(2, [
          // A click before Stephen speaks.
          ["person", 100, 120],
          ["stephen", 1000, 2900],
          ["person", 3600, 7400],
          ["stephen", 8200, 9800],
        ]),
      ],
    });
    const base = interview();
    const root = await show(
      interview({
        progress: base.progress && {
          ...base.progress,
          lines: [
            ...base.progress.lines,
            { from: "stephen", text: "And then?" },
          ],
        },
        lineTimes: [start + 3000, start + 8000, start + 8000],
      }),
      lab.ask
    );
    expect(button("Play from 0:03 for line 1")).toBeDefined();
    await press("Play recording");
    await lab.answer();
    const initial = look(lab).heard;
    const audio = media.at(-1);
    if (!audio) {
      throw new Error("Missing audio");
    }
    const at = async (seconds: number) => {
      await act(async () => {
        audio.currentTime = seconds;
        audio.dispatchEvent(new Event("timeupdate"));
        await Promise.resolve();
      });
      return look(lab).heard;
    };
    expect([
      initial,
      await at(1),
      await at(3.3),
      await at(4),
      await at(8),
      await at(8.5),
    ]).toStrictEqual(["", "line-0", "", "line-1", "", "line-2"]);
    await press("Play from 0:03 for line 2");
    expect([audio.currentTime, look(lab).heard]).toStrictEqual([3.6, "line-1"]);
    await press("Play from 0:08 for line 3");
    expect([audio.currentTime, look(lab).heard]).toStrictEqual([8.2, "line-2"]);
    await lab.answer();
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(held()).toStrictEqual([]);
  });

  it("jumps back across a clip boundary to the start of an answer before playing", async () => {
    browser();
    const lab = research([], {
      clips: [
        wavBase64(2, [
          ["stephen", 2000, 5300],
          ["person", 7800, 10_000],
        ]),
        wavBase64(2, [["person", 0, 1600]]),
      ],
    });
    const root = await show(
      interview({ lineTimes: [start + 3000, start + 12_000] }),
      lab.ask
    );
    await press("Play from 0:10 for line 2");
    await lab.answer();
    expect(media).toHaveLength(0);
    await lab.answer();
    expect(look(lab)).toMatchObject({
      asked: [1, 0],
      held: 2,
      time: "0:07 / 0:36",
      heard: "line-1",
    });
    expect(media.at(-1)?.currentTime).toBe(7.8);
    await clipEnds();
    expect(look(lab).heard).toBe("line-1");
    await lab.answer();
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("traces a continuous answer through multiple clips without reading the whole recording", async () => {
    browser();
    const lab = research([], {
      clips: [
        wavBase64(2, [
          ["stephen", 2000, 5300],
          ["person", 7800, 10_000],
        ]),
        wavBase64(2, [["person", 0, 10_000]]),
        wavBase64(2, [["person", 0, 1600]]),
      ],
    });
    const root = await show(
      interview({ lineTimes: [start + 3000, start + 22_000] }),
      lab.ask
    );
    await press("Play from 0:20 for line 2");
    await lab.answer();
    await lab.answer();
    expect(media).toHaveLength(0);
    await lab.answer();
    expect(look(lab)).toMatchObject({
      asked: [2, 1, 0],
      held: 2,
      time: "0:07 / 0:36",
      heard: "line-1",
    });
    expect(media.at(-1)?.currentTime).toBe(7.8);
    await press("Play from 0:07 for line 2");
    expect([lab.asked.length, media.at(-1)?.currentTime]).toStrictEqual([
      3, 7.8,
    ]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("keeps an opening question and answer saved in the same batch separate from the next question", async () => {
    browser();
    const lab = research([], {
      clips: [
        wavBase64(2, [
          ["stephen", 1000, 3000],
          ["person", 3500, 5000],
          ["stephen", 6000, 9800],
        ]),
      ],
    });
    const base = interview();
    const root = await show(
      interview({
        progress: base.progress && {
          ...base.progress,
          lines: [
            ...base.progress.lines,
            { from: "stephen", text: "And then?" },
          ],
        },
        lineTimes: [start + 5200, start + 5200, start + 6100],
      }),
      lab.ask
    );
    await press("Play recording");
    await lab.answer();
    await lab.answer();
    await press("Play from 0:01 for line 1");
    const first = media.at(-1)?.currentTime;
    await press("Play from 0:03 for line 2");
    const second = media.at(-1)?.currentTime;
    await press("Play from 0:06 for line 3");
    expect([first, second, media.at(-1)?.currentTime]).toStrictEqual([
      1, 3.5, 6,
    ]);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("leaves a gap between recordings out of an answer and does not jump into a previous conversation", async () => {
    browser();
    const lab = research([], {
      clips: [
        wavBase64(2, [["person", 7000, 10_000]]),
        wavBase64(2, [["person", 0, 3000]]),
      ],
    });
    const root = await show(
      interview({
        recording: {
          consentedAt: start - 30_000,
          clips: [clip(0), clip(1, { at: start + 70_000 })],
        },
        lineTimes: [start + 3000, start + 73_000],
      }),
      lab.ask
    );
    await press("Play from 0:11 for line 2");
    await lab.answer();
    expect(look(lab)).toMatchObject({
      asked: [1],
      time: "0:10 / 0:20",
      heard: "line-1",
    });
    expect(media.at(-1)?.currentTime).toBe(0);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("ignores an earlier burst when jumping to a later answer after listening to the opening", async () => {
    browser();
    const lab = research([], {
      clips: [
        wavBase64(2, [
          ["stephen", 2000, 5300],
          ["person", 7000, 8000],
        ]),
        wavBase64(),
        wavBase64(),
        wavBase64(2, [["person", 0, 2000]]),
      ],
    });
    const root = await show(interview(), lab.ask);
    await press("Play recording");
    await lab.answer();
    await lab.answer();
    await press("Play from 0:31 for line 2");
    await lab.answer();
    await lab.answer();
    expect(look(lab)).toMatchObject({
      asked: [0, 1, 3, 2],
      time: "0:30 / 0:36",
      heard: "line-1",
    });
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it.each([0, 2000])(
    "finds the question before a long reply starting %i ms into the next clip in the same batch",
    async (onset) => {
      browser();
      const lab = research([], {
        clips: [
          wavBase64(2, [["stephen", 7800, 9000]]),
          wavBase64(2, [["person", onset, 10_000]]),
          wavBase64(2, [["person", 0, 10_000]]),
          wavBase64(2, [["person", 0, 1600]]),
        ],
      });
      const root = await show(
        interview({ lineTimes: [start + 32_000, start + 32_000] }),
        lab.ask
      );
      await press("Play from 0:27 for line 1");
      await lab.answer();
      await lab.answer();
      await lab.answer();
      await lab.answer();
      expect(look(lab)).toMatchObject({
        asked: [3, 2, 1, 0],
        time: "0:07 / 0:36",
        heard: "line-0",
      });
      await press(
        onset === 0 ? "Play from 0:10 for line 2" : "Play from 0:12 for line 2"
      );
      await lab.answer();
      expect(look(lab).heard).toBe("line-1");
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
    }
  );

  it("waits for the next clip when a third line saved in the same batch follows the answer", async () => {
    browser();
    const base = interview();
    const lab = research([], {
      clips: [
        wavBase64(2, [
          ["stephen", 1000, 3000],
          ["person", 3500, 9000],
        ]),
        wavBase64(2, [["stephen", 100, 1700]]),
      ],
    });
    const root = await show(
      interview({
        progress: base.progress && {
          ...base.progress,
          lines: [
            ...base.progress.lines,
            { from: "stephen", text: "And then?" },
          ],
        },
        lineTimes: [start + 9800, start + 9800, start + 9800],
      }),
      lab.ask
    );
    await press("Play from 0:08 for line 3");
    await lab.answer();
    expect(media).toHaveLength(0);
    await lab.answer();
    expect(look(lab)).toMatchObject({ time: "0:10 / 0:36", heard: "line-2" });
    expect(media.at(-1)?.currentTime).toBe(0.1);
    await lab.answer();
    await press("Play from 0:01 for line 1");
    await lab.answer();
    expect(look(lab).heard).toBe("line-0");
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  it("keeps mono save points distinct, skips typed lines and leaves ties unhighlighted", async () => {
    browser();
    const lab = research([], { clips: [wavBase64(1)] });
    const base = interview();
    const root = await show(
      interview({
        recording: {
          consentedAt: start - 30_000,
          clips: [clip(0, { channels: 1 })],
        },
        progress: base.progress && {
          ...base.progress,
          lines: [
            ...base.progress.lines,
            { from: "stephen", text: "And then?" },
            { from: "person", text: "OK", typed: true },
          ],
        },
        lineTimes: [start + 3000, start + 8000, start + 8000, start + 9000],
      }),
      lab.ask
    );
    await press("Play from 0:00 for line 1");
    await lab.answer();
    expect([media.at(-1)?.currentTime, look(lab).heard]).toStrictEqual([
      0.2,
      "",
    ]);
    await press("Play from 0:04 for line 2");
    expect([media.at(-1)?.currentTime, look(lab).heard]).toStrictEqual([
      4.8,
      "",
    ]);
    expect(
      document.querySelectorAll('button[aria-label^="Play from"]')
    ).toHaveLength(3);
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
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
    await press("Play from 1:00:31 for line 2");
    await lab.answer();
    expect({
      heads,
      ...look(lab),
      at: media.at(-1)?.currentTime,
    }).toStrictEqual({
      heads: [
        "Line 1 · Saved 10:00:04 UTC",
        "0:04",
        "Line 2 · Saved 11:00:33 UTC",
        "1:00:31",
      ],
      asked: [0],
      held: 1,
      let: 0,
      control: "Pause recording",
      time: "1:00:31 / 1:01:00",
      heard: "",
      says: "",
      at: 3631,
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
    await press("Play from 0:31 for line 2");
    await lab.answer();
    await press("Play from 0:04 for line 1");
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
        heard: "",
        says: "",
      },
      {
        asked: [0, 1, 1, 2],
        held: 2,
        let: 1,
        control: "Pause recording",
        time: "0:10 / 0:36",
        heard: "",
        says: "",
      },
      {
        asked: [0, 1, 1, 2, 3, 0, 1],
        held: 2,
        let: 4,
        control: "Pause recording",
        time: "0:04 / 0:36",
        heard: "",
        says: "",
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
          "Check the transcript for gaps",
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
        "No audio clips saved yet. Up to 1 hour of live audio with Stephen",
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
