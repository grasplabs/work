import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { execute } from "./connections-seed.ts";
import { test } from "./csp.ts";
import {
  closeAsked,
  modelScripts,
  monthEndCloseFirst,
  monthEndCloseLast,
  reviewAsked,
  reviewDeclined,
  reviewEvent,
  reviewTask,
} from "./model-scripts.ts";
import { askInNewChat } from "./new-chats.ts";
import { apiOf, peopleIn } from "./people.ts";
import type { Person } from "./people.ts";
import { heldCalls } from "./seeded-calls.ts";
import { chatFrom } from "./seeded-chats.ts";
import { resizeSideChat } from "./side-chat.ts";
import { e2eModel } from "./stack.ts";

// The Chat page: a person asks in a new chat, which opens Grasp's chat full
// screen over the page, and follows the answer as it comes in, finds it in
// the ⌘K window by what was said in it, renames it there, grants the
// agent their Microsoft 365 and declines the event and then the task its
// code holds for their OK, one at a time; and what only a browser shows: an
// answer's blocks drawn under the page's own policy, a long chat read back
// with nothing moving, an unread chat taller than the window opening at
// its end, the log following an answer as it comes, and the chat
// beside every other page. The stack's provider answers only a
// scripted chat (e2e/model-scripts.ts) and refuses the key of any other,
// so that answer is the gateway's failure; streaming, queueing, titles,
// the list's pushes, the agent's questions and files are core's tests
// (apps/core/test/chats.test.ts, chat-queued, chat-titles,
// chat-list-watch, agent-questions, chat-files), and how the page draws
// and sends them is the web's (apps/web/src/chat/**/*.test.tsx). How a held
// step is decided is core's held-steps.test.ts and the web's
// chat/approvals/approvals.test.tsx.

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

/** Opens one of an app's services in its Settings and allows one of its tools, with confirmation in chat. */
const allowWrite = async (
  page: Page,
  service: string,
  tool: string
): Promise<void> => {
  await page
    .getByRole("button", { name: new RegExp(`^${service} \\d+ tools?$`, "u") })
    .click();
  const choice = page.getByRole("switch", {
    name: `Allow ${tool}`,
    exact: true,
  });
  await expect(choice).not.toBeChecked();
  await choice.click();
  await expect(choice).toBeChecked();
};

/** A chat on its own page, where a question asked on Chat's start goes. */
const chatPageOf = (page: Page) => page.getByRole("main");

/** Waits until running animations inside `target` finish before reading its box. */
const settled = async (target: Locator): Promise<void> => {
  await expect
    .poll(
      async () =>
        await target.evaluate(
          (el) =>
            el
              .getAnimations({ subtree: true })
              .filter((animation) => animation.playState === "running").length
        )
    )
    .toBe(0);
};

/**
 * How far the foot of `log` is from the middle of the box over it (`box`):
 * its rows go on behind the box and end there, where nobody sees it.
 */
const footFromMiddle = async (log: Locator, box: Locator): Promise<number> => {
  const foot = await log.evaluate((el) => el.getBoundingClientRect().bottom);
  const middle = await box.evaluate((el) => {
    const { top, bottom } = el.getBoundingClientRect();
    return (top + bottom) / 2;
  });
  return Math.abs(foot - middle);
};

/**
 * `person`'s own Microsoft 365 connection to mailbox `account`, as connect
 * keeps one. Its connector's tools describe their writes, so one held on
 * it reads as its tool says.
 */
const connectOffice = async (
  person: Person,
  account: string
): Promise<string> => {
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
  return id;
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
    "Your company's AI key was refused. Ask your IT team to replace it in Settings.",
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
    "Your company's AI key was refused. Ask your IT team to replace it in Settings.",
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
  // the line it was said in under the title, and the typed words marked:
  // the one its title holds there, the one only said in the line; a word
  // nobody said finds nothing.
  const search = chats.getByRole("combobox", { name: "Search chats" });
  await search.fill(`ben ${tag}`);
  await expect(rowOf(chats, title)).toContainText(`Send Ben invoice ${tag}.`);
  await expect(rowOf(chats, title).locator("mark")).toHaveText([tag, "Ben"]);
  await search.fill(`never said ${tag}`);
  await expect(chats.getByRole("option")).toHaveCount(0);
  await expect(chats).toContainText("No chat has that.");
  // The first Escape empties the search, the second closes the window.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(chats).toHaveCount(0);
  // The open chat's head has the new name too.
  await expect(
    chat.locator("header").getByText(title, { exact: true })
  ).toBeVisible();
});

test("a person grants their Microsoft 365 to a chat, reads the event and then the task its agent holds as themselves, one at a time, and declines each", async ({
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
  const office = await connectOffice(user, account);
  // On its page, they let the chat make the event and the task, each use
  // waiting for their OK.
  await page.goto("/connectors/native:microsoft?tab=settings");
  await allowWrite(page, "Calendar", "Add an event");
  await allowWrite(page, "To Do", "Add a task");
  // The switches turn immediately. Wait for both choices to reach Connect before leaving.
  const { api, core } = apiOf(user);
  try {
    await expect
      .poll(async () => {
        const { tools } = await api.connections.connectionToolChoices(office);
        return tools
          .filter(({ choice }) => choice === "write")
          .map(({ name }) => name)
          .toSorted();
      })
      .toStrictEqual(["me.todo.lists.tasks.create", "users.events.create"]);
  } finally {
    core[Symbol.dispose]();
  }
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
  const requests = chat.getByRole("region", { name: "Connection requests" });
  await requests
    .getByRole("button", { expanded: false, name: /in this chat/u })
    .click();
  await requests
    .getByRole("button", { name: /^Allow /u })
    .filter({ hasText: /^Allow$/u })
    .click();
  const box = chat.getByRole("textbox", { name: "Ask Grasp" });
  await box.fill("Go ahead.");
  await box.press("Enter");

  // The expanded event shows the account and updates its heading while editing.
  await chat
    .getByRole("button", { name: reviewEvent.subject, expanded: false })
    .click({ timeout: 30_000 });
  const title = chat.getByRole("textbox", { name: "Title", exact: true });
  await expect(title).toHaveValue(reviewEvent.subject, { timeout: 30_000 });
  await expect(chat.getByRole("textbox", { name: "Where" })).toHaveValue(
    reviewEvent.location.displayName
  );
  // Its step says it waits for them.
  await expect(
    chat.getByText("Waiting for you", { exact: true })
  ).toBeVisible();
  const event = "Put an event in your calendar";
  await expect(chat.getByText(account, { exact: true })).toBeVisible();
  await title.fill("Review the revised invoice");
  await expect(
    chat.getByRole("button", {
      name: "Review the revised invoice",
      expanded: true,
    })
  ).toBeVisible();
  await chat
    .getByRole("button", { name: `Undo your changes: ${event}` })
    .click();
  await expect(title).toHaveValue(reviewEvent.subject);
  await expect(
    chat.getByRole("button", { name: reviewEvent.subject, expanded: true })
  ).toBeVisible();

  // Declined, the same run goes on: its next step's task
  // waits, what matters after the blank lines too, and once that is
  // declined too, it says neither was added.
  await chat.getByRole("button", { name: `Cancel: ${event}` }).click();
  await chat
    .getByRole("button", { name: reviewTask.title, expanded: false })
    .click({ timeout: 30_000 });
  await expect(title).toHaveValue(reviewTask.title, { timeout: 30_000 });
  const notes = chat.getByRole("textbox", { name: "Notes" });
  await expect(notes).toBeVisible();
  await expect(notes).toHaveValue(reviewTask.body.content);
  await chat
    .getByRole("button", { name: "Cancel: Add a task to Microsoft To Do" })
    .click();
  await expect(messages.getByText(reviewDeclined)).toBeVisible({
    timeout: 30_000,
  });
  await expect(chat.getByRole("button", { name: /^Cancel: /u })).toHaveCount(0);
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

test("a person comes back to a chat that answered while they were away, sees its dot, opens it and lands at the start of the unread turn", async ({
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

  // They come back: the chat's row has its dot, said as Unread.
  await page.goto("/");
  const sidebar = page.getByRole("navigation", { name: "Main" });
  const unread = sidebar.getByRole("link", { name: `${title} Unread` });
  await unread.click();

  const messages = page.getByRole("log", { name: "Messages" });
  await expect(
    page.getByRole("button", { name: "Jump to latest" })
  ).toBeVisible();
  await expect(
    messages.getByText(modelScripts.answersAtLength.opener)
  ).toBeInViewport();
  await expect(messages.getByText(monthEndCloseFirst)).toBeInViewport();
  // Its words can be asked about, as in a chat opened at its end.
  await messages.getByText(monthEndCloseFirst).click({ clickCount: 3 });
  await expect(
    page.getByRole("button", { name: "Ask about this" })
  ).toBeVisible();

  // Read now, on core: back on Chat's start, the row has no dot.
  await sidebar.getByRole("link", { name: "Chat", exact: true }).click();
  await expect(page).toHaveURL(/\/$/u);
  await expect(
    sidebar.getByRole("link", { name: title, exact: true })
  ).toBeVisible();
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
  const lastQuestion = messages.getByText(`Item ${turns}`, { exact: true });
  await expect(lastQuestion).toBeVisible();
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

  // The log can still be settling when its bubbles first attach. Send the
  // wheel to it only once the last question is in view and the log takes input.
  await expect(lastQuestion).toBeInViewport();
  await messages.hover();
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

test("a person reads a long chat that started the day before yesterday back to its first, across the day it changed, each earlier page coming in with nothing on the screen moving", async ({
  pageOf,
}) => {
  test.setTimeout(150_000);
  // From 22:30 the day before yesterday, across midnight.
  await readsBackFrom(pageOf, -90);
});

test("a reader scrolls from either margin and the question rail while the chat controls stay in place", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chat");
  const page = await pageOf(user);
  await page.setViewportSize({ width: 1440, height: 840 });
  const { core, api } = apiOf(user);
  let id: string;
  try {
    id = await chatFrom(
      api,
      "Recover the missing attachments and check the rest of the conversation",
      Array.from({ length: 10 }, (_, index) => ({
        question: `Question ${index + 1}`,
        answer: "The attachments are in the next message.",
      })),
      Date.now() - 3_600_000
    );
  } finally {
    core[Symbol.dispose]();
  }
  await page.goto(`/chats/${id}`);
  const log = page.getByRole("log", { name: "Messages" });
  const rail = page.locator('[data-slot="question-rail"] button');
  const shell = page
    .locator('[data-slot="app-shell-page"]')
    .filter({ has: log });
  await expect(log.getByText("Question 10")).toBeInViewport();
  await expect(rail).toBeVisible();
  await expect(log).toHaveCSS("overscroll-behavior-y", "none");
  await expect(page.locator("html")).toHaveCSS("overscroll-behavior-y", "none");
  // Rows stay sharp under the bar and behind the box, and the last rests clear
  // of the box.
  const card = page.locator('[data-slot="chat-footer"] fieldset').first();
  const overBox = async (row: Locator) =>
    (await card.evaluate((el) => el.getBoundingClientRect().top)) -
    (await row.evaluate((el) => el.getBoundingClientRect().bottom));
  await expect(log).toHaveCSS("mask-image", "none");
  await expect
    .poll(async () => await footFromMiddle(log, card))
    .toBeLessThanOrEqual(1);
  await expect
    .poll(
      async () => await overBox(log.locator('[data-slot="message"]').last())
    )
    .toBe(16);
  const controls = async () => ({
    header: await page.locator('[data-slot="chat-page"] header').boundingBox(),
    rail: await rail.boundingBox(),
    composer: await page.locator('[data-slot="chat-footer"]').boundingBox(),
    sidebar: await page
      .getByRole("complementary", { name: "Sidebar" })
      .boundingBox(),
  });
  const start = await controls();
  const view = await shell.boundingBox();
  if (!view) {
    throw new Error("Missing chat page");
  }
  expect(await shell.evaluate((el) => el.scrollHeight - el.clientHeight)).toBe(
    0
  );
  expect(
    (await log.evaluate((el) => el.getBoundingClientRect().top)) - view.y
  ).toBe(0);
  const top = async () => await log.evaluate((el) => el.scrollTop);
  const bottom = async () =>
    await log.evaluate(
      (el) => el.scrollHeight - el.clientHeight - el.scrollTop
    );
  await page.mouse.move(view.x + 8, view.y + 200);
  await page.mouse.wheel(0, -10_000);
  await expect.poll(top).toBe(0);
  expect(await controls()).toStrictEqual(start);
  await page.mouse.move(view.x + view.width - 8, view.y + 200);
  await page.mouse.wheel(0, 10_000);
  await expect.poll(bottom).toBeLessThan(1);
  expect(await controls()).toStrictEqual(start);
  await rail.hover();
  await page.mouse.wheel(0, -200);
  await expect.poll(bottom).toBeGreaterThan(0);
  expect(await controls()).toStrictEqual(start);

  // The floating footer lets wheel and pointer hit tests through in its
  // transparent side margins even when a tall box overlays the lower strip,
  // while the box itself stays clickable and editable.
  const footer = page.locator('[data-slot="chat-footer"]');
  const box = footer.getByRole("textbox", { name: "Ask Grasp" });
  const cardHeight = async () => {
    const current = await card.boundingBox();
    return current?.height ?? 0;
  };
  const hitsLogAt = async (x: number, y: number) =>
    await log.evaluate(
      (el, point) => {
        const hit = document.elementFromPoint(point.x, point.y);
        return hit !== null && el.contains(hit);
      },
      { x, y }
    );
  const initialCard = await card.boundingBox();
  if (!initialCard) {
    throw new Error("Missing chat composer");
  }
  await box.click();
  await page.keyboard.type("First line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Second line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Third line");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("Fourth line");
  await expect.poll(cardHeight).toBeGreaterThan(initialCard.height);
  await settled(card);
  await settled(log);
  const tallCard = await card.boundingBox();
  const logBox = await log.boundingBox();
  if (!tallCard || !logBox) {
    throw new Error("Missing tall chat composer or log");
  }
  const lowerY = Math.round((tallCard.y + logBox.y + logBox.height) / 2);
  const leftMarginX = view.x + 8;
  const rightMarginX = view.x + view.width - 8;
  expect(tallCard.x).toBeGreaterThan(leftMarginX + 8);
  expect(tallCard.x + tallCard.width).toBeLessThan(rightMarginX - 8);
  expect(lowerY).toBeGreaterThan(tallCard.y);
  expect(lowerY).toBeLessThan(logBox.y + logBox.height);
  expect(await hitsLogAt(leftMarginX, lowerY)).toBe(true);
  expect(await hitsLogAt(rightMarginX, lowerY)).toBe(true);
  await page.mouse.move(leftMarginX, lowerY);
  await page.mouse.wheel(0, -10_000);
  await expect.poll(top).toBe(0);
  await page.mouse.move(rightMarginX, lowerY);
  await page.mouse.wheel(0, 10_000);
  await expect.poll(bottom).toBeLessThan(1);
  await box.click();
  await box.fill("");
  await expect(box).toHaveText("");
  await settled(card);
  await settled(log);
  await expect
    .poll(async () => Math.abs((await cardHeight()) - initialCard.height))
    .toBeLessThanOrEqual(1);

  // The chosen question lands 64px down, below the bar. Its own row adds 16px
  // above the bubble.
  await rail.press("Home");
  await rail.press("ArrowDown");
  await rail.press("Enter");
  const second = log.getByText("Question 2", { exact: true });
  await expect
    .poll(
      async () =>
        await second.evaluate((el) => {
          const row = el.closest("[data-message-id]");
          const viewport = el.closest('[role="log"]');
          return row && viewport
            ? row.getBoundingClientRect().top -
                viewport.getBoundingClientRect().top
            : undefined;
        })
    )
    .toBe(64);

  // Words picked up where the bar floats are asked about from under them,
  // where the button can be pressed; gone behind the bar, not at all.
  const said = log.getByText("The attachments are in the next message.").nth(1);
  const about = page.getByRole("button", { name: "Ask about this" });
  const fromTop = async (at: Locator, edge: "top" | "bottom") =>
    (await at.evaluate((el, side) => el.getBoundingClientRect()[side], edge)) -
    view.y;
  await said.click({ clickCount: 3 });
  await expect(about).toBeVisible();
  await page.mouse.wheel(0, (await fromTop(said, "top")) - 56);
  await expect
    .poll(
      async () =>
        (await fromTop(about, "top")) - (await fromTop(said, "bottom"))
    )
    .toBeGreaterThan(0);
  await page.mouse.wheel(0, 40);
  await expect(about).toBeHidden();

  // The rail's card for the first question keeps clear of the bar, in a
  // window so low that its line stands right under it.
  await page.setViewportSize({ width: 1440, height: 340 });
  await rail.press("Home");
  await expect
    .poll(
      async () =>
        await fromTop(page.locator('[data-slot="question-rail-card"]'), "top")
    )
    .toBeGreaterThanOrEqual(64);

  // The log runs under the bar at any width, and its first question
  // starts clear of it, though a long title spans the column.
  await page.setViewportSize({ width: 390, height: 840 });
  await expect(rail).toBeHidden();
  // The room over that question glides to its height there, and the log
  // moves with it until it is there.
  await expect
    .poll(
      async () =>
        await log.evaluate((el) => el.getAnimations({ subtree: true }).length)
    )
    .toBe(0);
  const header = page.locator('[data-slot="chat-page"] header');
  await page.mouse.move(195, 400);
  await page.mouse.wheel(0, -10_000);
  await expect.poll(top).toBe(0);
  const first = log.getByText("Question 1", { exact: true });
  await expect
    .poll(
      async () =>
        (await first.evaluate((el) => el.getBoundingClientRect().top)) -
        (await header.evaluate((el) => el.getBoundingClientRect().bottom))
    )
    .toBeGreaterThanOrEqual(0);
  expect(await log.evaluate((el) => el.getBoundingClientRect().top)).toBe(
    await header.evaluate((el) => el.getBoundingClientRect().top)
  );
  await expect
    .poll(async () => await footFromMiddle(log, card))
    .toBeLessThanOrEqual(1);
  // On a phone the box keeps its 12px side insets inside the viewport, its
  // lower side edges pass hits through to the log, and the box stays editable.
  const phoneView = await shell.boundingBox();
  const phoneCard = await card.boundingBox();
  const phoneLog = await log.boundingBox();
  if (!phoneView || !phoneCard || !phoneLog) {
    throw new Error("Missing phone chat geometry");
  }
  expect(Math.abs(phoneCard.x - phoneView.x - 12)).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      phoneView.x + phoneView.width - (phoneCard.x + phoneCard.width) - 12
    )
  ).toBeLessThanOrEqual(1);
  const phoneLowerY = Math.round(
    (phoneCard.y + phoneLog.y + phoneLog.height) / 2
  );
  expect(await hitsLogAt(phoneView.x + 4, phoneLowerY)).toBe(true);
  expect(await hitsLogAt(phoneView.x + phoneView.width - 4, phoneLowerY)).toBe(
    true
  );
  await box.click();
  await box.fill("Phone check");
  await expect(box).toHaveText("Phone check");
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
    // Begun at noon the day before, where the reader is.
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

  // The chat opens at its end, with nothing below to jump to.
  await page.goto(`/chats/${chatId}`);
  const messages = page.getByRole("log", { name: "Messages" });
  const jump = page.getByRole("button", { name: "Jump to latest" });
  await expect(messages.getByText(opener, { exact: true })).toBeVisible();
  await expect(messages.locator("time").first()).toHaveText("yesterday");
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

test("the chat on every other page carries on the open chat, and Chat starts afresh", async ({
  pageOf,
}) => {
  const { user } = peopleIn("globalChat");
  const page = await pageOf(user);
  const tag = crypto.randomUUID().slice(0, 8);
  const question = `From another page ${tag}?`;

  // Opened from its button on another page, it takes a question there.
  await page.goto("/apps");
  const chat = page.getByRole("region", { name: "Chat" });
  // The chat's own box, once it is open.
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
    "Your company's AI key was refused. Ask your IT team to replace it in Settings.",
    { timeout: 30_000 }
  );
  // The page stayed where it was.
  expect(new URL(page.url()).pathname).toBe("/apps");

  // Here too the thread goes on behind the box, sharp. A line comes under the
  // head once something has gone up under it.
  const full = page.viewportSize();
  await page.setViewportSize({ width: 1440, height: 280 });
  await messages.hover();
  await page.mouse.wheel(0, -10_000);
  await expect
    .poll(
      async () =>
        await messages.evaluate(
          (el) => el.scrollHeight - el.clientHeight - el.scrollTop
        )
    )
    .toBeGreaterThan(0);
  await expect(messages).toHaveCSS("mask-image", "none");
  const talk = chat.locator("section", {
    has: page.getByRole("log", { name: "Messages" }),
  });
  await expect(talk).toHaveCSS("box-shadow", "none");
  await page.mouse.wheel(0, 10_000);
  await expect(talk).not.toHaveCSS("box-shadow", "none");
  expect(
    await footFromMiddle(
      messages,
      chat.locator('[data-slot="chat-footer"] fieldset').first()
    )
  ).toBeLessThanOrEqual(1);
  await page.setViewportSize(full ?? { width: 1280, height: 720 });

  // What is typed and not sent stays as the chat closes, and is there
  // again as it opens, on the same chat.
  await box.fill(`Half a thought ${tag}`);
  await chat.getByRole("button", { name: "Close" }).click();
  await expect(chat).toBeHidden();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(chat).toBeVisible();
  await expect(
    messages.getByRole("article", { name: "You" }).first()
  ).toContainText(question);
  await expect(box).toHaveText(`Half a thought ${tag}`);
  await resizeSideChat(chat, `Half a thought ${tag}`);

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
  // button (the page is where to ask), and both chats are in its window.
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Chat", exact: true })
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
