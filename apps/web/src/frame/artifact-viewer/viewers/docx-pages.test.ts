// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { layPages } from "./docx-pages.ts";

// A page here holds 800 pixels of words, from 100 to 900. happy-dom lays
// nothing out, so a block is as high as its `data-high` says.

const heightOf = (element: Element): number =>
  Number(element instanceof HTMLElement ? (element.dataset.high ?? 0) : 0) ||
  [...element.querySelectorAll("tr")].reduce(
    (sum, row) => sum + heightOf(row),
    0
  );

const before = (element: Element): number => {
  const earlier = element.previousElementSibling;
  return earlier === null ? 0 : before(earlier) + heightOf(earlier);
};

const pagesOf = (words: string): string[] => {
  const into = document.createElement("div");
  into.innerHTML = `<section class="docx" style="min-height: 1000px; padding-bottom: 100px"><article>${words}</article><footer><p></p></footer></section>`;
  document.body.append(into);
  layPages(into);
  return [...into.querySelectorAll("section")].map((page) =>
    [...page.querySelectorAll("p, td")]
      .map((each) => each.textContent)
      .join(" ")
  );
};

const block = (text: string, high: number, look = "") =>
  `<p class="${look}" data-high="${high}">${text}</p>`;

const row = (text: string) => `<tr data-high="300"><td>${text}</td></tr>`;

describe("the pages of a Word file", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(
      function high(this: HTMLElement) {
        return heightOf(this);
      }
    );
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(
      function top(this: HTMLElement) {
        return before(this) + (this instanceof HTMLTableRowElement ? 0 : 100);
      }
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it("go on where one is full, each with its number", () => {
    expect(
      pagesOf(block("a", 500) + block("b", 400) + block("c", 500))
    ).toStrictEqual(["a 1", "b 2", "c 3"]);
  });

  it("keep a heading with what it is over", () => {
    expect(
      pagesOf(
        block("a", 700) + block("H", 50, "docx_heading2") + block("b", 300)
      )
    ).toStrictEqual(["a 1", "H b 2"]);
  });

  it("split a table between its rows, with its head again", () => {
    expect(
      pagesOf(`<table><tbody>${row("H")}${row("a")}${row("b")}</tbody></table>`)
    ).toStrictEqual(["H a 1", "H b 2"]);
  });

  it("end, also with a block higher than a page", () => {
    expect(
      pagesOf(
        block("H", 50, "docx_heading1") + block("a", 2000) + block("b", 100)
      )
    ).toStrictEqual(["H a 1", "b 2"]);
  });
});
