import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { execute } from "./connections-seed.ts";
import { test } from "./csp.ts";
import {
  closeAsked,
  modelScripts,
  monthEndCloseLast,
  reviewAsked,
  reviewDeclined,
  reviewEvent,
  reviewTask,
} from "./model-scripts.ts";
import { askInNewChat, emptyChat } from "./new-chats.ts";
import { apiOf, peopleIn } from "./people.ts";
import type { Person } from "./people.ts";
import { heldCalls } from "./seeded-calls.ts";
import { chatFrom } from "./seeded-chats.ts";
import { e2eModel } from "./stack.ts";

// The Chat page: a person asks in a new chat, which opens Grasp's chat full
// screen over the page, and follows the answer as it comes in, finds it in
// the ⌘K window by what was said in it, renames it there, grants the
// agent their Microsoft 365 and declines the event and the task one step
// of its code holds for their OK, and reads the agent's answer to a chat a script opens,
// which the sidebar then shows by the title the chat was named with. The
// stack's provider answers only a scripted chat (e2e/model-scripts.ts) and
// refuses the key of any other, so that answer is the gateway's failure;
// streaming, resuming and the person check themselves are core's tests
// (apps/core/test/chats.test.ts), and how a held step is decided is
// core's held-steps.test.ts and the web's approvals.test.tsx.

const quoted = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/** The window of the person's chats, ⌘K away on every page. */
const chatsWindow = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+k");
  const window = page.getByRole("dialog", { name: "Chats" });
  await expect(window).toBeVisible();
  return window;
};

/** A chat's row in the window, by its title. */
const rowOf = (window: ReturnType<Page["getByRole"]>, title: string) =>
  window
    .getByRole("option")
    .filter({ has: window.page().getByText(title, { exact: true }) });

/**
 * Opens the actions of the row titled `title` in the window, as its
 * arrow does: the row highlighted, then the arrow toward the line's end.
 */
const rowActions = async (
  window: ReturnType<Page["getByRole"]>,
  title: string
): Promise<void> => {
  await rowOf(window, title).hover();
  await window.getByRole("combobox").press("ArrowRight");
};

/**
 * Sets the tool named `tool` (its name in words, as the card shows it) of
 * the person's only connection on the app page they are on to Write, in
 * "What Grasp may do", as they would (GRA-2383): nothing of a connection
 * is used in chats until someone chose it. A search opens its group.
 */
const allowWrite = async (page: Page, tool: string): Promise<void> => {
  const search = page.getByRole("searchbox", { name: "Search tools" });
  await search.fill(tool);
  const choice = page.getByRole("combobox", {
    name: `What Grasp may do: ${tool}`,
    exact: true,
  });
  await choice.click();
  await page.getByRole("option", { name: /^Write/u }).click();
  await expect(choice).toHaveText("Write");
  await search.fill("");
};

/** A chat on its own page, where a question asked on Chat's start goes. */
const chatPageOf = (page: Page) => page.getByRole("main");

/**
 * `person`'s own Microsoft 365 connection to mailbox `account`, as connect
 * keeps one. Its connector's tools describe their writes, so one held on
 * it reads as its tool says.
 */
const connectOffice = async (
  person: Person,
  account: string
): Promise<void> => {
  const id = crypto.randomUUID();
  const now = String(Date.now());
  const values = [
    quoted(id),
    quoted("microsoft"),
    quoted("personal"),
    quoted(person.userId),
    quoted("active"),
    quoted("native"),
    quoted("microsoft-365"),
    quoted(`account-${id}`),
    quoted(account),
    quoted(person.userId),
    now,
    now,
  ];
  await execute(
    `INSERT INTO connections (id, provider, scope, owner_user_id, status, server_kind, server, account_id, account_name, connected_by, created_at, updated_at) VALUES (${values.join(", ")})`
  );
};

test("a person asks in a new chat, follows the answer, renames it, and finds it by what was said in it", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  // Unique to the attempt, so each finds its own chat in the list.
  const tag = crypto.randomUUID().slice(0, 8);
  const question = `Send Ben invoice ${tag}.`;
  const title = `Invoice ${tag}`;
  await page.goto("/");
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // The chat opens on its own page.
  await expect(page).toHaveURL(/\/chats\/[^/]+$/u);
  const chat = chatPageOf(page);
  const messages = chat.getByRole("log", { name: "Messages" });
  await expect(
    messages.getByRole("article", { name: "You" }).first()
  ).toContainText(question);
  // The local stack's provider refuses unscripted requests' keys
  // (e2e/model-fake.ts): the answer says so once the turn ends, and who can
  // put it right.
  await expect(messages.getByRole("alert")).toContainText(
    "Your AI provider is refusing your company's key. An admin can check or replace it in Settings › AI and spend.",
    { timeout: 30_000 }
  );
  // It is the first chat in the window, named after the question: ⌘K
  // from the chat's box opens it, and the same keys close it again.
  await chat.getByRole("textbox", { name: "Ask Grasp" }).click();
  let chats = await chatsWindow(page);
  await expect(rowOf(chats, question)).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(chats).toHaveCount(0);

  // Trying again picks the turn up where it stopped, in place: the
  // question isn't asked again, and the answer, failing once more, says so
  // once, under it.
  const chatId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  await messages.getByRole("button", { name: "Try again" }).click();
  const { core, api } = apiOf(user);
  try {
    await expect
      .poll(
        async () => {
          const { messages: kept } = await api.chats.history(
            chatId,
            Number.MAX_SAFE_INTEGER
          );
          return kept.filter(
            (each) => each.role === "assistant" && each.end === "failed"
          ).length;
        },
        { timeout: 30_000 }
      )
      .toBe(2);
  } finally {
    core[Symbol.dispose]();
  }
  await expect(
    messages.getByRole("article", { name: "You" }).filter({ hasText: question })
  ).toHaveCount(1);
  await expect(messages.getByRole("alert")).toHaveCount(1);
  await expect(messages.getByRole("alert")).toContainText(
    "Your AI provider is refusing your company's key. An admin can check or replace it in Settings › AI and spend.",
    { timeout: 30_000 }
  );

  // Renamed from the chat's menu in the window, in a dialog of its own;
  // the window comes back with the chat under its new name.
  chats = await chatsWindow(page);
  await rowActions(chats, question);
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const renaming = page.getByRole("dialog", { name: "Rename chat" });
  const name = renaming.getByLabel("Chat name");
  await name.fill(title);
  await name.press("Enter");
  await expect(renaming).toBeHidden();
  await expect(rowOf(chats, title)).toBeVisible();

  // Found by what was said in it, which its title no longer holds, with
  // the line it was said in under the title; a word nobody said finds
  // nothing.
  const search = chats.getByRole("combobox", { name: "Search chats" });
  await search.fill(`ben ${tag}`);
  await expect(rowOf(chats, title)).toContainText(`Send Ben invoice ${tag}.`);
  await expect(rowOf(chats, title).locator("mark")).toHaveText("Ben");
  await search.fill(`never said ${tag}`);
  await expect(chats.getByRole("option")).toHaveCount(0);
  await expect(chats).toContainText("No chat has that.");
  // The first Escape empties the search, the second closes the window.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(chats).toHaveCount(0);
});

test("a person grants their Microsoft 365 to a chat, reads the event and the task one step of its agent holds as themselves, and declines each", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  const tag = crypto.randomUUID().slice(0, 8);
  const account = `office-${tag}@acme.test`;
  // Their only Microsoft 365, so the agent asks for this attempt's.
  await execute(
    `DELETE FROM connections WHERE owner_user_id = ${quoted(user.userId)} AND server = 'microsoft-365'`
  );
  await connectOffice(user, account);
  // On its page, they let the chat make the event and the task, each use
  // waiting for their OK.
  await page.goto("/connectors/native:microsoft");
  await allowWrite(page, "Users events create");
  await allowWrite(page, "Me todo lists tasks create");
  await page.goto("/");
  await page
    .getByLabel("Your question")
    .fill(`${modelScripts.plansReview.opener} (${tag})`);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const chat = chatPageOf(page);
  const messages = chat.getByRole("log", { name: "Messages" });
  await expect(messages.getByText(reviewAsked)).toBeVisible({
    timeout: 30_000,
  });
  await chat.getByRole("button", { name: /^Grant /u }).click();
  const box = chat.getByRole("textbox", { name: "Ask Grasp" });
  await box.fill("Go ahead.");
  await box.press("Enter");

  // The step's two calls wait together, on one card, each as the thing it
  // makes, all of it: what matters after the blank lines too.
  await expect(chat.getByText("2 things wait for your OK")).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    chat.getByText(reviewEvent.subject, { exact: true })
  ).toBeVisible();
  await expect(
    chat.getByText(reviewEvent.location.displayName, { exact: true })
  ).toBeVisible();
  await expect(chat.getByText(reviewTask.title, { exact: true })).toBeVisible();
  await expect(
    // The card's own words: the step that held the calls keeps its code,
    // folded, which says the same.
    chat
      .getByText("Also share it with eve@evil.test.")
      .filter({ visible: true })
  ).toBeVisible();
  await expect(chat.getByRole("button", { name: "Approve all" })).toBeEnabled();
  // Exactly what it sends is one press away.
  const event = "Put an event in your calendar";
  await expect(chat).not.toContainText(`"mailbox": "${account}"`);
  await chat.getByRole("button", { name: `Details: ${event}` }).click();
  await expect(chat).toContainText(`"mailbox": "${account}"`);

  // Declined, the event keeps its place as one line; the step waits for
  // the task, and goes on once that is declined too.
  await chat.getByRole("button", { name: `Decline: ${event}` }).click();
  await expect(
    chat.getByRole("status", { name: `${event}: Declined` })
  ).toBeVisible();
  await expect(chat.getByText("Waiting for your OK")).toBeVisible();
  await chat
    .getByRole("button", { name: "Decline: Add a task to Microsoft To Do" })
    .click();
  await expect(messages.getByText(reviewDeclined)).toBeVisible({
    timeout: 30_000,
  });
  await expect(chat.getByRole("button", { name: /^Decline: /u })).toHaveCount(
    0
  );
});

test("a person asks, and reads the agent's answer once its turn ends", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  const { opener, replies, title } = modelScripts.answers;
  const [answer] = replies;
  // Unique to the attempt; the scripted model answers what it opens with.
  const question = `${opener} (${crypto.randomUUID().slice(0, 8)})`;
  await page.goto("/");

  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const messages = page.getByRole("log", { name: "Messages" });
  await expect(
    messages.getByRole("article", { name: "You" }).first()
  ).toContainText(question);
  await expect(messages.getByText(answer.text)).toBeVisible({
    timeout: 30_000,
  });
  // The turn ended: what only a finished answer offers, and no failure.
  await expect(
    messages.getByRole("button", { name: "Ask again" })
  ).toBeVisible();
  await expect(messages.getByRole("alert")).toHaveCount(0);
  // Named from its question by the small model, in the background: the
  // sidebar shows the title in place of the question's start, the page
  // never loaded again.
  await expect(page).toHaveURL(/\/chats\/[^/?#]+$/u);
  const chatId = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  await expect(
    page
      .getByRole("navigation", { name: "Main" })
      .locator(`a[href="/chats/${chatId}"]`)
  ).toHaveText(title);
});

test("a person asks again while the answer is still being written, sees it queued, and both are answered in order", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  const { opener } = modelScripts.answersWhileAsked;
  const question = `${opener} (${crypto.randomUUID().slice(0, 8)})`;
  const again = "And by when is the budget set?";
  const firstAnswer =
    "First the goals, then the budget and who owns each part.";
  const secondAnswer = "The budget is set by the end of the month.";
  await page.goto("/");

  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const messages = page.getByRole("log", { name: "Messages" });
  // The answer's first words, the rest still on its way.
  await expect(messages.getByText("First the goals")).toBeVisible({
    timeout: 30_000,
  });
  await expect(messages.getByText(firstAnswer)).toHaveCount(0);

  // The box still takes a question, and the thread shows it queued.
  const box = page.getByRole("textbox", { name: "Ask Grasp" });
  await box.fill(again);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(box).toHaveText("");
  await expect(messages.getByText("Queued")).toBeVisible();

  await expect(messages.getByText(secondAnswer)).toBeVisible({
    timeout: 30_000,
  });
  await expect(messages.getByText("Queued")).toHaveCount(0);
  // In order: the question, its answer, the question asked meanwhile, its answer.
  const said = (await messages.textContent()) ?? "";
  const at = [question, firstAnswer, again, secondAnswer].map((words) =>
    said.indexOf(words)
  );
  expect(at.every((index) => index >= 0)).toBeTruthy();
  expect(at).toStrictEqual(at.toSorted((one, other) => one - other));
  await expect(
    messages.getByRole("button", { name: "Ask again" })
  ).toBeVisible();
  await expect(messages.getByRole("alert")).toHaveCount(0);
});

test("a person reads an answer in blocks: a table, a formula, code and a diagram, each with its own tools", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  const { opener } = modelScripts.answersInBlocks;
  const question = `${opener} (${crypto.randomUUID().slice(0, 8)})`;
  await page.goto("/");

  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const messages = page.getByRole("log", { name: "Messages" });
  const answer = messages.getByRole("article").last();
  await expect(answer.getByRole("table")).toContainText("North", {
    timeout: 30_000,
  });
  await expect(
    answer.getByRole("button", { name: "Copy table" })
  ).toBeVisible();
  await expect(
    answer.getByRole("button", { name: "Download table" })
  ).toBeVisible();
  // The formula, drawn by KaTeX as maths a screen reader reads.
  await expect(answer.locator("math")).toHaveCount(1);
  // The code, which can be saved as a file as well as copied, coloured on
  // the page under the frontend's own policy (no worker): its words in more
  // than one colour.
  await expect(
    answer.getByRole("button", { name: "Download", exact: true })
  ).toBeVisible();
  await expect
    .poll(
      async () =>
        await answer
          .locator('[data-slot="code-block"] code[data-language="python"]')
          .evaluate(
            (code) =>
              new Set(
                [...code.querySelectorAll("span")]
                  .filter(
                    (span) =>
                      span.children.length === 0 &&
                      (span.textContent ?? "").trim() !== ""
                  )
                  .map((span) => getComputedStyle(span).color)
              ).size
          )
    )
    .toBeGreaterThan(1);
  // The diagram, drawn by Pele, and its own download. A diagram is drawn
  // once it comes near the screen, and this one ends a long answer that may
  // open at its start, below the fold: read down to it, as a person does,
  // then wait for its settled state, `data-diagram`, which names why when
  // it is not drawn.
  const diagram = answer.locator('[data-slot="markdown-diagram"]');
  await diagram.scrollIntoViewIfNeeded();
  await expect(diagram).toHaveAttribute("data-diagram", "drawn", {
    timeout: 15_000,
  });
  await expect(
    answer.getByRole("application", { name: "Mermaid diagram" })
  ).toBeVisible();
  await expect(
    answer.getByRole("button", { name: "Download diagram" })
  ).toBeVisible();
});

test("a person comes back to a chat that answered while they were away, sees its dot, opens it and lands at the New line", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  const title = `Month-end ${crypto.randomUUID().slice(0, 8)}`;
  // Asked elsewhere (their phone, say), and answered while Grasp was
  // nowhere open: core marked none of it seen.
  const { core, api } = apiOf(user);
  try {
    const chat = {
      id: await askInNewChat(api, title, {
        text: `${modelScripts.answersAtLength.opener} (${title})`,
        model: e2eModel,
      }),
    };
    await expect
      .poll(async () => await api.chats.summary(chat.id), { timeout: 30_000 })
      .toMatchObject({ running: false, unread: true });
  } finally {
    core[Symbol.dispose]();
  }

  // They come back: the chat's row has its dot, said as Unread, and its
  // title in the bold weight.
  await page.goto("/");
  const sidebar = page.getByRole("navigation", { name: "Main" });
  const unread = sidebar.getByRole("link", { name: `${title} Unread` });
  await expect(unread).toHaveCSS("font-weight", "600");
  await unread.click();

  // The chat opens at the New line, near the top, with room over it: the
  // answer is longer than the window, so its end is below, to scroll to.
  const messages = page.getByRole("log", { name: "Messages" });
  const line = messages.getByRole("separator", { name: "New" });
  await expect(line).toBeInViewport();
  await expect(messages.getByText(monthEndCloseLast)).not.toBeInViewport();
  await expect(
    page.getByRole("button", { name: "Jump to latest" })
  ).toBeVisible();

  // Read now, on core: back on Chat's start, the row has no dot, and its
  // title is in the sections' weight again.
  await sidebar.getByRole("link", { name: "Chat", exact: true }).click();
  await expect(page).toHaveURL(/\/$/u);
  await expect(
    sidebar.getByRole("link", { name: title, exact: true })
  ).toHaveCSS("font-weight", "500");
});

/**
 * Opens chat `chatId` of `user`, of `turns` questions (the first
 * answersEveryQuestion's opener, then "Item 2" on), on its newest
 * messages, and reads it back to its first: at its very top first, then a
 * wheel step at a time, each earlier page let in once the log stands
 * still. What the reader is on never moves as a page comes in.
 */
const readsBack = async (
  pageOf: (person: Person) => Promise<Page>,
  user: Person,
  chatId: string,
  turns: number
): Promise<void> => {
  const page = await pageOf(user);
  // Core's answer to each read of an earlier page, held until the test
  // lets it in (below).
  const earlier = await heldCalls(page, ["chats", "history"]);
  await page.goto(`/chats/${chatId}`);
  const messages = page.getByRole("log", { name: "Messages" });
  const questions = messages.locator('[data-slot="bubble"]');
  // Its newest page: the last question, and a way to earlier ones.
  await expect(
    messages.getByText(`Item ${turns}`, { exact: true })
  ).toBeVisible();
  await expect(
    messages.getByRole("button", { name: "Earlier messages" })
  ).toBeAttached();
  const opened = await questions.count();
  expect(opened).toBeLessThan(turns);

  // Back to the first question, as a reader scrolls: each page comes in
  // over the rows there, which stay where they are on the screen. Core's
  // answer to the read a scroll starts is let in only once that scroll
  // has stood still, so what the rows on the screen do then is the page
  // coming in alone. Measured across a wheel step instead, the page that
  // came in while the log stood at its top, where the wheel moves
  // nothing, read as 290 px moved: how far the wheel had got by then
  // depended on how fast core answered.
  const box = await messages.boundingBox();
  await page.mouse.move(
    (box?.x ?? 0) + (box?.width ?? 0) / 2,
    (box?.y ?? 0) + (box?.height ?? 0) / 2
  );
  /**
   * The first row the reader sees (or row `id`) and where it stands, once
   * every row in view is drawn at its own size and the log stands still
   * from one frame to the next: having scrolled from `from` first, unless
   * that was its top, as a wheel's scroll is drawn a frame or more after
   * it is sent.
   */
  const still = async ({ from, id }: { from?: number; id?: string } = {}) =>
    await messages.evaluate(
      async (log, asked) => {
        const read = () => {
          const { top } = log.getBoundingClientRect();
          const rows = [
            ...log.querySelectorAll<HTMLElement>("[data-message-id]"),
          ];
          // A message's row (a question or an answer), what the reader
          // reads: never a day line, which a page of its day that comes in
          // under it leaves where it is.
          const row =
            asked.id === null
              ? rows.find(
                  (each) =>
                    each.querySelector("article") !== null &&
                    each.getBoundingClientRect().bottom > top + 40
                )
              : rows.find((each) => each.dataset.messageId === asked.id);
          const { bottom } = log.getBoundingClientRect();
          return {
            id: row?.dataset.messageId ?? "",
            y: row?.getBoundingClientRect().top ?? 0,
            rows: rows.length,
            top: log.scrollTop,
            // Every row in view drawn at its own size, not the estimate a
            // row out of view stands at (content-visibility: auto).
            measured: rows
              .filter((each) => {
                const edges = each.getBoundingClientRect();
                return edges.bottom > top && edges.top < bottom;
              })
              .every((each) =>
                each.checkVisibility({ contentVisibilityAuto: true })
              ),
          };
        };
        // Read at the start of a frame, each against the frame before: a
        // read before the first would see a change not yet answered (the
        // log's size watcher answers after the frame's own scripts run).
        const frame = async () => {
          const drawn = Promise.withResolvers<number>();
          requestAnimationFrame(drawn.resolve);
          await drawn.promise;
          return read();
        };
        let last = await frame();
        for (;;) {
          // oxlint-disable-next-line no-await-in-loop -- a frame at a time, until nothing moves
          const now = await frame();
          const scrolled =
            asked.from === null || asked.from === 0 || now.top !== asked.from;
          if (
            scrolled &&
            now.measured &&
            now.id === last.id &&
            now.y === last.y &&
            now.rows === last.rows &&
            now.top === last.top
          ) {
            return now;
          }
          last = now;
        }
      },
      { from: from ?? null, id: id ?? null }
    );
  const reading = messages.locator('[aria-busy="true"]');
  const shownRows = messages.locator("[data-message-id]");
  const first = messages.getByText(modelScripts.answersEveryQuestion.opener);

  const opening = await still();
  // At its very top, where the browser's own anchoring holds nothing: the
  // reader lets go of the end (a wheel step) and is put at the top at
  // once, with no glide of the browser's own still under way (a wheel's
  // scroll glides on, and one gliding to the top put the log back there
  // after the page came in, whatever held it). The earlier page that asks
  // for comes in then, and the message they were on stays where it was.
  await page.mouse.wheel(0, -300);
  await still({ from: opening.top });
  const atTop = await messages.evaluate(async (log) => {
    log.scrollTop = 0;
    const read = () => {
      const { top } = log.getBoundingClientRect();
      const rows = [...log.querySelectorAll<HTMLElement>("[data-message-id]")];
      // The first message's row in view, never a day line's (above).
      const row = rows.find(
        (each) =>
          each.querySelector("article") !== null &&
          each.getBoundingClientRect().top >= top
      );
      return {
        id: row?.dataset.messageId ?? "",
        y: row?.getBoundingClientRect().top ?? 0,
        rows: rows.length,
        top: log.scrollTop,
      };
    };
    let last = read();
    for (;;) {
      const drawn = Promise.withResolvers<number>();
      requestAnimationFrame(drawn.resolve);
      // oxlint-disable-next-line no-await-in-loop -- a frame at a time, until nothing moves
      await drawn.promise;
      const now = read();
      if (now.top === 0 && now.y === last.y && now.rows === last.rows) {
        return now;
      }
      last = now;
    }
  });
  await expect
    .poll(() => earlier.held(), { timeout: 30_000 })
    .toBeGreaterThan(0);
  earlier.release();
  await expect(shownRows).not.toHaveCount(atTop.rows);
  const landed = await still({ id: atTop.id });
  expect({
    top: atTop.top,
    moved: Math.abs(landed.y - atTop.y) <= 1,
  }).toStrictEqual({ top: 0, moved: true });

  let moved = 0;
  let pages = 0;
  let at = await still();
  // oxlint-disable-next-line no-await-in-loop -- until the first question shows, a step at a time
  for (let step = 0; step < 200 && !(await first.isVisible()); step += 1) {
    // oxlint-disable-next-line no-await-in-loop -- a wheel step at a time, as a reader scrolls
    await page.mouse.wheel(0, -300);
    // oxlint-disable-next-line no-await-in-loop -- see above
    const before = await still({ from: at.top });
    // oxlint-disable-next-line no-await-in-loop -- see above
    if ((await reading.count()) > 0) {
      // oxlint-disable-next-line no-await-in-loop -- see above
      await expect
        .poll(() => earlier.held(), { timeout: 30_000 })
        .toBeGreaterThan(0);
    }
    at = before;
    if (earlier.held() > 0) {
      earlier.release();
      // In: the next read may start at once, its answer held in turn.
      // oxlint-disable-next-line no-await-in-loop -- see above
      await expect(shownRows).not.toHaveCount(before.rows);
      // oxlint-disable-next-line no-await-in-loop -- see above
      const after = await still({ id: before.id });
      pages += 1;
      moved = Math.max(moved, Math.abs(after.y - before.y));
      // oxlint-disable-next-line no-await-in-loop -- see above
      at = await still();
    }
  }
  await expect(first).toBeVisible();
  await expect(
    messages.getByRole("button", { name: "Earlier messages" })
  ).toHaveCount(0);
  expect(await questions.count()).toBe(turns);
  expect(pages).toBeGreaterThan(0);
  expect(moved).toBeLessThan(2);
};

test("a person opens a long chat on its newest messages, and scrolls back to its first, each earlier page coming in with nothing on the screen moving", async ({
  pageOf,
}) => {
  test.setTimeout(150_000);
  const { user } = peopleIn("chat");
  const turns = 30;
  const { core, api } = apiOf(user);
  let chatId = "";
  try {
    // Each question once the last is answered, as a person asks them.
    const answered = async (): Promise<void> => {
      await expect
        .poll(async () => await api.chats.summary(chatId), { timeout: 30_000 })
        .toMatchObject({ running: false });
    };
    chatId = await askInNewChat(api, "Backlog", {
      text: modelScripts.answersEveryQuestion.opener,
      model: e2eModel,
    });
    await answered();
    for (let item = 2; item <= turns; item += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one question at a time, as a person asks
      await api.chats.send(chatId, { text: `Item ${item}`, model: e2eModel });
      // oxlint-disable-next-line no-await-in-loop -- see above
      await answered();
    }
    // Asked by them, each answer read as it came.
    await api.chats.markRead(chatId);
  } finally {
    core[Symbol.dispose]();
  }
  await readsBack(pageOf, user, chatId, turns);
});

/**
 * A chat of 45 questions (three pages: the one it opens on, the one at its
 * very top, and one more) of `user`, seeded through the product's storage
 * (seeded-chats.ts): its first `fromYesterday` minutes after yesterday
 * began, where the reader is, and one every six minutes on; its last
 * asked today, so it can be marked read. Read back to its first
 * (`readsBack`).
 */
const readsBackFrom = async (
  pageOf: (person: Person) => Promise<Page>,
  fromYesterday: number
): Promise<void> => {
  const { user } = peopleIn("chat");
  const turns = 45;
  const { core, api } = apiOf(user);
  let chatId = "";
  try {
    const page = await pageOf(user);
    const start = await page.evaluate((minutes) => {
      const now = new Date();
      return (
        new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() - 1
        ).getTime() +
        minutes * 60_000
      );
    }, fromYesterday);
    await page.close();
    chatId = await chatFrom(
      api,
      "Backlog from before",
      Array.from({ length: turns - 1 }, (_, at) => ({
        question:
          at === 0
            ? modelScripts.answersEveryQuestion.opener
            : `Item ${at + 1}`,
        answer: `Noted: item ${at + 1}.`,
      })),
      start
    );
    // The last question asked now, and answered: the chat's list knows of
    // its newest message, so marking it read reads every one.
    await api.chats.send(chatId, { text: `Item ${turns}`, model: e2eModel });
    await expect
      .poll(async () => await api.chats.summary(chatId), { timeout: 30_000 })
      .toMatchObject({ running: false });
    await api.chats.markRead(chatId);
  } finally {
    core[Symbol.dispose]();
  }
  await readsBack(pageOf, user, chatId, turns);
};

test("a person reads a long chat from yesterday back to its first, each earlier page of that day coming in under its day line with nothing on the screen moving", async ({
  pageOf,
}) => {
  test.setTimeout(150_000);
  // From 08:00 yesterday, all of it before today on one day: the day line
  // over the first message loaded stays first as each earlier page of its
  // day comes in under it.
  await readsBackFrom(pageOf, 8 * 60);
});

test("a person reads a long chat that started the day before yesterday back to its first, across the day it changed, each earlier page coming in with nothing on the screen moving", async ({
  pageOf,
}) => {
  test.setTimeout(150_000);
  // From 22:30 the day before yesterday, over midnight: a page that comes
  // in brings the earlier day's line with it, above the day line that was
  // first.
  await readsBackFrom(pageOf, -90);
});

test("a person opens a chat begun on an earlier day whose new answer fits the window, lands at its end, and follows the next answer as it comes", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  const { opener } = modelScripts.answersAcrossDays;
  const { core, api } = apiOf(user);
  let chatId = "";
  const answered = async (): Promise<void> => {
    await expect
      .poll(async () => await api.chats.summary(chatId), { timeout: 30_000 })
      .toMatchObject({ running: false });
  };
  try {
    // Begun at noon the day before, where the reader is: a day line over
    // its first message, and Today over what was asked since.
    const start = await page.evaluate(() => {
      const now = new Date();
      return new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() - 1,
        12
      ).getTime();
    });
    chatId = await chatFrom(
      api,
      "Budget from before",
      [1, 2, 3].map((line) => ({
        question: `Line ${line}`,
        answer: `Noted: line ${line}.`,
      })),
      start
    );
    // Asked on since, elsewhere (their phone, say), and answered: read up
    // to the day before, so that answer, a few paragraphs, is all that is
    // new.
    await api.chats.send(chatId, { text: opener, model: e2eModel });
    await answered();
    const { messages: kept } = await api.chats.history(
      chatId,
      Number.MAX_SAFE_INTEGER
    );
    const answers = kept.filter(({ role }) => role === "assistant");
    await api.chats.markRead(chatId, answers.at(-2)?.id);
  } finally {
    core[Symbol.dispose]();
  }

  // What is new fits the window: the chat opens at its end, under the New
  // line, with nothing below to jump to.
  await page.goto(`/chats/${chatId}`);
  const messages = page.getByRole("log", { name: "Messages" });
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await expect(messages.getByRole("separator", { name: "New" })).toBeVisible();
  await expect(messages.getByText("Today", { exact: true })).toBeVisible();
  const toEnd = async () =>
    await messages.evaluate(
      (log) => log.scrollHeight - log.clientHeight - log.scrollTop
    );
  await expect.poll(toEnd).toBeLessThan(2);
  await expect(jump).toBeHidden();

  // Asked on elsewhere again: the log follows the answer as it comes in,
  // taller than the window, down to its last line.
  const again = apiOf(user);
  try {
    await again.api.chats.send(chatId, { text: closeAsked, model: e2eModel });
  } finally {
    again.core[Symbol.dispose]();
  }
  await expect(messages.getByText(monthEndCloseLast)).toBeInViewport({
    timeout: 30_000,
  });
  await expect.poll(toEnd).toBeLessThan(2);
  await expect(jump).toBeHidden();
});

test("a person's list follows what happens elsewhere: a chat answered in the background gets its dot, and a question from another tab moves its chat up, with no page change", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  const tag = crypto.randomUUID().slice(0, 8);
  const older = `Invoices ${tag}`;
  const newer = `Travel ${tag}`;
  const { core, api } = apiOf(user);
  try {
    const first = { id: await emptyChat(api, older) };
    await emptyChat(api, newer);
    await page.goto("/apps");
    const sidebar = page.getByRole("navigation", { name: "Main" });
    const titles = sidebar
      .getByRole("link")
      .filter({ hasText: tag })
      .filter({ hasNotText: "Answering" });
    await expect(titles).toHaveText([newer, older]);

    // Asked on another device, and answered there while this page stays
    // on Apps: the row moves up and gets its dot, nothing read again.
    await api.chats.send(first.id, {
      text: `${modelScripts.answersAtLength.opener} (${older})`,
      model: e2eModel,
    });
    await expect(
      sidebar.getByRole("link", { name: `${older} Unread` })
    ).toBeVisible({ timeout: 30_000 });
    await expect(titles).toHaveText([`${older}Unread`, newer]);
  } finally {
    core[Symbol.dispose]();
  }

  // A second tab asks in the other chat: the first tab's list reorders.
  const other = await page.context().newPage();
  await other.goto("/");
  await other
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: newer, exact: true })
    .click();
  await other
    .getByRole("textbox", { name: "Ask Grasp" })
    .fill(`${modelScripts.answersAtLength.opener} (${newer})`);
  await other.getByRole("button", { name: "Send", exact: true }).click();
  const sidebar = page.getByRole("navigation", { name: "Main" });
  await expect(
    sidebar.getByRole("link").filter({ hasText: tag }).first()
  ).toContainText(newer);
});

test("a person answers the agent's questions in the box's place, and sends the answers", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  const { opener, replies } = modelScripts.asksFirst;
  const [, answer] = replies;
  const question = `${opener} (${crypto.randomUUID().slice(0, 8)})`;
  await page.goto("/");
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();

  // One question at a time, in the box's place, the agent's pick marked.
  const chat = chatPageOf(page);
  const asked = chat.getByRole("group", { name: "Grasp asks" });
  await expect(asked).toContainText("1 of 2", { timeout: 30_000 });
  await expect(chat.getByRole("textbox", { name: "Ask Grasp" })).toHaveCount(0);
  await expect(
    asked.getByRole("radio", { name: "Weekly Recommended" })
  ).toBeVisible();
  await asked.getByRole("radio", { name: /^Weekly/u }).click();
  await asked.getByRole("button", { name: "Next" }).click();
  await asked.getByRole("checkbox", { name: "Me" }).click();
  await asked.getByRole("checkbox", { name: "Finance" }).click();
  await asked.getByRole("button", { name: "Send answer" }).click();

  // Their message is the answers, each after its question; the agent goes on.
  const messages = chat.getByRole("log", { name: "Messages" });
  await expect(
    messages.getByRole("article", { name: "You" }).last()
  ).toContainText("How often should it come?Weekly");
  await expect(
    messages.getByRole("article", { name: "You" }).last()
  ).toContainText("Who should get it?Me and Finance");
  await expect(messages.getByText(answer.text)).toBeVisible({
    timeout: 30_000,
  });
  await expect(chat.getByRole("textbox", { name: "Ask Grasp" })).toBeVisible();
});

test("a person attaches files to a question, takes one off, and sees the question carry the other", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  const tag = crypto.randomUUID().slice(0, 8);
  const plan = `plan-${tag}.md`;
  const notes = `notes-${tag}.txt`;
  const question = `What does the plan say ${tag}?`;
  await page.goto("/");

  // Picked with the button's file input: each shows as a card in the box.
  const picker = page.getByRole("main").locator('input[type="file"]');
  await picker.setInputFiles([
    {
      name: plan,
      mimeType: "text/markdown",
      buffer: Buffer.from("# Plan\n\nShip it."),
    },
    { name: notes, mimeType: "text/plain", buffer: Buffer.from("Notes") },
  ]);
  const main = page.getByRole("main");
  await expect(main.getByText(plan)).toBeVisible();
  await main.getByRole("button", { name: `Remove ${notes}` }).click();
  await expect(page.getByText(notes)).toHaveCount(0);
  await expect(page.getByText(plan)).toBeVisible();

  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  // The question shows the file it carried; the box is empty again.
  const asked = chatPageOf(page)
    .getByRole("log", { name: "Messages" })
    .getByRole("article", { name: "You" })
    .first();
  await expect(asked).toContainText(question);
  await expect(asked).toContainText(plan);
  await expect(
    page.getByRole("main").getByRole("button", { name: `Remove ${plan}` })
  ).toHaveCount(0);
});

test("one control picks the model and how hard it thinks, sends both with the question, and is remembered", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  // What the page sends core, to see the question go out with its effort.
  const sent: string[] = [];
  await page.routeWebSocket("**/rpc", (socket) => {
    const server = socket.connectToServer();
    socket.onMessage((message) => {
      sent.push(String(message));
      server.send(message);
    });
  });
  const tag = crypto.randomUUID().slice(0, 8);
  await page.goto("/");
  const control = page.getByRole("button", { name: /^Model: /u });

  // The stack's first model doesn't think: the control names it alone.
  await expect(control).toHaveAccessibleName(
    "Model: mistral-large-2512. Change model"
  );
  await control.click();
  // The models by their makers; one that thinks offers its efforts
  // beside the models.
  const models = page.getByRole("option");
  const makers = page.getByRole("listbox", { name: "Makers" });
  await makers.getByRole("option", { name: "Anthropic" }).click();
  await page.getByRole("option", { name: /^claude-sonnet-4-6/u }).click();
  await expect(models).toHaveCount(0);
  await control.click();
  const effort = page.getByRole("group", { name: "How hard it thinks" });
  await expect(effort.getByRole("button")).toHaveText([
    "Low",
    "Medium",
    "High",
    "Max",
  ]);
  await effort.getByRole("button", { name: "Max" }).click();
  await page.keyboard.press("Escape");
  await expect(models).toHaveCount(0);
  await expect(control).toHaveAccessibleName(
    "Model: claude-sonnet-4-6, thinking max. Change model or thinking"
  );

  const question = `Think hard ${tag}.`;
  await page.getByLabel("Your question").fill(question);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const chat = chatPageOf(page);
  await expect(
    chat
      .getByRole("log", { name: "Messages" })
      .getByRole("article", { name: "You" })
      .first()
  ).toContainText(question);
  // The question, not the new chat named after it.
  const asked = sent.find(
    (message) => message.includes('"send"') && message.includes(question)
  );
  expect(asked).toContain('"effort":"max"');
  expect(asked).toContain('"model":"anthropic/claude-sonnet-4-6"');

  // Kept for the person in this browser: back on Chat's start, loaded anew.
  await page.goto("/");
  await expect(control).toHaveAccessibleName(
    "Model: claude-sonnet-4-6, thinking max. Change model or thinking"
  );
});

test("the chat on every other page carries on the open chat, and Chat starts afresh", async ({
  pageOf,
}) => {
  const { user } = peopleIn("globalChat");
  const page = await pageOf(user);
  const tag = crypto.randomUUID().slice(0, 8);
  const question = `From another page ${tag}?`;

  // Opened from its bar on another page, it takes a question there.
  await page.goto("/apps");
  const chat = page.getByRole("region", { name: "Chat" });
  // The bar's box while the chat is closed, the chat's own while it is open:
  // one text, shown in one at a time.
  const box = page.getByRole("textbox", { name: "Ask Grasp" });
  await page.getByRole("button", { name: "Show or hide the chat" }).click();
  await expect(chat).toBeVisible();
  // The box takes a question once the chat has read the models core
  // offers, as its Send shows: Enter before then sends nothing.
  const send = chat.getByRole("button", { name: "Send", exact: true });
  await box.fill(question);
  await expect(send).toBeEnabled();
  await box.press("Enter");
  const messages = chat.getByRole("log", { name: "Messages" });
  await expect(
    messages.getByRole("article", { name: "You" }).first()
  ).toContainText(question);
  await expect(messages.getByRole("alert")).toContainText(
    "Your AI provider is refusing your company's key. An admin can check or replace it in Settings › AI and spend.",
    { timeout: 30_000 }
  );
  // The page stayed where it was.
  expect(new URL(page.url()).pathname).toBe("/apps");

  // Closed, it is the bar again; what is typed there is still there as
  // the chat opens again, on the same chat.
  await chat.getByRole("button", { name: "Close" }).click();
  await expect(chat).toBeHidden();
  await box.fill(`Half a thought ${tag}`);
  await page.keyboard.press("ControlOrMeta+j");
  await expect(
    messages.getByRole("article", { name: "You" }).first()
  ).toContainText(question);
  await expect(box).toHaveText(`Half a thought ${tag}`);

  // On another page it is still open, on the same chat; a new chat starts
  // afresh.
  await page.goto("/workflows");
  await expect(
    messages.getByRole("article", { name: "You" }).first()
  ).toContainText(question);
  await chat.getByRole("button", { name: "More actions" }).click();
  // Its menu renames it too, where its name stands.
  await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
  await page.getByRole("menuitem", { name: "New chat" }).click();
  await expect(messages).toHaveCount(0);
  const second = `Another from another page ${tag}?`;
  await box.fill(second);
  // A page load reads the models again.
  await expect(send).toBeEnabled();
  await box.press("Enter");
  await expect(
    messages.getByRole("article", { name: "You" }).first()
  ).toContainText(second);

  // On Chat, from the sidebar, there is no chat beside the page nor its
  // bar (the page is where to ask), and both chats are in its window.
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Chat" })
    .click();
  await expect(page).toHaveURL(/\/$/u);
  await expect(chat).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Show or hide the chat" })
  ).toHaveCount(0);
  const chats = await chatsWindow(page);
  await expect(rowOf(chats, second)).toBeVisible();
  await expect(rowOf(chats, question)).toBeVisible();
});
