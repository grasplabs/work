// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { emptyAdminSnapshot } from "../../../deployer/test/snapshots.ts";
import {
  act,
  answeredAdmin,
  FailedError,
  gridRow,
  openAdmin,
  settle,
  summaryOf,
  until,
} from "../../test/app.tsx";

// Ask Grasp in the admin, as staff start it: one of its questions asks it
// at once, as the conversation's first turn, and its answer follows; an
// answer that didn't come is asked again from beside why. Who answers,
// and how, is the Worker's (test/admin-ask.test.ts).

/** What `data` holds under `key`, as the page sent it. */
const fieldOf = (data: unknown, key: string): unknown =>
  typeof data === "object" && data !== null
    ? Reflect.get(data, key)
    : undefined;

/** The questions offered to start from, by their words. */
const questions = (): string[] =>
  [
    ...document.querySelectorAll(
      '[aria-label="Questions to start from"] button'
    ),
  ].map((each) => each.textContent?.trim() ?? "");

/** Presses the first question offered to start from. */
const askFirstQuestion = async (): Promise<string> => {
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
  return question;
};

/** The conversation's turns, each as its words: a question, an answer, or why it didn't come. */
const turns = (): string[] =>
  [
    ...document.querySelectorAll(
      '[aria-label="The conversation"] [data-slot="message-scroller-item"]'
    ),
  ].map(
    (each) =>
      (
        each.querySelector("[role=alert] [data-slot=alert-description]") ??
        each.querySelector("p") ??
        each
      ).textContent?.trim() ?? ""
  );

/** What the page asked Grasp, each time: the conversation it sent. */
const askedOf = (calls: { fn: string; data: unknown }[]): unknown[] =>
  calls
    .filter(({ fn }) => fn === "askGraspFn")
    .map(({ data }) => fieldOf(data, "said"));

const conversation = (): HTMLElement => {
  const log = document.querySelector<HTMLElement>(
    '[aria-label="The conversation"]'
  );
  if (log === null) {
    throw new Error("Nothing was asked yet");
  }
  return log;
};

/** Has the conversation be taller than its view, whose end is then at 1000. */
const tallConversation = (): void => {
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
};

/** Reads back up the conversation, by the wheel. */
const readBack = async (): Promise<void> => {
  await act(async () => {
    // The log goes to its end as it opens and once more a frame later:
    // the person reads back after that.
    const { promise, resolve } = Promise.withResolvers<number>();
    requestAnimationFrame(resolve);
    await promise;
    const log = conversation();
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    log.scrollTop = 40;
    log.dispatchEvent(new Event("scroll"));
  });
  await settle();
};

/** Writes `question` in the box and sends it. */
const askInBox = async (question: string): Promise<void> => {
  await act(() => {
    const box = document.querySelector<HTMLElement>(
      '[aria-label="Your question"]'
    );
    box?.focus();
    box?.append(question);
    box?.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        data: question,
        inputType: "insertText",
      })
    );
  });
  await act(() => {
    document.querySelector("form")?.requestSubmit();
  });
  await settle();
};

describe("Ask Grasp", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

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
    const question = await askFirstQuestion();

    expect({
      offered: question !== "",
      turns: turns(),
      asked: askedOf(page.calls),
    }).toStrictEqual({
      offered: true,
      turns: [question, "None is live yet."],
      asked: [[{ role: "user", text: question }]],
    });
  });

  it("reads the apps companies asked for, and says which organizations are missing from what it reads", async () => {
    const down = gridRow({ id: "down", name: "Down" });
    const page = await openAdmin("/ask", {
      fetchClientGrid: [gridRow(), down],
      fetchClientAdmins: [
        answeredAdmin({
          snapshot: {
            ...emptyAdminSnapshot("Acme"),
            asked: [
              {
                id: "twinfield",
                name: "Twinfield",
                askedAt: "2026-10-09T09:00:00.000Z",
              },
            ],
          },
        }),
        { client: down, state: "unreachable", error: "timeout" },
      ],
      askGraspFn: { text: "One.", truncated: false, refused: null },
    });
    await askFirstQuestion();
    const document = String(
      fieldOf(
        page.calls.find(({ fn }) => fn === "askGraspFn")?.data,
        "document"
      )
    );

    expect({
      asked: document.includes("asked for by acme on 2026-10-09"),
      named: document.includes("Twinfield"),
      missing: document.endsWith(
        "\n\n1 organization did not answer and is not counted above."
      ),
    }).toStrictEqual({ asked: true, named: true, missing: true });
  });

  it("says an answer didn't come, and asks the same question again from beside it", async () => {
    let tries = 0;
    const page = await openAdmin("/ask", {
      fetchClientGrid: [],
      fetchClientAdmins: [],
      askGraspFn: () => {
        tries += 1;
        if (tries === 1) {
          throw new FailedError();
        }
        return { text: "None is live yet.", truncated: false, refused: null };
      },
    });
    const question = await askFirstQuestion();
    const failed = turns();
    const again = [
      ...document.querySelectorAll<HTMLElement>(
        '[aria-label="The conversation"] [role=alert] button'
      ),
    ].find((each) => each.textContent?.trim() === "Ask again");
    await act(() => {
      again?.click();
    });
    await settle();

    expect({
      failed,
      turns: turns(),
      asked: askedOf(page.calls),
    }).toStrictEqual({
      failed: [question, "Grasp didn’t answer. Ask again in a moment."],
      turns: [question, "None is live yet."],
      asked: [
        [{ role: "user", text: question }],
        [{ role: "user", text: question }],
      ],
    });
  });

  it("brings a later question into view when it is asked from further up the conversation", async () => {
    tallConversation();
    await openAdmin("/ask", {
      fetchClientGrid: [],
      fetchClientAdmins: [],
      askGraspFn: {
        text: "None is live yet.",
        truncated: false,
        refused: null,
      },
    });
    await askFirstQuestion();
    await readBack();
    const readingAt = conversation().scrollTop;
    await askInBox("And which one is next?");

    expect(turns().at(-2)).toBe("And which one is next?");
    expect(readingAt).toBe(40);
    await until(() => conversation().scrollTop === 1000);
  });

  it("brings a new question into view when it is asked from further up after an earlier one was asked again", async () => {
    tallConversation();
    await openAdmin("/ask", {
      fetchClientGrid: [],
      fetchClientAdmins: [],
      askGraspFn: {
        text: "None is live yet.",
        truncated: false,
        refused: null,
      },
    });
    const question = await askFirstQuestion();
    await askInBox("And which one is next?");
    // In place of the first answer and all that followed it.
    await act(() => {
      conversation()
        .querySelector<HTMLElement>('[aria-label="Ask again"]')
        ?.click();
    });
    await settle();
    await readBack();
    const readingAt = conversation().scrollTop;
    await askInBox("Which one after that?");

    expect({ readingAt, turns: turns() }).toStrictEqual({
      readingAt: 40,
      turns: [
        question,
        "None is live yet.",
        "Which one after that?",
        "None is live yet.",
      ],
    });
    await until(() => conversation().scrollTop === 1000);
  });

  it("says before anything is asked which organizations it can answer from, naming those it can't read now", async () => {
    const acme = gridRow({ id: "acme", name: "Acme" });
    const globex = gridRow({
      id: "globex",
      name: "Globex",
      hostname: "globex.grasp.test",
    });
    const admins = [
      answeredAdmin({ client: acme }),
      {
        client: globex,
        state: "unreachable" as const,
        error: "timeout" as const,
      },
    ];
    const page = await openAdmin("/ask", {
      fetchClientGrid: [acme, globex],
      fetchClientAdmins: admins,
      fetchClientSummaries: admins.map((admin) => summaryOf(admin)),
    });
    await until(() => questions().length > 0);

    expect(questions()).toContain(
      "Which organizations have the highest estimated AI costs in euros this month?"
    );
    expect(page.main()).toContain(
      "Grasp has admin data for 1 of 2 organizations. Missing data from Globex."
    );
  });
});
