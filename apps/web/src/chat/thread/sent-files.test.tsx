// @vitest-environment happy-dom
import { setImmediate } from "node:timers/promises";

import { chatFilePath } from "@grasp-os/shared/chat-files";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { FileCards } from "../chat-files.tsx";
import type { CardFile } from "../chat-files.tsx";

let root: Root | undefined;

/** The files being read, each done once its reader says so. */
const reading: Promise<unknown>[] = [];

class FollowedReader extends FileReader {
  override readAsDataURL(file: Blob) {
    const { promise, resolve } = Promise.withResolvers<unknown>();
    this.addEventListener("loadend", resolve);
    reading.push(promise);
    super.readAsDataURL(file);
  }
}

/** Shows the files of a question, or others in their place, and reads those on their way. */
const show = async (files: readonly CardFile[]) => {
  if (root === undefined || document.body.childElementCount === 0) {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  }
  await act(async () => {
    root?.render(
      <I18nProvider i18n={i18n}>
        <FileCards chatId="chat" files={files} />
      </I18nProvider>
    );
    await setImmediate();
  });
  // Drawn first: only then does a tile start to read its file.
  await act(async () => {
    await Promise.all(reading.splice(0));
  });
};

/** A file on its way, whose words are its name: each has its own `data:` address. */
const onItsWay = (name: string, type = ""): CardFile => {
  const file = new File([name], name, { type });
  return { id: `box ${name}`, name, bytes: file.size, file };
};

/** Core's copy of `file`, with an ID of its own. */
const kept = ({ name, bytes }: CardFile, type: string): CardFile => ({
  id: `core ${name}`,
  name,
  bytes,
  type,
});

const dataOf = (name: string, type: string) =>
  `data:${type};base64,${btoa(name)}`;

const tile = (name: string) =>
  document.querySelector<HTMLElement>(`button[aria-label="Open ${name}"]`);

/** Every tile, in order. */
const tiles = () => [...document.querySelectorAll("li button")];

/** The addresses the tile of `name` draws. */
const drawn = (name: string) =>
  [...(tile(name)?.querySelectorAll("img") ?? [])].map((each) =>
    each.getAttribute("src")
  );

const chip = () =>
  document.querySelector('[data-slot="attachment-title"]')?.textContent;

const fire = async (target: Element | null | undefined, event: Event) => {
  await act(async () => {
    target?.dispatchEvent(event);
    await setImmediate();
  });
};

const opened = () => document.querySelector("dialog, [role='dialog']");

/** Opens the picture `roof.png`, closes it, and says whether the focus came back to it. */
const closeWith = async (close: () => Promise<void>) => {
  tile("roof.png")?.focus();
  await fire(tile("roof.png"), new MouseEvent("click", { bubbles: true }));
  const open = opened() !== null;
  await close();
  await vi.waitFor(() => {
    expect(opened()).toBeNull();
  });
  return { open, back: document.activeElement === tile("roof.png") };
};

describe("the files a question was sent with", () => {
  beforeEach(() => {
    vi.stubGlobal("FileReader", FollowedReader);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("shows a picture as it was read here until core's copy of that very file has loaded, and never changes it while it is open", async () => {
    // Core tells a picture by its bytes: this one comes first only in its copy.
    const odd = onItsWay("notes.txt");
    const roof = onItsWay("roof.png");
    await show([odd, roof]);
    const before = tile("roof.png");
    expect(drawn("roof.png")).toStrictEqual([dataOf("roof.png", "image/png")]);

    await show([kept(odd, "png"), kept(roof, "png")]);
    expect({
      same: tile("roof.png") === before,
      odd: drawn("notes.txt"),
      roof: drawn("roof.png"),
    }).toStrictEqual({
      same: true,
      odd: [chatFilePath("chat", "core notes.txt")],
      roof: [
        dataOf("roof.png", "image/png"),
        chatFilePath("chat", "core roof.png"),
      ],
    });

    await fire(tile("roof.png"), new MouseEvent("click", { bubbles: true }));
    await fire(
      tile("roof.png")?.querySelector("img:last-child"),
      new Event("load")
    );
    expect(
      opened()?.querySelector('img[alt="roof.png"]')?.getAttribute("src")
    ).toBe(dataOf("roof.png", "image/png"));
    await fire(
      document.activeElement,
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await vi.waitFor(() => {
      expect(drawn("roof.png")).toStrictEqual([
        chatFilePath("chat", "core roof.png"),
      ]);
    });
  });

  it("leaves core's copy of a picture far from the view until it comes near", async () => {
    await show([kept(onItsWay("roof.png"), "png")]);
    expect(
      tile("roof.png")?.querySelector("img")?.getAttribute("loading")
    ).toBe("lazy");
  });

  it("goes on showing the one read here where core's copy can't be loaded", async () => {
    const roof = onItsWay("roof.png");
    await show([roof]);
    await show([kept(roof, "png")]);
    await fire(
      tile("roof.png")?.querySelector("img:last-child"),
      new Event("error")
    );
    expect(drawn("roof.png")[0]).toBe(dataOf("roof.png", "image/png"));
  });

  it("keeps two pictures of the same name and size each in its own place as core's copies come", async () => {
    const picture = onItsWay("image.png");
    await show([picture, { ...picture, id: "second" }]);
    const before = tiles();
    await show([
      kept(picture, "png"),
      { ...kept(picture, "png"), id: "core second" },
    ]);
    expect(
      tiles().map((each, at) => ({
        same: each === before[at],
        last: each.lastElementChild?.getAttribute("src"),
      }))
    ).toStrictEqual([
      { same: true, last: chatFilePath("chat", "core image.png") },
      { same: true, last: chatFilePath("chat", "core second") },
    ]);
  });

  it("shows the file's chip where the picture can't be read", async () => {
    vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(
      function fails(this: FileReader) {
        this.dispatchEvent(new Event("error"));
      }
    );
    await show([onItsWay("roof.png")]);
    expect({ tile: tile("roof.png"), chip: chip() }).toStrictEqual({
      tile: null,
      chip: "roof.png",
    });
  });

  it.each([
    ["the one read here", onItsWay("roof.png")],
    ["core's copy", kept(onItsWay("roof.png"), "png")],
  ])(
    "stays open when %s fails under it, and is a chip once closed",
    async (_, file) => {
      await show([file]);
      await fire(tile("roof.png"), new MouseEvent("click", { bubbles: true }));
      await fire(tile("roof.png")?.querySelector("img"), new Event("error"));
      const during = { open: opened() !== null, chip: chip() };
      await fire(
        document.activeElement,
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await vi.waitFor(() => {
        expect(tile("roof.png")).toBeNull();
      });

      expect({
        during,
        chip: chip(),
        open: opened(),
        focus: document.activeElement?.tagName,
      }).toStrictEqual({
        during: { open: true, chip: undefined },
        chip: "roof.png",
        open: null,
        // Its place in the list, as the tile it came from is gone.
        focus: "LI",
      });
    }
  );

  it("never reads an SVG as a picture, whatever it is called", async () => {
    await show([
      onItsWay("logo.svg", "image/svg+xml"),
      onItsWay("logo.png", "image/svg+xml"),
    ]);
    expect(
      [...document.querySelectorAll("img")].map((each) =>
        each.getAttribute("src")
      )
    ).toStrictEqual([dataOf("logo.png", "image/png")]);
  });

  it("says that a picture can't be shown where it doesn't load large", async () => {
    await show([kept(onItsWay("roof.png"), "png")]);
    await fire(tile("roof.png"), new MouseEvent("click", { bubbles: true }));
    await fire(
      opened()?.querySelector('img[alt="roof.png"]'),
      new Event("error")
    );
    expect(opened()?.textContent).toContain("Can't be shown right now.");
  });

  it("closes a picture with Escape, with Close and with a press beside it, and the focus is back on its tile", async () => {
    await show([kept(onItsWay("roof.png"), "png")]);
    const escape = await closeWith(async () => {
      await fire(
        document.activeElement,
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
    });
    const button = await closeWith(async () => {
      await fire(
        document.querySelector('button[aria-label="Close"]'),
        new MouseEvent("click", { bubbles: true })
      );
    });
    const beside = await closeWith(async () => {
      await fire(
        opened()?.querySelector('button[aria-hidden="true"]'),
        new MouseEvent("click", { bubbles: true })
      );
    });
    expect({ escape, button, beside }).toStrictEqual({
      escape: { open: true, back: true },
      button: { open: true, back: true },
      beside: { open: true, back: true },
    });
  });
});
