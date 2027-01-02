// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vite-plus/test";

import { isAside, matchesIn } from "./find.ts";

const found = (html: string, query: string): string[] => {
  const root = document.createElement("div");
  root.innerHTML = html;
  document.body.append(root);
  return matchesIn(root, query).map((range) => range.toString());
};

describe("find in a file", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("looks in the file's words, not in its styles, controls or page numbers", () => {
    const page = `<style>.docx { color: red }</style><section class="docx"><p>A docx of 100% wool</p><footer><p>100</p></footer></section><div role="toolbar"><button>100%</button></div>`;
    expect(found(page, "docx")).toStrictEqual(["docx"]);
    expect(found(page, "100")).toStrictEqual(["100"]);
  });

  it("goes on across a word half in bold, never from one paragraph, line or cell into the next", () => {
    expect(
      found("<p>An Ap<b>p</b><i></i>le, an apple</p>", "apple")
    ).toStrictEqual(["Apple", "apple"]);
    expect(
      found(
        "<p>Apple</p><p>Pear</p><p>Apple<br>Pear</p><table><tbody><tr><td>Apple</td><td>Pear</td></tr></tbody></table>",
        "ApplePear"
      )
    ).toStrictEqual([]);
  });

  it("finds each again after one that ended where the next run starts", () => {
    expect(found("<p><b>ab</b><i>ab</i> x ab</p>", "ab")).toStrictEqual([
      "ab",
      "ab",
      "ab",
    ]);
  });

  it("knows what changes beside the words", () => {
    document.body.innerHTML = `<div role="toolbar"><output>50%</output></div><p>Words</p>`;
    expect(
      ["output", "p"].map((each) =>
        isAside(document.querySelector(each)?.firstChild ?? document)
      )
    ).toStrictEqual([true, false]);
  });
});
