// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { stephen } from "../interview/stage/stephen.ts";
import { answer, choiceOf } from "./reactions.ts";

// What Stephen does at each choice on the setup's card: never the same twice
// in a row, and nothing while someone goes down a list quickly.

/** Each test starts long after the one before, as the time of the last press is kept. */
let now = 0;

const starts = (answers = true) => {
  now += 60_000;
  return vi.spyOn(stephen, "answers").mockReturnValue(answers);
};

const pressOn = (html: string) => {
  document.body.innerHTML = html;
  return choiceOf(document.querySelector("i"));
};

describe("Stephen's answers to what is chosen", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("never gives one answer twice in a row", () => {
    const answers = starts();
    for (let time = 0; time < 12; time += 1) {
      answer("in", now + time * 2000);
    }
    const given = answers.mock.calls.map(([act]) => act);
    expect(given).toHaveLength(12);
    expect(given.filter((act, at) => act === given[at - 1])).toStrictEqual([]);
  });

  it("only looks on while someone goes down a list quickly, but answers a lead", () => {
    const answers = starts();
    answer("out", now);
    answer("out", now + 300);
    answer("in", now + 600);
    answer("lead", now + 900);
    expect(answers).toHaveBeenCalledTimes(2);
  });

  it("keeps the answer for the next choice while he is busy", () => {
    const busy = starts(false);
    answer("chosen", now);
    const meant = busy.mock.calls[0]?.[0];
    busy.mockRestore();
    const answers = starts();
    answer("chosen", now);
    expect(answers).toHaveBeenCalledExactlyOnceWith(meant);
  });

  it.for([
    ['<button role="checkbox" aria-checked="false"><i></i></button>', "in"],
    ['<button role="checkbox" aria-checked="true"><i></i></button>', "out"],
    ['<button role="checkbox" aria-checked="mixed"><i></i></button>', "in"],
    ['<button data-lead aria-pressed="false"><i></i></button>', "lead"],
    ['<button data-lead aria-pressed="true"><i></i></button>', "notLead"],
    ['<button aria-pressed="false"><i></i></button>', "chosen"],
    ["<button><i></i></button>", null],
  ] as const)("reads %s as %s", ([html, choice]) => {
    expect(pressOn(html)).toBe(choice);
  });
});
