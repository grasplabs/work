import { pageStyleAttribute } from "@grasp-os/shared/page-frame-names";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { pageStyle } from "../src/app/page/preview-runtime.ts";

// The `<style>` a preview's update puts its CSS in (preview-runtime.ts),
// in a real page: the one the frame's bootstrap marked (core's
// frame/bootstrap.ts), never one a library of the page put in `<head>`.

/** The styles each test put in `<head>`, taken out after it. */
const made: HTMLStyleElement[] = [];

/** A `<style>` holding `css`, marked as the bootstrap marks the page's when `marked`. */
const style = (css: string, marked = false): HTMLStyleElement => {
  const element = document.createElement("style");
  made.push(element);
  if (marked) {
    element.setAttribute(pageStyleAttribute, "");
  }
  element.textContent = css;
  return element;
};

describe("the CSS of a preview's pages as an update takes it", () => {
  afterEach(() => {
    for (const element of made.splice(0)) {
      element.remove();
    }
  });

  it("replaces the page's own CSS, leaving a style a library prepended to <head> untouched", () => {
    const page = style(".opened{}", true);
    const library = style(".library{}");
    document.head.append(page);
    // As a library does as it loads, before the page's own.
    document.head.prepend(library);

    pageStyle().textContent = ".updated{}";

    expect({
      page: page.textContent,
      library: library.textContent,
    }).toStrictEqual({ page: ".updated{}", library: ".library{}" });
  });
});
