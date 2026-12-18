import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { vi } from "vite-plus/test";

import { typeInPrompt } from "../chat/test-typing.ts";
import { PageWithPanel } from "../frame/page-panel.tsx";
import { AgentsLookPage } from "./agents-look-page.tsx";
import type { AgentsLookPlace } from "./place.ts";
import { createPreviewPort } from "./preview-port.ts";
import type { PreviewClock } from "./preview-port.ts";
import type {
  Proposal,
  Teammate,
  TeammatesPage,
  TeammatesPort,
} from "./teammates.ts";

// `/agents-look` in a test, in the frame's own page and panel: how it is
// opened, and what a person presses, writes and reads there.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const now = () => new Date("2026-12-18T10:00:00Z");

/** Lets everything a press set off come to its end: a turn of the event loop. */
export const settle = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<null>();
  const { port1, port2 } = new MessageChannel();
  port1.addEventListener("message", () => {
    port1.close();
    resolve(null);
  });
  port1.start();
  port2.postMessage(null);
  await promise;
};

/** A preview whose clock stands still and whose teammates take no time. */
export const stillPort = (): TeammatesPort =>
  createPreviewPort({
    now,
    wait: async () => {
      await Promise.resolve();
    },
  });

/** A preview that goes on only as the test lets it, a wait at a time. */
export const steppedPort = (): {
  port: TeammatesPort;
  /** Ends every wait there is now. */
  step: () => Promise<void>;
} => {
  let waits: (() => void)[] = [];
  const clock: PreviewClock = {
    now,
    wait: async () => {
      const { promise, resolve } = Promise.withResolvers<null>();
      waits.push(() => {
        resolve(null);
      });
      await promise;
    },
  };
  return {
    port: createPreviewPort(clock),
    step: async () => {
      const due = waits;
      waits = [];
      for (const end of due) {
        end();
      }
      await settle();
    },
  };
};

export const pageOf = (port: TeammatesPort): TeammatesPage => {
  const state = port.state();
  if (state.status !== "ready") {
    throw new Error("The page isn't there yet");
  }
  return state.page;
};

export const teammateOf = (port: TeammatesPort, id: string): Teammate => {
  const found = pageOf(port).teammates.find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`No teammate ${id}`);
  }
  return found;
};

export const proposalsOf = (port: TeammatesPort, id: string): Proposal[] =>
  (teammateOf(port, id).desk?.thread ?? []).flatMap((entry) =>
    entry.kind === "proposal" ? [entry.proposal] : []
  );

let close = async (): Promise<void> => {
  await Promise.resolve();
};

export const closePage = async (): Promise<void> => {
  await close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
};

const never = () => {
  // A window never changes here once it is open.
};

/** A window `width` across, its card as the frame lays it. */
export const windowOf = (width: number): void => {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("matchMedia", (query: string) => {
    const under = /\(width < (?<least>\d+)px\)/u.exec(query)?.groups?.least;
    return {
      matches: under !== undefined && width < Number(under),
      media: query,
      addEventListener: never,
      removeEventListener: never,
    };
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({
      width: width < 1024 ? width : width - 252,
      height: 800,
    })
  );
};

const Page = ({
  start,
  port,
  went,
}: {
  start: AgentsLookPlace;
  port: TeammatesPort;
  went: (place: AgentsLookPlace) => void;
}) => {
  const [place, setPlace] = useState(start);
  return (
    <AgentsLookPage
      onChat={async () => {
        await Promise.resolve();
      }}
      onGo={(next) => {
        went(next);
        setPlace(next);
      }}
      place={place}
      port={port}
    />
  );
};

/** Opens the page at `start`; gives the places the person went from there. */
export const openPage = async (
  start: AgentsLookPlace = {},
  port: TeammatesPort = stillPort()
): Promise<{ places: AgentsLookPlace[] }> => {
  const spot = document.createElement("div");
  document.body.append(spot);
  const root = createRoot(spot);
  close = async () => {
    await act(async () => {
      root.unmount();
      await settle();
    });
  };
  const places: AgentsLookPlace[] = [];
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <PageWithPanel>
            <Page
              port={port}
              start={start}
              went={(place) => {
                places.push(place);
              }}
            />
          </PageWithPanel>
        </SidebarProvider>
      </I18nProvider>
    );
    await settle();
  });
  return { places };
};

const nameOf = (element: Element): string => {
  const labels =
    element instanceof HTMLInputElement ||
    element instanceof HTMLTextAreaElement
      ? [...(element.labels ?? [])].map(({ textContent }) => textContent.trim())
      : [];
  return (
    element.getAttribute("aria-label") ??
    labels[0] ??
    element.textContent.trim()
  );
};

/** The controls named so, on the page or in one part of it. */
export const controls = (
  name: string,
  within: ParentNode = document
): HTMLElement[] =>
  [
    ...within.querySelectorAll<HTMLElement>(
      'button, input[type="radio"], [role="switch"], [role="menuitem"]'
    ),
  ].filter((each) => nameOf(each).startsWith(name));

export const control = (name: string, within?: ParentNode): HTMLElement => {
  const [found] = controls(name, within);
  if (found === undefined) {
    throw new Error(`No ${name} to press`);
  }
  return found;
};

/** Presses it `times` times in one go, as a double click does. */
export const press = async (
  name: string,
  within?: ParentNode,
  times = 1
): Promise<void> => {
  const pressed = control(name, within);
  await act(async () => {
    for (let time = 0; time < times; time += 1) {
      pressed.click();
    }
    await settle();
  });
};

export const textOf = (selector: string): string =>
  document.querySelector(selector)?.textContent ?? "";

export const thread = (): string => textOf('[aria-label^="Messages with"]');

/** The panel beside the page, or over it. */
export const details = (): string => textOf('[data-slot="side-panel"]');

export const alerts = (): string =>
  [...document.querySelectorAll('[role="alert"]')]
    .map(({ textContent }) => textContent)
    .join(" ");

/** The last card in the thread. */
export const card = (): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>("article")].at(-1);
  if (found === undefined) {
    throw new Error("No card in the thread");
  }
  return found;
};

export const field = (name: string): HTMLInputElement | HTMLTextAreaElement => {
  const found = [
    ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      "input, textarea"
    ),
  ].findLast((each) => nameOf(each).startsWith(name));
  if (found === undefined) {
    throw new Error(`No field ${name}`);
  }
  return found;
};

export const write = async (name: string, words: string): Promise<void> => {
  const line = field(name);
  const prototype =
    line instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
      line,
      words
    );
    line.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
  });
};

/** The box to write to a teammate in. */
export const box = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[role="textbox"]');
  if (found === null) {
    throw new Error("Nowhere to write");
  }
  return found;
};

export const type = async (words: string): Promise<void> => {
  await act(async () => {
    typeInPrompt(box(), words);
    await settle();
  });
};

export const send = async (): Promise<void> => {
  await act(async () => {
    box().closest("form")?.requestSubmit();
    await settle();
  });
};

/** Writes to the teammate whose thread is open, and sends it. */
export const say = async (words: string): Promise<void> => {
  await type(words);
  await send();
};

/** Those of `words` that `text` doesn't have. */
export const missing = (text: string, ...words: string[]): string[] =>
  words.filter((each) => !text.includes(each));
