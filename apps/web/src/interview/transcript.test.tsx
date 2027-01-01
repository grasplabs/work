// @vitest-environment happy-dom
import { interviewLimits } from "@grasp-os/shared/interview-links";
import type {
  InterviewLine,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import { MessageScrollerProvider } from "@grasp-os/ui/components/message-scroller";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { leaveInterview } from "./api.ts";
import { Frame } from "./frame.tsx";
import {
  holdInterview,
  progressNow,
  releaseInterview,
  update,
} from "./kept.ts";
import { reachFakeInterview } from "./test-interview.ts";
import {
  heardSoFar,
  Transcript,
  TranscriptButton,
  withComing,
} from "./transcript.tsx";
import { WorkingLine } from "./working-line.tsx";

// The talk, written beside Stephen: a line of theirs put right there while
// they talk on, and what of the talk stands there as it is said: his words
// never before he says them, theirs as they are heard.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const asked: InterviewLine = { from: "stephen", text: "What starts one?" };
const answered: InterviewLine = { from: "person", text: "A ticket." };

const underWay: InterviewProgress = {
  person: "progress",
  told: true,
  mode: "talk",
  lines: [asked, answered],
  facts: [],
  phase: "week",
  wants: "answer",
  startedAt: null,
  confirmed: 0,
  adding: false,
  addedAt: 0,
};

const opened = async (): Promise<void> => {
  let version = 1;
  reachFakeInterview({
    save: async () => {
      version += 1;
      return await Promise.resolve({ saved: true, version });
    },
  });
  holdInterview({ kind: "own", version: 1, progress: underWay });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <Transcript work={null} />
      </I18nProvider>
    );
    await Promise.resolve();
  });
};

/** Their line as it is kept now. */
const theirs = (): string | undefined => progressNow().lines[1]?.text;

/** Their line stands as `text`: they said more of it, or it begins anew. */
const stands = async (text: string): Promise<void> => {
  await act(async () => {
    update((now) => ({ ...now, lines: [asked, { ...answered, text }] }));
    await Promise.resolve();
  });
};

/** The editor of their line, while it is open. */
const editor = (): HTMLTextAreaElement | null =>
  document.querySelector("textarea");

/** Opens their line to put it right, and writes `words` in it, if any. */
const edit = async (words?: string): Promise<void> => {
  await act(async () => {
    document
      .querySelector<HTMLElement>('[aria-label^="Edit your message"]')
      ?.click();
    await Promise.resolve();
  });
  if (words === undefined) {
    return;
  }
  await act(async () => {
    const field = editor();
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(field, words);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** Keeps the line as the editor has it, with Enter. */
const keep = async (): Promise<void> => {
  await act(async () => {
    editor()?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    await Promise.resolve();
  });
};

describe(Transcript, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    releaseInterview();
    leaveInterview();
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("keeps what they went on to say while they put their last line right, and changes nothing when they didn't", async () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    const goneOn = "A ticket. Or a call.";
    const added = " Or a call.";
    await opened();
    await edit();
    await stands(goneOn);
    await keep();
    const untouched = theirs();
    await stands(answered.text);
    await edit("An email.");
    await stands(goneOn);
    await keep();
    const putRight = theirs();
    // More than a line holds, which core would refuse to keep.
    await stands(answered.text);
    await edit("a".repeat(interviewLimits.line));
    await stands(goneOn);
    await keep();

    expect({ untouched, putRight, long: theirs() }).toStrictEqual({
      untouched: goneOn,
      putRight: `An email.${added}`,
      long: `${"a".repeat(interviewLimits.line - added.length)}${added}`,
    });
  });

  it("hides the jump-to-latest control in the collapsed phone sheet while keeping the log mounted", async () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    holdInterview({ kind: "own", version: 1, progress: underWay });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    const render = async (open: boolean) => {
      await act(async () => {
        root?.render(
          <I18nProvider i18n={i18n}>
            <Transcript open={open} work={null} />
          </I18nProvider>
        );
        await Promise.resolve();
      });
    };

    await render(true);
    const openJumpClass =
      document.querySelector('[data-slot="message-scroller-button"]')
        ?.className ?? "";
    const openHasLine =
      document
        .querySelector("#interview-transcript")
        ?.textContent?.includes(asked.text) ?? false;

    await render(false);
    const closedJumpClass =
      document.querySelector('[data-slot="message-scroller-button"]')
        ?.className ?? "";
    const closedHasLine =
      document
        .querySelector("#interview-transcript")
        ?.textContent?.includes(asked.text) ?? false;

    expect({
      openHasLine,
      closedHasLine,
      jumpClassesDiffer: closedJumpClass !== openJumpClass,
    }).toStrictEqual({
      openHasLine: true,
      closedHasLine: true,
      jumpClassesDiffer: true,
    });
  });

  it("places the transcript toggle in its own start slot of the header, separate from end tools", async () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <Frame
            actions={<button type="button">End action</button>}
            language={false}
            startOver={false}
          >
            <TranscriptButton
              onPress={() => {
                // no-op
              }}
              open={false}
            />
          </Frame>
        </I18nProvider>
      );
      await Promise.resolve();
    });

    const header = document.querySelector("header");
    const toggle = header?.querySelector(
      '[aria-controls="interview-transcript"]'
    );
    const endAction = [...(header?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent === "End action"
    );
    const toggleSlot = toggle?.parentElement ?? null;
    const endSlot = endAction?.parentElement ?? null;

    expect({
      inHeader: header !== null && toggle !== null && endAction !== undefined,
      separateSlots:
        toggleSlot !== null && endSlot !== null && toggleSlot !== endSlot,
      toggleBeforeEnd:
        toggleSlot !== null &&
        endSlot !== null &&
        // oxlint-disable-next-line no-bitwise -- DOM documentPosition bitmask
        (toggleSlot.compareDocumentPosition(endSlot) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0,
    }).toStrictEqual({
      inHeader: true,
      separateSlots: true,
      toggleBeforeEnd: true,
    });
  });
});

describe(heardSoFar, () => {
  const told = { ...asked, text: "I see. What starts one?" };

  it("holds back what the session told ahead of his voice, until he says it", () => {
    const quiet = { doing: "listening", line: "I see.", from: 6 } as const;

    expect({
      ahead: heardSoFar([told], { ...quiet, ahead: "What starts one?" }),
      wholeLineAhead: heardSoFar([answered, asked], {
        ...quiet,
        ahead: asked.text,
      }),
      said: heardSoFar([told], { ...quiet, ahead: null }),
    }).toStrictEqual({
      ahead: { lines: [{ ...asked, text: "I see." }], comes: true },
      wholeLineAhead: { lines: [answered], comes: true },
      said: { lines: [told], comes: false },
    });
  });

  it("shows a line from the moment he says it, though it isn't written down yet", () => {
    expect(
      heardSoFar([answered], {
        doing: "speaking",
        line: asked.text,
        from: 3,
        ahead: null,
      })
    ).toStrictEqual({ lines: [answered, asked], comes: true });
  });
});

describe(withComing, () => {
  it("adds what they say now to their line, or gives it one of its own after his or a typed one", () => {
    const typed: InterviewLine = { ...answered, typed: true };
    const own: InterviewLine = { from: "person", text: "Or a call" };

    expect([
      withComing([asked, answered], "Or a call"),
      withComing([answered, asked], "Or a call"),
      withComing([typed], "Or a call"),
    ]).toStrictEqual([
      [asked, { ...answered, text: "A ticket. Or a call" }],
      [answered, asked, own],
      [typed, own],
    ]);
  });
});

const mountWorkingLine = async (
  originalMatchMedia: typeof window.matchMedia,
  reduced: boolean
): Promise<void> => {
  vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
    const list = originalMatchMedia(query);
    Object.defineProperty(list, "matches", {
      configurable: true,
      value: reduced && query.includes("prefers-reduced-motion"),
    });
    return list;
  });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => {
    root?.render(
      <I18nProvider i18n={i18n}>
        <MessageScrollerProvider>
          <WorkingLine work="thinks" />
        </MessageScrollerProvider>
      </I18nProvider>
    );
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
};

describe(WorkingLine, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("does not run an idle animation loop at rest or under reduced motion", async () => {
    vi.useFakeTimers();
    i18n.loadAndActivate({ locale: "en", messages: {} });
    const originalMatchMedia = window.matchMedia.bind(window);
    const raf = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockReturnValue(1);

    await mountWorkingLine(originalMatchMedia, true);
    const reducedFrames = raf.mock.calls.length;
    const reducedShown = document.body.textContent?.includes("Thinking");
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    raf.mockClear();

    await mountWorkingLine(originalMatchMedia, false);
    const idleFrames = raf.mock.calls.length;
    const idleShown = document.body.textContent?.includes("Thinking");

    expect({
      reducedShown,
      reducedFrames,
      idleShown,
      idleFrames,
    }).toStrictEqual({
      reducedShown: true,
      reducedFrames: 0,
      idleShown: true,
      idleFrames: 0,
    });
  });

  it("resets its measured position while hidden and resumes without animating from the top", async () => {
    vi.useFakeTimers();
    i18n.loadAndActivate({ locale: "en", messages: {} });
    const originalMatchMedia = window.matchMedia.bind(window);
    const frames: FrameRequestCallback[] = [];
    const raf = vi
      .spyOn(globalThis, "requestAnimationFrame")
      .mockImplementation((step) => {
        frames.push(step);
        return frames.length;
      });
    const observers: FakeResizeObserver[] = [];
    class FakeResizeObserver implements ResizeObserver {
      private readonly onResize: ResizeObserverCallback;
      private readonly targets = new Set<Element>();
      constructor(onResize: ResizeObserverCallback) {
        this.onResize = onResize;
        observers.push(this);
      }
      observe(target: Element): void {
        this.targets.add(target);
      }
      unobserve(target: Element): void {
        this.targets.delete(target);
      }
      disconnect(): void {
        this.targets.clear();
      }
      trigger(): void {
        if (this.targets.size > 0) {
          this.onResize([], this);
        }
      }
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);

    let hidden = false;
    const rectOf = (top: number) =>
      hidden
        ? DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 })
        : DOMRect.fromRect({ x: 0, y: top, width: 300, height: 60 });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function rect(this: Element) {
        return this.getAttribute("aria-hidden") === "true"
          ? rectOf(320)
          : rectOf(40);
      }
    );

    await mountWorkingLine(originalMatchMedia, false);
    const line = document.querySelector<HTMLElement>(
      '[aria-hidden="true"] > div'
    );
    const notify = () => {
      for (const observer of observers) {
        observer.trigger();
      }
    };

    // Hide the mounted log (as when summary cards appear on desktop) and let any frame settle.
    hidden = true;
    notify();
    const framesOnHide = raf.mock.calls.length;
    while (frames.length > 0) {
      frames.shift()?.(performance.now() + 5000);
    }
    raf.mockClear();

    // Show the mounted log again at its real position.
    hidden = false;
    notify();

    expect({
      framesOnHide,
      framesOnReturn: raf.mock.calls.length,
      transformOnReturn: line?.style.transform ?? "",
    }).toStrictEqual({
      framesOnHide: 0,
      framesOnReturn: 0,
      transformOnReturn: "",
    });
    vi.unstubAllGlobals();
  });
});
