// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { typeInPrompt } from "../chat/test-typing.ts";
import { Composer } from "./composer.tsx";
import { holdInterview, releaseInterview } from "./kept.ts";
import { useInterviewWords } from "./words.ts";

// What someone types in an interview and didn't send yet, as the box goes
// and comes back: on a pause, and while Stephen's summary has its place.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
let sent: string[] = [];

const Box = () => (
  <Composer
    doing="listening"
    line={1}
    micTrouble={null}
    names={useInterviewWords().tag}
    onSend={(text) => {
      sent.push(text);
    }}
    onTalk={() => {}}
    onTyping={() => {}}
    placeholder="Type your answer…"
    said={null}
    talking={false}
  />
);

/** The box, drawn anew, and what stands in it. */
const shown = async (): Promise<{ box: HTMLElement; text: string }> => {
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
  const box = host.querySelector<HTMLElement>('[role="textbox"]');
  if (box === null) {
    throw new Error("No box to answer in");
  }
  return { box, text: box.textContent };
};

/** The box goes, as on a pause. */
const gone = (): void => {
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
};

const write = async (box: HTMLElement, words: string): Promise<void> => {
  await act(async () => {
    typeInPrompt(box, words);
    await Promise.resolve();
  });
};

describe("a half-typed answer", () => {
  afterEach(() => {
    gone();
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
});
