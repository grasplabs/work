// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import { act, openAdmin, settle, until } from "../../test/app.tsx";

// Ask Grasp in the admin, as staff start it: one of its questions asks it
// at once, as the conversation's first turn, and its answer follows. Who
// answers, and how, is the Worker's (test/admin-ask.test.ts).

/** What `data` holds under `key`, as the page sent it. */
const fieldOf = (data: unknown, key: string): unknown =>
  typeof data === "object" && data !== null
    ? Reflect.get(data, key)
    : undefined;

/** The questions offered to start from, by their words. */
const questions = (): string[] =>
  [
    ...document.querySelectorAll(
      '[aria-label="Questions to start from"] [data-slot="item-title"]'
    ),
  ].map((each) => each.textContent?.trim() ?? "");

describe("Ask Grasp", () => {
  it("asks one of its questions at once as the conversation's first turn, and shows the answer after it", async () => {
    const page = await openAdmin("/ask", {
      fetchClientGrid: [],
      fetchClientAdmins: [],
      askGraspFn: {
        text: "None is live yet.",
        truncated: false,
        refused: null,
      },
    });
    await until(() => questions().length > 0);
    const [question = ""] = questions();
    await act(() => {
      document
        .querySelector<HTMLElement>(
          '[aria-label="Questions to start from"] button'
        )
        ?.click();
    });
    await settle();
    const turns = [
      ...document.querySelectorAll('[aria-label="The conversation"] > li'),
    ].map((each) => each.textContent?.trim());

    expect({
      offered: question !== "",
      turns,
      asked: page.calls
        .filter(({ fn }) => fn === "askGraspFn")
        .map(({ data }) => fieldOf(data, "said")),
    }).toStrictEqual({
      offered: true,
      turns: [question, "None is live yet."],
      asked: [[{ role: "user", text: question }]],
    });
  });
});
