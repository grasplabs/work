// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vite-plus/test";

import { besideFile } from "./viewer-parts.tsx";

const at = (selector: string) => besideFile(document.querySelector(selector));

describe("the keys of an open file", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("are its own in front of the page, never those of the sidebar or the chat over it", () => {
    document.body.innerHTML = `
      <nav><a href="/">Home</a></nav>
      <dialog open>
        <div data-slot="artifact-workspace">
          <section></section>
          <div data-over-file><div id="thread"></div></div>
        </div>
      </dialog>`;
    expect({
      sidebar: at("nav a"),
      thread: at("#thread"),
      file: at("section"),
      dialog: at("dialog"),
      nothing: at("body"),
    }).toStrictEqual({
      sidebar: true,
      thread: true,
      file: false,
      dialog: false,
      nothing: false,
    });
  });
});
