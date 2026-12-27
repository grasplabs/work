import { labNoticeFor } from "@grasp-os/shared/interview-lab";
import type { PersonaBrief } from "@grasp-os/shared/interview-lab";
import type {
  InterviewApi,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
import { formatDate } from "@grasp-os/web/format";
import { UiWords } from "@grasp-os/web/frame/ui-words";
import { progressNow, update } from "@grasp-os/web/interview/kept";
import { doneNow } from "@grasp-os/web/interview/loop";
import { freshProgress } from "@grasp-os/web/interview/progress";
import {
  fakeInterview,
  refusedWith,
} from "@grasp-os/web/interview/test-interview";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  LabInterview,
  LabRevoked,
  LabVoiceConsent,
  LabWelcome,
} from "./lab.tsx";
import type { LabRecordingHost } from "./lab.tsx";
import { readResearchMetrics } from "./metrics.ts";
import { recorder, recordVoice } from "./recorder.ts";

// The English catalog, which the page loads as they pick English (i18n.ts
// `chooseLocale`): fetched while this file loads, so none of the time a test
// gives the page goes to it.
await import("@grasp-os/web/locales/en/messages.po");
const labNotice = labNoticeFor(undefined, "optional");
const expiresAt = Date.parse("2030-10-12T10:15:00Z");
const session: InterviewSession = {
  state: "open",
  name: "Oli",
  team: "Ops",
  lead: null,
  kind: "own",
  closes: "2030-10-12",
  closed: false,
  reminds: false,
  readOnly: false,
  progress: null,
  feedback: null,
  version: 1,
  withdrawn: false,
  removing: false,
};
const persona: PersonaBrief = {
  id: "0d2b8d7e-7f4f-4f43-9f43-5b8f5a7e2c11",
  version: 2,
  createdAt: 0,
  archived: false,
  name: "Mara Visser",
  title: "Planner",
  company: "Northwind",
  team: "Logistics",
  kind: "own",
  background: "Plans the weekly routes for twelve drivers.",
  facts: ["Routes are rebuilt every Monday in a spreadsheet."],
  variant: "reserved",
};
let root: Root | undefined;

/** What the recorder holds: off, or ready for clips once they said yes. */
const RecorderProbe = () => (
  <output>{`recorder:${useSyncExternalStore(recorder.subscribe, recorder.status)}`}</output>
);

/** The lab's recording calls, as the research site makes them. */
const recordingHost = () => ({
  participate: vi.fn<LabRecordingHost["participate"]>(
    async (notice) =>
      await Promise.resolve({ notice, at: "2026-12-13T10:00:00Z" })
  ),
  removeLegacyAudio: vi.fn<LabRecordingHost["removeLegacyAudio"]>(
    async () => await Promise.resolve({ removed: true })
  ),
  withdrawTraining: vi.fn<LabRecordingHost["withdrawTraining"]>(
    async () => await Promise.resolve(null)
  ),
  upload: vi.fn<LabRecordingHost["upload"]>(async () => {
    await Promise.resolve();
  }),
  discardVoice: vi.fn<LabRecordingHost["discardVoice"]>(
    async () => await Promise.resolve(null)
  ),
});

const inviteId = "92bd154f-635d-49b0-845f-9543f09d3496";

const render = async (
  api: InterviewApi,
  extra: {
    persona?: PersonaBrief;
    results?: string;
    agree?: () => Promise<null>;
    agreeToAdd?: () => Promise<null>;
    canResume?: () => Promise<boolean>;
    languageChosen?: boolean;
    participating?: boolean;
    trainingAllowed?: boolean;
    voiceLimitReached?: boolean;
    recording?: {
      host: LabRecordingHost;
      consent: boolean;
      /** Being recorded is a condition of taking part. */
      required?: boolean;
      full?: boolean;
      recorded?: boolean;
      legacy?: boolean;
      /** The stage keeps recordings; true unless said. */
      available?: boolean;
    };
  } = {}
): Promise<void> => {
  const host = document.createElement("div");
  document.body.append(host);
  const { results, recording } = extra;
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <UiWords>
          <LabVoiceConsent
            api={api}
            agree={extra.agree}
            removeLegacyAudio={
              recording?.legacy === true
                ? recording.host.removeLegacyAudio
                : undefined
            }
          >
            <LabInterview
              inviteId={inviteId}
              api={api}
              agreeToAdd={extra.agreeToAdd}
              canResume={extra.canResume}
              languageChosen={extra.languageChosen === true}
              locale="en"
              expiresAt={expiresAt}
              persona={extra.persona}
              renderResults={
                results === undefined ? undefined : () => <p>{results}</p>
              }
              participating={extra.participating}
              trainingAllowed={extra.trainingAllowed}
              voiceLimitReached={extra.voiceLimitReached}
              recordingHost={recording?.host}
              recordingAvailable={
                recording !== undefined && recording.available !== false
              }
              recordingRequired={recording?.required}
              recordingConsent={recording?.consent}
              recordingFull={recording?.full}
              recorded={recording?.recorded}
              separateAudioDeletion={recording?.legacy}
            />
          </LabVoiceConsent>
          <RecorderProbe />
        </UiWords>
      </I18nProvider>
    );
    await Promise.resolve();
  });
};

/** The browser's audio: microphones it gives, the notes it plays and the audio it closes, counted. */
const audio = { notes: 0, closed: 0 };
const FakeAudioContext = function FakeAudioContext() {
  const ramp = vi.fn<() => void>();
  return {
    state: "running",
    currentTime: 0,
    destination: {},
    createAnalyser: () => ({
      fftSize: 1024,
      connect: vi.fn<() => void>(),
      getByteTimeDomainData: (data: Uint8Array) => data.fill(128),
    }),
    createMediaStreamSource: () => ({ connect: vi.fn<() => void>() }),
    createGain: () => ({
      gain: { setValueAtTime: ramp, exponentialRampToValueAtTime: ramp },
      connect: (to: unknown) => to,
    }),
    createOscillator() {
      audio.notes += 1;
      return {
        frequency: { value: 0 },
        connect: (to: unknown) => to,
        start: vi.fn<() => void>(),
        stop: vi.fn<() => void>(),
      };
    },
    resume: async () => {
      await Promise.resolve();
    },
    close: async () => {
      audio.closed += 1;
      await Promise.resolve();
    },
  };
};

/** The browser's microphone: given, or refused, as the test sets it as it goes. */
const browserMic = (answer: { given: boolean; stopped?: number }) => {
  const asked = vi.fn<() => Promise<unknown>>(async () => {
    if (!answer.given) {
      throw new DOMException("No", "NotAllowedError");
    }
    const tracks = [
      {
        enabled: true,
        stop: () => {
          answer.stopped = (answer.stopped ?? 0) + 1;
        },
      },
    ];
    return await Promise.resolve({
      getTracks: () => tracks,
      getAudioTracks: () => tracks,
    });
  });
  vi.stubGlobal("AudioContext", FakeAudioContext);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: asked },
  });
  return asked;
};
/** What the buttons on the page say. */
const buttons = (): string[] =>
  [...document.querySelectorAll("button")].map((item) => item.textContent);

const press = async (label: string): Promise<void> => {
  const button = [...document.querySelectorAll("button")].find(
    (item) =>
      item.textContent.includes(label) ||
      item
        .getAttribute("aria-label")
        ?.toLowerCase()
        .endsWith(label.toLowerCase()) === true
  );
  if (!button) {
    throw new Error(`Missing button ${label} on ${document.body.textContent}`);
  }
  await act(async () => {
    button.click();
    await Promise.resolve();
  });
  if (label === "English") {
    await vi.waitFor(() => {
      expect(document.body.textContent).not.toContain("Pick your language");
    });
  }
};
const openRole = async (role = persona) => {
  const fetchRequest = vi.fn<typeof fetch>(
    async () => await Promise.resolve(new Response(null, { status: 503 }))
  );
  vi.stubGlobal("fetch", fetchRequest);
  const mic = browserMic({ given: true });
  const { api, asked } = fakeInterview({
    open: async () => await Promise.resolve(session),
    participate: async (notice) =>
      await Promise.resolve({ notice, at: "2026-12-10T10:00:00Z" }),
    save: async () => await Promise.resolve({ saved: true, version: 2 }),
  });
  await render(api, { persona: role });
  await press("English");
  return { asked, mic, fetchRequest };
};

const openDelete = async () => {
  await press("Delete my interview");
};
const offersDelete = (): boolean =>
  document.querySelector('[aria-label="Delete my interview"]') !== null;

/** Nothing answers what the page fetches (the voice's own sentences). */
const noNetwork = () => {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(
      async () => await Promise.resolve(new Response(null, { status: 503 }))
    )
  );
};

const showRole = async () => {
  const visit = await openRole();
  expect(visit.fetchRequest).not.toHaveBeenCalled();
  await press("I’m 18 or older and agree to take part");
  return visit;
};

describe("lab participation", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    Reflect.deleteProperty(navigator, "userActivation");
    vi.unstubAllGlobals();
    localStorage.removeItem("grasp.interview.guided");
    history.replaceState(null, "", "/");
  });

  it("goes straight from choosing a language and role to the agreement", async () => {
    const { api, asked } = fakeInterview({
      open: async () => await Promise.resolve(session),
    });
    const mic = browserMic({ given: true });
    await render(api, { persona, languageChosen: true });
    expect(document.body.textContent).toContain(
      "I’m 18 or older and agree to take part"
    );
    expect(asked.map(({ method }) => method)).toStrictEqual(["open"]);
    expect(mic).not.toHaveBeenCalled();
  });

  it("links to the full privacy notice without sharing the interview address", async () => {
    await openRole();
    const privacy = document.querySelector('a[href="/privacy"]');
    expect(privacy?.getAttribute("target")).toBe("_blank");
    expect(privacy?.getAttribute("rel")).toContain("noreferrer");
  });

  it("discloses staff estimates and records the guided role notice only for guided roles", async () => {
    const { asked } = await openRole({
      ...persona,
      factGuides: [{ topic: "workflow" }],
    });
    expect(document.body.textContent).toContain(
      "only Grasp staff see AI estimates of how you played it"
    );
    await press("I’m 18 or older and agree to take part");
    expect(asked[1]).toStrictEqual({
      method: "participate",
      args: [labNotice + 1],
    });
  });

  it("explains participation and waits for consent before showing a role", async () => {
    const { asked } = await openRole();
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(formatDate(expiresAt));
    });
    // Adults only, by their own statement: the agreement says so and no birth date is asked.
    expect(document.body.textContent).toMatch(
      /voluntary .*18\+.*employer.*ElevenLabs.*US.*Mistral.*EU.*30 days.*keeps no audio.*never trains AI.*up to 5 years.*anonymous statistics.*private link.*delete your interview.*no statistics/su
    );
    expect(document.body.textContent).not.toContain(
      "only Grasp staff see AI estimates of how you played it"
    );
    expect(document.querySelector("input")).toBeNull();
    expect(asked).toStrictEqual([{ method: "open", args: [] }]);
    await press("I’m 18 or older and agree to take part");
    expect(asked[1]).toStrictEqual({
      method: "participate",
      args: [labNotice],
    });
  });

  it("shows the role and asks before accessing the microphone or voice service", async () => {
    const { mic, fetchRequest } = await showRole();
    expect(document.body.textContent).toContain("Answer as Mara Visser would");
    expect(document.body.textContent).toContain(
      "Routes are rebuilt every Monday in a spreadsheet."
    );
    await press("Continue");
    expect(document.body.textContent).toContain("Check your sound");
    // Neither the microphone nor anything spoken until they ask for it here.
    expect(mic).not.toHaveBeenCalled();
    expect(fetchRequest).not.toHaveBeenCalled();
  });

  it.each([
    `/interviews/${inviteId}`,
    `/?i=${inviteId}`,
    `/interviews/${inviteId}?i=${"a".repeat(43)}`,
  ])("tests sound locally before requesting the guide for %s", async (path) => {
    history.replaceState(null, "", path);
    audio.notes = 0;
    const { mic, fetchRequest } = await showRole();
    await press("Continue");
    await press("Test microphone");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Say something.");
    });
    expect(document.querySelector('[role="meter"]')).not.toBeNull();
    await press("Play test sound");
    expect(audio.notes).toBe(2);
    expect(fetchRequest).not.toHaveBeenCalled();
    await press("Start interview");
    await vi.waitFor(() => {
      const speech = fetchRequest.mock.calls.find(
        ([url]) => url === "/api/speech"
      );
      expect(new Headers(speech?.[1]?.headers).get("x-interview-id")).toBe(
        inviteId
      );
    });
    // The microphone the check held is the one the interview uses: asked for once.
    expect(mic).toHaveBeenCalledOnce();
  });

  it("introduces a fresh voice interview even if this browser has already seen a tour", async () => {
    localStorage.setItem("grasp.interview.guided", "1");
    const { asked, fetchRequest } = await showRole();
    await press("Continue");
    await press("Start interview");
    await vi.waitFor(() => {
      const speech = fetchRequest.mock.calls
        .filter(([url]) => url === "/api/speech")
        .map(([, request]) =>
          typeof request?.body === "string" ? request.body : ""
        )
        .join(" ");
      expect(speech).toContain("great to have you here");
      expect(speech).not.toContain("Rather type");
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("let me quickly show you");
    });
    expect(document.body.textContent).toContain("Step 1 of 6");
    expect(asked.some(({ method }) => method === "openVoice")).toBeFalsy();
  });

  it("keeps the role available during a voice-only interview and saves on departure", async () => {
    const { asked } = await showRole();
    await press("Continue");
    await press("Start interview");
    expect(
      document.querySelector('[data-slot="prompt-input-voice-mute"]')
    ).not.toBeNull();
    expect(
      document.querySelector('[data-slot="prompt-input-voice-close"]')
    ).toBeNull();
    expect(
      document.querySelector('[data-slot="prompt-input"] textarea')
    ).toBeNull();
    await press("Your role");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Back to the interview");
    });
    expect(document.body.textContent).toContain(
      "Keep answers short and share details only when asked."
    );
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await Promise.resolve();
    });
    expect(
      asked.find(({ method }) => method === "save")?.args[0]
    ).toMatchObject({ progress: { told: true, mode: "talk" } });
  });

  it("keeps a refused microphone on the sound check with what to do, until it is allowed", async () => {
    const fetchRequest = vi.fn<typeof fetch>(
      async () => await Promise.resolve(new Response(null, { status: 503 }))
    );
    vi.stubGlobal("fetch", fetchRequest);
    const answer = { given: false };
    browserMic(answer);
    const { api } = fakeInterview({
      open: async () => await Promise.resolve(session),
      participate: async (notice) =>
        await Promise.resolve({ notice, at: "2026-12-10T10:00:00Z" }),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
    });
    await render(api);
    await press("English");
    await press("I’m 18 or older and agree to take part");
    await press("Start interview");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Your browser blocked the microphone. Allow it for this site"
      );
    });
    expect(document.body.textContent).toContain("Check your sound");
    expect(fetchRequest).not.toHaveBeenCalled();
    answer.given = true;
    await press("Try again");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Say something.");
    });
    await press("Start interview");
    await vi.waitFor(() => {
      expect(
        fetchRequest.mock.calls.some(([url]) => url === "/api/speech")
      ).toBeTruthy();
    });
  });

  it.each(["talk", "type"] as const)(
    "waits for Continue on a returning %s visit, then handles a blocked microphone without typing",
    async (mode) => {
      // Opening the private link already counted as a press, before the async claim.
      Object.defineProperty(navigator, "userActivation", {
        configurable: true,
        value: { hasBeenActive: true, isActive: false },
      });
      vi.stubGlobal(
        "fetch",
        vi.fn<typeof fetch>(
          async () => await Promise.resolve(new Response(null, { status: 503 }))
        )
      );
      const mic = browserMic({ given: false });
      const { api, asked } = fakeInterview({
        open: async () =>
          await Promise.resolve({
            ...session,
            progress: {
              ...freshProgress,
              person: "progress" as const,
              told: true,
              mode,
              startedAt: 1,
              lines: [
                { from: "stephen" as const, text: "What fills your week?" },
                { from: "person" as const, text: "Mostly route planning." },
              ],
            },
          }),
        save: async () => await Promise.resolve({ saved: true, version: 2 }),
      });
      await render(api, {
        participating: true,
        recording: { host: recordingHost(), consent: true },
      });
      expect(document.body.textContent).toContain("Continue");
      expect({
        microphone: mic.mock.calls.length,
        pause: asked.find(({ method }) => method === "save")?.args[0],
      }).toMatchObject({
        microphone: 0,
        pause: { progress: { mode: "talk" } },
      });
      await press("Continue");
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain(
          "Your browser blocked the microphone. Allow it for this site"
        );
      });
      expect(
        document.querySelector(
          '[data-slot="prompt-input"] textarea, [data-slot="prompt-input-voice-close"]'
        )
      ).toBeNull();
      expect(asked.some(({ method }) => method === "openVoice")).toBeFalsy();
    }
  );

  it("recovers from a refused link and opens a completed lab interview for rating, with its results", async () => {
    const { api, asked } = fakeInterview({
      open: async () => {
        if (asked.length === 1) {
          throw refusedWith("interview.closed");
        }
        return await Promise.resolve({
          ...session,
          progress: {
            ...freshProgress,
            person: "completed" as const,
            told: true,
          },
        });
      },
    });
    await render(api, { results: "You uncovered 3 of 4 facts." });
    expect(document.body.textContent).toContain("original link");
    await press("Try again");
    expect(document.body.textContent).toContain("How was talking to Stephen?");
    expect(document.body.textContent).toContain("You uncovered 3 of 4 facts.");
  });

  it("keeps completed results and deletion available when there is no room to add audio", async () => {
    noNetwork();
    const { api } = fakeInterview({
      open: async () =>
        await Promise.resolve({
          ...session,
          progress: {
            ...freshProgress,
            person: "completed" as const,
            told: true,
          },
        }),
    });
    await render(api, {
      participating: true,
      results: "Completed results",
      recording: {
        host: recordingHost(),
        consent: true,
        required: true,
        full: true,
      },
    });
    expect(document.body.textContent).toContain("Completed results");
    expect(document.body.textContent).toContain("Recording limit reached");
    expect(document.body.textContent).not.toContain("Forgot something? Add it");
    await openDelete();
    expect(document.body.textContent).toContain("Keep my interview");
  });

  it("keeps earlier results readable while agreement to add by voice is outstanding", async () => {
    noNetwork();
    const mic = browserMic({ given: true });
    const { api } = fakeInterview({
      open: async () =>
        await Promise.resolve({
          ...session,
          progress: {
            ...freshProgress,
            person: "completed" as const,
            told: true,
          },
        }),
    });
    const agreeToAdd = vi
      .fn<() => Promise<null>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(null);
    await render(api, {
      participating: true,
      results: "Earlier results",
      agreeToAdd,
    });
    expect(document.body.textContent).toContain("Earlier results");
    await press("I agree and want to continue");
    // An alert, as it comes with its words: a polite region would not be read out.
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "We couldn’t save your agreement"
    );
    expect(document.body.textContent).not.toContain("Forgot something? Add it");
    await press("I agree and want to continue");
    expect(document.body.textContent).toContain("Forgot something? Add it");
    expect(mic).not.toHaveBeenCalled();
  });

  it("asks again for what wasn't agreed to in an earlier interview, offering no call before they agree to add", async () => {
    const { api } = fakeInterview({
      open: async () =>
        await Promise.resolve({
          ...session,
          progress: {
            ...freshProgress,
            person: "completed" as const,
            told: true,
            facts: [
              {
                id: "f1",
                tag: "step" as const,
                text: "You check the ticket.",
                record: "Check the ticket.",
              },
            ],
          },
        }),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
      approve: async () =>
        await Promise.resolve({
          approved: true,
          receipt: "receipt",
          at: "now",
        }),
    });
    await render(api, {
      participating: true,
      agreeToAdd: async () => await Promise.resolve(null),
    });
    const onOpening = buttons();
    await press("I’m done");
    expect({
      goesOn: onOpening.includes("Continue"),
      done: onOpening.includes("I’m done"),
      agreeToAdd: buttons().includes("I agree and want to continue"),
    }).toStrictEqual({
      goesOn: false,
      done: true,
      agreeToAdd: true,
    });
  });

  it("deletes a submitted interview and immediately ends access", async () => {
    const { api, asked } = fakeInterview({
      open: async () =>
        await Promise.resolve({
          ...session,
          progress: {
            ...freshProgress,
            person: "completed" as const,
            told: true,
          },
        }),
      delete: async () => await Promise.resolve({ deleted: true }),
    });
    await render(api);
    await openDelete();
    expect(document.body.textContent).toContain(
      "Backups may keep a copy for up to 30 days"
    );
    expect(document.body.textContent).not.toContain("Withdraw instead");
    await press("Delete it");
    expect(asked.map(({ method }) => method)).toStrictEqual(["open", "delete"]);
    expect(document.body.textContent).toContain(
      "Your interview and any recordings have been deleted."
    );
  });

  it("records only after its own unticked yes, beside taking part", async () => {
    browserMic({ given: true });
    const host = recordingHost();
    const { api, asked } = fakeInterview({
      open: async () => await Promise.resolve(session),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
    });
    await render(api, { recording: { host, consent: false } });
    await press("English");
    expect(document.body.textContent).toContain(
      "ElevenLabs processes your live voice in the US with your first name, role, team and company. Mistral reviews the transcript in the EU, and both may keep transcripts up to 30 days."
    );
    const box = document.querySelector('[role="checkbox"]');
    expect({
      ticked: box?.getAttribute("aria-checked"),
      recorder: document.body.textContent.includes("recorder:off"),
    }).toStrictEqual({ ticked: "false", recorder: true });
    await act(async () => {
      box?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await press("I’m 18 or older and agree to take part");
    expect(host.participate.mock.calls).toStrictEqual([
      [labNotice, true, false],
    ]);
    expect(asked.map(({ method }) => method)).not.toContain("participate");
    expect(document.body.textContent).toContain("recorder:ready");
  });

  it("resumes at the sound check after consenting before the first turn", async () => {
    const host = recordingHost();
    const { api } = fakeInterview({
      open: async () => await Promise.resolve(session),
    });
    await render(api, {
      participating: true,
      recording: { host, consent: true },
    });
    await press("English");
    expect(document.body.textContent).toContain("Test microphone");
    expect(document.querySelector('[role="checkbox"]')).toBeNull();
    expect(host.participate).not.toHaveBeenCalled();
  });

  it("keeps the recordings when a returning participant cancels deletion", async () => {
    const back = recordingHost();
    const { api: again, asked: askedAgain } = fakeInterview({
      open: async () =>
        await Promise.resolve({
          ...session,
          progress: {
            ...freshProgress,
            person: "completed" as const,
            told: true,
          },
        }),
    });
    await render(again, { recording: { host: back, consent: true } });
    expect(document.body.textContent).toContain("recorder:ready");
    await openDelete();
    expect(document.body.textContent).toContain(
      "audio, transcript, feedback and measurements"
    );
    await press("Keep my interview");
    expect(document.body.textContent).toContain("recorder:ready");
    expect(askedAgain.map(({ method }) => method)).toStrictEqual(["open"]);
  });

  it("lets participants keep the recording on the role screen and delete everything at the sound check", async () => {
    noNetwork();
    const mic = { given: true, stopped: 0 };
    browserMic(mic);
    const host = recordingHost();
    const { api, asked } = fakeInterview({
      open: async () => await Promise.resolve(session),
      delete: async () => await Promise.resolve({ deleted: true }),
    });
    await render(api, { persona, recording: { host, consent: false } });
    await press("English");
    // Nothing is theirs to delete before they agree.
    expect(offersDelete()).toBeFalsy();
    await act(async () => {
      document
        .querySelector('[role="checkbox"]')
        ?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await press("I’m 18 or older and agree to take part");
    expect(document.body.textContent).toContain("Answer as Mara Visser would");
    await openDelete();
    await press("Keep my interview");
    expect(document.body.textContent).toContain("recorder:ready");
    await press("Continue");
    await press("Test microphone");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Say something.");
    });
    await openDelete();
    await press("Delete it");
    // The sound check's microphone goes with the interview.
    expect({
      asked: asked.map(({ method }) => method),
      deleted: document.body.textContent.includes(
        "Your interview and any recordings have been deleted."
      ),
      micStopped: mic.stopped,
    }).toStrictEqual({
      asked: ["open", "delete"],
      deleted: true,
      micStopped: 1,
    });
  });

  it("offers deleting from a blocked sound check to whoever agreed before the page was opened again", async () => {
    noNetwork();
    browserMic({ given: false });
    const { api, asked } = fakeInterview({
      open: async () => await Promise.resolve(session),
      delete: async () => await Promise.resolve({ deleted: true }),
    });
    await render(api, { participating: true });
    await press("English");
    await press("Test microphone");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Your browser blocked the microphone."
      );
    });
    await openDelete();
    await press("Delete it");
    expect(asked.map(({ method }) => method)).toStrictEqual(["open", "delete"]);
    expect(document.body.textContent).toContain(
      "Your interview and any recordings have been deleted."
    );
  });

  it("claims the invitation only on a press and prevents a second claim while opening", async () => {
    const onOpen = vi.fn<() => void>();
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const show = (busy: boolean) => {
      act(() => {
        root?.render(
          <I18nProvider i18n={i18n}>
            <UiWords>
              <LabWelcome busy={busy} failed={null} onOpen={onOpen} />
            </UiWords>
          </I18nProvider>
        );
      });
    };
    show(false);
    expect(document.body.textContent).toContain(
      "ElevenLabs processes your voice in real time in the United States."
    );
    expect(document.body.textContent).toContain(
      "Grasp stores any recordings in the EU with Cloudflare."
    );
    expect(onOpen).not.toHaveBeenCalled();
    await press("Open interview");
    show(true);
    await press("Opening your conversation");
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("waits for voice consent before opening a returning participant’s interview", async () => {
    noNetwork();
    const mic = browserMic({ given: true });
    const { api, asked } = fakeInterview({
      open: async () => await Promise.resolve(session),
    });
    const pending = Promise.withResolvers<null>();
    const agree = vi
      .fn<() => Promise<null>>()
      .mockRejectedValueOnce(new Error("Offline"))
      .mockReturnValueOnce(pending.promise);
    const host = recordingHost();
    await render(api, {
      participating: true,
      agree,
      recording: { host, consent: true },
    });
    expect(document.body.textContent).toMatch(
      /ElevenLabs.*United States.*transcript data.*30 days.*recordings stay in the EU.*earlier choices/su
    );
    const label = "I agree and want to continue";
    expect(agree).not.toHaveBeenCalled();
    await press(label);
    expect(document.body.textContent).toContain(
      "We couldn’t save your agreement"
    );
    await press(label);
    await press(label);
    expect({
      attempts: agree.mock.calls.length,
      asked,
      microphone: mic.mock.calls.length,
    }).toStrictEqual({ attempts: 2, asked: [], microphone: 0 });
    await act(async () => {
      pending.resolve(null);
      await pending.promise;
    });
    expect({
      actions: asked.map(({ method }) => method),
      ready: document.body.textContent.includes("recorder:ready"),
      participationChanges: host.participate.mock.calls.length,
    }).toStrictEqual({
      actions: ["open"],
      ready: true,
      participationChanges: 0,
    });
  });

  it("confirms withdrawal and deletion without requiring agreement to US voice processing", async () => {
    const { api, asked } = fakeInterview({
      delete: async () => await Promise.resolve({ deleted: true }),
    });
    const agree = vi.fn<() => Promise<null>>();
    await render(api, { participating: true, agree });
    await press("Delete my interview");
    expect(asked).toStrictEqual([]);
    await press("Delete it");
    expect(document.body.textContent).toContain("have been deleted");
    expect(asked.map(({ method }) => method)).toStrictEqual(["delete"]);
    expect(agree).not.toHaveBeenCalled();
  });

  it("honours audio removal without requiring a new voice agreement", async () => {
    const { api, asked } = fakeInterview({});
    const host = recordingHost();
    const agree = vi.fn<() => Promise<null>>();
    await render(api, {
      participating: true,
      agree,
      recording: { host, consent: true, legacy: true },
    });
    await openDelete();
    await press("End interview and delete audio only");
    expect(host.removeLegacyAudio).toHaveBeenCalledOnce();
    expect(agree).not.toHaveBeenCalled();
    expect(asked).toStrictEqual([]);
    expect(document.body.textContent).toContain("The audio has been deleted");
    await openDelete();
    expect(document.body.textContent).toContain("Delete it");
  });

  it("requires confirmation to erase a closed interview, including after cancellation", async () => {
    const remove = vi.fn<InterviewApi["delete"]>(
      async () => await Promise.resolve({ deleted: true })
    );
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <UiWords>
            <LabRevoked api={{ delete: remove }} />
          </UiWords>
        </I18nProvider>
      );
    });
    expect(document.body.textContent).toContain("Grasp closed this interview");
    await openDelete();
    await press("Keep my interview");
    await openDelete();
    expect(remove).not.toHaveBeenCalled();
    await press("Delete it");
    expect({
      deleted: remove.mock.calls.length,
      said: document.body.textContent.includes(
        "Your interview and any recordings have been deleted."
      ),
    }).toStrictEqual({ deleted: 1, said: true });
  });
});

/** An interview under way, told and talking, as a returning participant's link opens it. */
const underWay = {
  ...session,
  progress: {
    ...freshProgress,
    person: "progress" as const,
    told: true,
    mode: "talk" as const,
    startedAt: 1,
    lines: [
      { from: "stephen" as const, text: "What fills your week?" },
      { from: "person" as const, text: "Mostly route planning." },
    ],
  },
};

const agreeButton = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((item) =>
    item.textContent.includes("I’m 18 or older and agree to take part")
  );

describe("research that needs recording", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    vi.unstubAllGlobals();
    history.replaceState(null, "", "/");
  });

  it("requires explicit agreement to both recording and training before joining", async () => {
    noNetwork();
    browserMic({ given: true });
    const host = recordingHost();
    const { api, asked } = fakeInterview({
      open: async () => await Promise.resolve(session),
    });
    await render(api, { recording: { host, consent: false, required: true } });
    await press("English");
    expect(document.body.textContent).toContain(
      "ElevenLabs processes your live voice in the US"
    );
    expect(document.body.textContent).toContain(
      "Grasp stores recordings in the EU."
    );
    expect(document.body.textContent).toContain(
      "I agree that Grasp will record both voices and may use my interview audio in the future to train and improve Stephen (required)"
    );
    const box = document.querySelector('[role="checkbox"]');
    expect({
      ticked: box?.getAttribute("aria-checked"),
      canAgree: agreeButton()?.disabled === false,
      recorder: document.body.textContent.includes("recorder:off"),
    }).toStrictEqual({ ticked: "false", canAgree: false, recorder: true });
    await act(async () => {
      box?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      await Promise.resolve();
    });
    await press("I’m 18 or older and agree to take part");
    expect({
      participate: host.participate.mock.calls,
      asked: asked.map(({ method }) => method),
      recorder: document.body.textContent.includes("recorder:ready"),
      soundCheck: document.body.textContent.includes("Check your sound"),
    }).toStrictEqual({
      participate: [[labNoticeFor(undefined, "benchmarked"), true, true]],
      asked: ["open"],
      recorder: true,
      soundCheck: true,
    });
  });

  it("uses one unchecked agreement and keeps training controls out of role setup", async () => {
    noNetwork();
    const host = recordingHost();
    const { api } = fakeInterview({
      open: async () => await Promise.resolve(session),
    });
    const guided: PersonaBrief = {
      ...persona,
      factGuides: [{ topic: "workflow" }],
    };
    await render(api, {
      persona: guided,
      recording: { host, consent: false, required: true },
    });
    await press("English");
    const boxes = [...document.querySelectorAll('[role="checkbox"]')];
    expect({
      choices: boxes.map((box) => box.getAttribute("aria-checked")),
      date: document.body.textContent.includes(formatDate(expiresAt)),
      withdrawal: document.body.textContent.includes(
        "withdraw training permission, pause or finish"
      ),
    }).toStrictEqual({
      choices: ["false"],
      date: true,
      withdrawal: true,
    });
    const toggle = async () => {
      await act(async () => {
        boxes[0]?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await Promise.resolve();
      });
    };
    await toggle();
    await toggle();
    expect(agreeButton()?.disabled).toBeTruthy();
    await toggle();
    await press("I’m 18 or older and agree to take part");
    expect(host.participate.mock.calls).toStrictEqual([
      [labNoticeFor(guided, "benchmarked"), true, true],
    ]);
    expect(document.body.textContent).toContain("Answer as Mara Visser would");
    await press("Privacy");
    await press("Withdraw training permission");
    expect(host.withdrawTraining).toHaveBeenCalledOnce();
  });

  it("retries training withdrawal on a completed revisit without deleting or ending anything", async () => {
    noNetwork();
    const host = recordingHost();
    host.withdrawTraining.mockRejectedValueOnce(new Error("offline"));
    const { api, asked } = fakeInterview({
      open: async () =>
        await Promise.resolve({
          ...session,
          progress: {
            ...freshProgress,
            person: "completed" as const,
            told: true,
          },
        }),
    });
    await render(api, {
      participating: true,
      trainingAllowed: true,
      recording: { host, consent: true, required: true },
    });
    await press("Privacy");
    await press("Withdraw training permission");
    expect(document.body.textContent).toContain(
      "We couldn’t confirm your choice"
    );
    await press("Withdraw training permission");
    expect(document.body.textContent).toContain(
      "Audio excluded from future training"
    );
    expect(document.body.textContent).not.toContain(
      "We couldn’t confirm your choice"
    );
    expect({
      retries: host.withdrawTraining.mock.calls.length,
      participation: host.participate.mock.calls,
      calls: asked.map(({ method }) => method),
      ready: document.body.textContent.includes("recorder:ready"),
    }).toStrictEqual({
      retries: 2,
      participation: [],
      calls: ["open"],
      ready: true,
    });
  });

  it("offers nothing to agree to where recording is needed but can't be kept", async () => {
    noNetwork();
    const host = recordingHost();
    const { api } = fakeInterview({
      open: async () => await Promise.resolve(session),
    });
    await render(api, {
      recording: { host, consent: false, required: true, available: false },
    });
    await press("English");
    expect({
      unavailable: document.body.textContent.includes(
        "This interview isn’t available right now"
      ),
      agree: agreeButton() === undefined,
    }).toStrictEqual({ unavailable: true, agree: true });
    expect(host.participate).not.toHaveBeenCalled();
  });

  it("never starts a microphone under an earlier agreement without recording", async () => {
    noNetwork();
    const host = recordingHost();
    const { api } = fakeInterview({
      open: async () => await Promise.resolve(session),
    });
    await render(api, {
      participating: true,
      recording: { host, consent: false, required: false },
    });
    expect(document.body.textContent).toContain("Ask for a new invitation");
    expect(
      document.querySelector('a[href="mailto:info@joingrasp.com"]')
    ).not.toBeNull();
    expect(document.body.textContent).not.toContain("Test microphone");
    expect(offersDelete()).toBeTruthy();
  });

  it.each([
    { consent: false, full: false, message: "Reload" },
    { consent: true, full: true, message: "Recording limit reached" },
  ])(
    "holds a returning call at $message before the microphone opens",
    async ({ consent, full, message }) => {
      noNetwork();
      const { api, asked } = fakeInterview({
        open: async () => await Promise.resolve(underWay),
      });
      await render(api, {
        participating: consent,
        recording: { host: recordingHost(), consent, required: true, full },
      });
      expect(document.body.textContent).toContain(message);
      expect(document.body.textContent).not.toContain("Continue");
      expect(asked.map(({ method }) => method)).toStrictEqual(["open"]);
      await openDelete();
      expect(document.body.textContent).toContain("Keep my interview");
    }
  );

  it("honours earlier audio-only erasure without allowing a return to the conversation", async () => {
    noNetwork();
    const host = recordingHost();
    const { api } = fakeInterview({
      open: async () => await Promise.resolve(underWay),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
    });
    await render(api, {
      participating: true,
      recording: { host, consent: true, required: true, legacy: true },
    });
    await openDelete();
    await press("End interview and delete audio only");
    expect(host.removeLegacyAudio).toHaveBeenCalledOnce();
    expect(document.body.textContent).toContain("You stopped taking part");
    expect(document.body.textContent).not.toContain("Continue");
    await openDelete();
    expect(document.body.textContent).toContain("Delete it");
  });

  it.each(["progress", "completed"] as const)(
    "keeps %s accessible without another call after reaching the limit",
    async (person) => {
      const { api } = fakeInterview({
        open: async () =>
          await Promise.resolve({
            ...underWay,
            progress: { ...underWay.progress, person },
          }),
      });
      await render(api, {
        participating: true,
        canResume: async () => await Promise.resolve(false),
        results: "Saved results",
        recording: { host: recordingHost(), consent: true, required: true },
      });
      expect(document.body.textContent).toContain(
        person === "completed"
          ? "Saved results"
          : "This interview can’t be resumed"
      );
      expect(document.body.textContent).not.toContain(
        "Forgot something? Add it"
      );
      expect(document.body.textContent).not.toContain("Continue");
      expect(offersDelete()).toBeTruthy();
    }
  );

  it.each([
    { full: false, adding: true },
    { full: true, adding: true },
    { full: true, adding: false },
    { full: false, adding: true, unrecorded: true },
    { full: false, adding: false, unrecorded: true },
  ])(
    "can finish a saved readback or addition without another call %j",
    async ({ full, adding, unrecorded = false }) => {
      const { api, asked } = fakeInterview({
        open: async () =>
          await Promise.resolve({
            ...underWay,
            progress: {
              ...underWay.progress,
              adding,
              phase: "readback" as const,
              facts: [
                {
                  id: "f1",
                  tag: "step" as const,
                  text: "You check orders.",
                  record: "Check orders.",
                },
              ],
              person: "incomplete" as const,
            },
          }),
        save: async () => await Promise.resolve({ saved: true, version: 2 }),
      });
      await render(api, {
        participating: true,
        results: "Saved results",
        voiceLimitReached: unrecorded,
        canResume: async () => await Promise.resolve(unrecorded),
        recording: {
          host: recordingHost(),
          consent: !unrecorded,
          required: !unrecorded,
          full,
          recorded: !unrecorded,
        },
      });
      expect(document.body.textContent).not.toContain("Continue");
      await press("I’m done");
      expect(document.body.textContent).toContain("Saved results");
      expect(asked.some(({ method }) => method === "openVoice")).toBeFalsy();
    }
  );

  it("can finish after pausing during the last call’s readback without reloading", async () => {
    noNetwork();
    browserMic({ given: true });
    const { api } = fakeInterview({
      open: async () => await Promise.resolve(underWay),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
    });
    await render(api, {
      participating: true,
      results: "Saved results",
      canResume: vi
        .fn<() => Promise<boolean>>()
        .mockResolvedValueOnce(true)
        .mockResolvedValue(false),
      recording: {
        host: recordingHost(),
        consent: true,
        required: true,
        recorded: true,
      },
    });
    await press("Continue");
    act(() => {
      update((progress) => ({
        ...progress,
        phase: "readback",
        facts: [
          {
            id: "f1",
            tag: "step",
            text: "You check orders.",
            record: "Check orders.",
          },
        ],
      }));
    });
    await press("Pause interview");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "This interview can’t be resumed"
      );
    });
    await press("I’m done");
    expect(document.body.textContent).toContain("Saved results");
  });

  it("restores results if a paused addition loses the last call to another tab", async () => {
    noNetwork();
    browserMic({ given: true });
    const pending = Promise.withResolvers<null>();
    const completed = { ...underWay.progress, person: "completed" as const };
    const { api } = fakeInterview({
      open: async () =>
        await Promise.resolve({ ...underWay, progress: completed }),
      save: async () => {
        await pending.promise;
        return { saved: false, version: 1, progress: completed };
      },
    });
    const canResume = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    await render(api, {
      participating: true,
      results: "Saved results",
      canResume,
      recording: { host: recordingHost(), consent: true, required: true },
    });
    await press("Forgot something? Add it");
    await press("Pause interview");
    expect(document.body.textContent).toContain("Interview paused");
    await act(async () => {
      pending.resolve(null);
      await pending.promise;
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Saved results");
    });
    expect(document.body.textContent).not.toContain("Continue");
    expect(document.body.textContent).not.toContain("Forgot something? Add it");
  });

  it("pauses and resumes with recording intact, then confirms deletion of the entire interview", async () => {
    noNetwork();
    browserMic({ given: true });
    const host = recordingHost();
    const { api, asked } = fakeInterview({
      open: async () =>
        await Promise.resolve({
          ...underWay,
          metrics: {
            device: "phone",
            participantMs: 2100,
            interviewerMs: 3100,
            silenceMs: 900,
            overlapMs: 0,
            responses: 1,
            responseMs: 900,
            interruptions: 0,
            connectionFailures: 2,
            microphoneFailures: 1,
          },
        }),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
      delete: async () => await Promise.resolve({ deleted: true }),
    });
    await render(api, {
      participating: true,
      trainingAllowed: true,
      recording: { host, consent: true, required: true },
    });
    expect({
      paused: document.body.textContent.includes("Interview paused"),
      saved: readResearchMetrics(),
    }).toMatchObject({
      paused: true,
      saved: {
        device: "phone",
        participantMs: 2100,
        connectionFailures: 2,
        microphoneFailures: 1,
      },
    });
    await press("Continue");
    const trainingDuringCall = /Withdraw training permission|Privacy/u.test(
      document.body.textContent
    );
    await press("Pause interview");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Pausing keeps your transcript and any recorded audio"
      );
    });
    // On the screen itself, so not in the header too.
    const deletes = [...document.querySelectorAll("button")].filter((each) =>
      [each.textContent, each.getAttribute("aria-label")].includes(
        "Delete my interview"
      )
    ).length;
    await press("Privacy");
    await press("Withdraw training permission");
    expect({
      deletes,
      recorder: document.body.textContent.includes("recorder:ready"),
      deleted: asked.some(({ method }) => method === "delete"),
      discarded: host.discardVoice.mock.calls.length,
      trainingDuringCall,
      withdrawals: host.withdrawTraining.mock.calls.length,
      excluded: document.body.textContent.includes(
        "Audio excluded from future training"
      ),
    }).toStrictEqual({
      deletes: 1,
      recorder: true,
      deleted: false,
      discarded: 0,
      trainingDuringCall: false,
      withdrawals: 1,
      excluded: true,
    });
    await press("Back to the interview");
    await openDelete();
    expect(document.body.textContent).toContain(
      "audio, transcript, feedback and measurements"
    );
    await press("Keep my interview");
    expect({
      canResume: document.body.textContent.includes("Continue"),
      recorder: document.body.textContent.includes("recorder:ready"),
    }).toStrictEqual({ canResume: true, recorder: true });
    await openDelete();
    await press("Delete it");
    expect({
      deleteAsked: asked.some(({ method }) => method === "delete"),
      deleted: document.body.textContent.includes(
        "Your interview and any recordings have been deleted."
      ),
    }).toStrictEqual({ deleteAsked: true, deleted: true });
  });

  it("opens as ended for whoever stopped its recording before, with no way back in", async () => {
    noNetwork();
    const host = recordingHost();
    const { api } = fakeInterview({
      open: async () => await Promise.resolve(underWay),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
    });
    await render(api, {
      participating: true,
      recording: { host, consent: false, required: true },
    });
    expect({
      ended: document.body.textContent.includes("You stopped taking part"),
      consent: document.querySelector('[role="checkbox"]'),
      carryOn: document.body.textContent.includes("Continue"),
      deletable: offersDelete(),
      recorder: document.body.textContent.includes("recorder:off"),
    }).toStrictEqual({
      ended: true,
      consent: null,
      carryOn: false,
      deletable: true,
      recorder: true,
    });
    expect(host.participate).not.toHaveBeenCalled();
  });

  it("holds the conversation while its recording fails, completes nothing, and goes on after a press to try again", async () => {
    noNetwork();
    browserMic({ given: true });
    const host = recordingHost();
    const { api, asked } = fakeInterview({
      open: async () => await Promise.resolve(underWay),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
    });
    await render(api, {
      participating: true,
      recording: { host, consent: true, required: true },
    });
    // A capture that can't start (no worklet here) fails the recording.
    await act(async () => {
      recordVoice({}, "pass", false);
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Recording stopped working");
    });
    expect(document.body.textContent).not.toContain("Continue");
    // Saying they are done doesn't complete an interview whose recording failed.
    await act(async () => {
      await doneNow();
    });
    expect({
      person: progressNow().person,
      completedSaves: asked.filter(
        ({ method, args }) =>
          method === "save" &&
          JSON.stringify(args).includes('"person":"completed"')
      ).length,
    }).toStrictEqual({ person: "incomplete", completedSaves: 0 });
    await press("Try again");
    expect({
      held: document.body.textContent.includes("Recording stopped working"),
      recorder: document.body.textContent.includes("recorder:ready"),
      carryOn: document.body.textContent.includes("Continue"),
    }).toStrictEqual({ held: false, recorder: true, carryOn: true });
  });

  it("pauses on the recording, rather than completes, when they say they are done and none of its audio was kept", async () => {
    noNetwork();
    browserMic({ given: true });
    const host = recordingHost();
    const { api, asked } = fakeInterview({
      open: async () => await Promise.resolve(underWay),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
    });
    await render(api, {
      participating: true,
      recording: { host, consent: true, required: true },
    });
    await act(async () => {
      await doneNow();
    });
    expect({
      held: document.body.textContent.includes("Recording stopped working"),
      person: progressNow().person,
      completedSaves: asked.filter(
        ({ method, args }) =>
          method === "save" &&
          JSON.stringify(args).includes('"person":"completed"')
      ).length,
    }).toStrictEqual({ held: true, person: "incomplete", completedSaves: 0 });
  });

  it("keeps the audio readied by a press to try again after a delete that didn't go through", async () => {
    noNetwork();
    browserMic({ given: true });
    const host = recordingHost();
    const { api } = fakeInterview({
      open: async () => await Promise.resolve(underWay),
      save: async () => await Promise.resolve({ saved: true, version: 2 }),
      delete: async () => {
        await Promise.reject(refusedWith("interview.invalid"));
        return { deleted: true };
      },
    });
    await render(api, {
      participating: true,
      recording: { host, consent: true, required: true },
    });
    await openDelete();
    await press("Delete it");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("Recording stopped working");
    });
    const { closed } = audio;
    await press("Try again");
    expect({
      closed: audio.closed - closed,
      recorder: document.body.textContent.includes("recorder:ready"),
      carryOn: document.body.textContent.includes("Continue"),
    }).toStrictEqual({ closed: 0, recorder: true, carryOn: true });
  });
});
