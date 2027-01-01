// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Composer } from "./composer.tsx";
import { holdInterview, releaseInterview } from "./kept.ts";
import { muteMic } from "./mic.ts";

// What someone types in an interview and didn't send yet, as the box goes
// and comes back: on a pause, and while Stephen's summary has its place.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
let sent: string[] = [];

const Box = () => (
  <Composer
    doing="listening"
    micTrouble={null}
    onPause={undefined}
    onSend={(text) => {
      sent.push(text);
    }}
    onTalk={() => {}}
    onTyping={() => {}}
    talking={false}
  />
);

/** The box, drawn anew, and what stands in it. */
const shown = async (): Promise<{
  box: HTMLTextAreaElement;
  text: string;
}> => {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <Box />
      </I18nProvider>
    );
    await Promise.resolve();
  });
  const box = host.querySelector("textarea");
  if (box === null) {
    throw new Error("No box to answer in");
  }
  return { box, text: box.value };
};

/** The box goes, as on a pause. */
const gone = (): void => {
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
};

const write = async (
  box: HTMLTextAreaElement,
  words: string
): Promise<void> => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

describe("a half-typed answer", () => {
  afterEach(() => {
    gone();
    muteMic(false);
    releaseInterview();
    sent = [];
  });

  it("is still in the box when it comes back, until it is sent, and never in another interview's", async () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    holdInterview({ kind: "own", version: 1, progress: null });
    const first = await shown();
    await write(first.box, "I check every inv");
    gone();
    const back = await shown();
    await act(async () => {
      document.querySelector("form")?.requestSubmit();
      await Promise.resolve();
    });
    gone();
    const next = await shown();
    await write(next.box, "Then I");
    gone();
    holdInterview({ kind: "own", version: 1, progress: null });
    const another = await shown();

    expect({
      back: back.text,
      sent,
      afterSending: next.text,
      another: another.text,
    }).toStrictEqual({
      back: "I check every inv",
      sent: ["I check every inv"],
      afterSending: "",
      another: "",
    });
  });

  it("shows the muted state first in a voice-only interview instead of saying it is listening", async () => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    const host = document.createElement("div");
    document.body.append(host);
    muteMic(true);
    await act(async () => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <Composer
            doing="listening"
            micTrouble={null}
            onPause={undefined}
            onSend={() => {}}
            onTalk={() => {}}
            onTyping={() => {}}
            talking
            voiceOnly
          />
        </I18nProvider>
      );
      await Promise.resolve();
    });
    const mutedText = host.textContent;
    await act(async () => {
      muteMic(false);
      await Promise.resolve();
    });
    const unmutedText = host.textContent;

    expect({ mutedText, unmutedText }).toStrictEqual({
      mutedText: "Your microphone is off",
      unmutedText: "I’m listening",
    });
  });
});
