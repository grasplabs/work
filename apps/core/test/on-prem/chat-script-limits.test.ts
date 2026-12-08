import { describe, expect, it } from "vite-plus/test";

import {
  chatObjectOf,
  codeResults,
  codeStatuses,
  codeStep,
  returnedOf,
  says,
  setObjectEnv,
} from "../agent-chat.ts";
import { chatsWith, heldCall } from "../agent-code-runs.ts";
import { mockIdp } from "../idp.ts";

// A chat's script on-prem, where the runtime bounds no CPU: it runs in a
// session of the sandbox supervisor this project starts (`SANDBOX_HOST`),
// which ends it past its CPU time, and gives up its place once pi stops
// it, at the chat's wall clock or a Stop. The supervisor gives each
// person one place at a time in this project's pool of two, so a script
// of the same person that runs after (while the first one's call still
// waits, where it waits on one) shows the place was given up.

const idp = mockIdp();

const { newChat, heldChat } = chatsWith(idp);

/** A script that computes without end, rarely polling pi's interrupt budget. */
const spinning =
  'const text = "a".repeat(1 << 22); for (;;) { text.indexOf("b"); }';

/** A script that runs at once: the person's next, once a place is free. */
const next = codeStep('return "next";');

describe("a chat's script on-prem", { timeout: 120_000 }, () => {
  it("is ended at its CPU time, as cpu_exceeded, and the person's next script runs", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep(spinning),
      next,
      says("Done.")
    );

    const reply = await ask("Spin, then go on.");

    const results = await codeResults(stub, chat.id);
    expect({
      outcome: reply.outcome,
      status: await codeStatuses(stub, chat.id),
      next: returnedOf(results[1]?.text),
    }).toStrictEqual({
      outcome: "answered",
      status: ["cpu_exceeded", "completed"],
      next: "next",
    });
  });

  it("is ended at the chat's wall clock while it waits on a call, and the person's next script runs before that call answers", async () => {
    const chat = await heldChat(
      `${heldCall}; return "late";`,
      next,
      says("Done.")
    );
    const restore = await setObjectEnv(chatObjectOf(chat.stub, chat.chat.id), {
      CODE_RUN_TIMEOUT_MS: "1000",
    });
    let reply: { outcome: string };
    try {
      reply = await chat.ask("Wait for it, then go on.");
    } finally {
      await restore();
      await chat.release();
    }

    const results = await codeResults(chat.stub, chat.chat.id);
    expect({
      outcome: reply.outcome,
      status: await codeStatuses(chat.stub, chat.chat.id),
      next: returnedOf(results[1]?.text),
    }).toStrictEqual({
      outcome: "answered",
      status: ["wall_expired", "completed"],
      next: "next",
    });
  });

  it("is ended by a Stop while it waits on a call, and the person's next script runs before that call answers", async () => {
    const chat = await heldChat(
      `${heldCall}; return "late";`,
      next,
      says("Done.")
    );
    const reply = chat.ask("Wait a minute.");
    try {
      await chat.holding();
      await chatObjectOf(chat.stub, chat.chat.id).cancel(chat.personId);
      await expect(reply).resolves.toMatchObject({ outcome: "cancelled" });

      await chat.ask("Go on.");
    } finally {
      await chat.release();
    }

    const results = await codeResults(chat.stub, chat.chat.id);
    expect({
      status: await codeStatuses(chat.stub, chat.chat.id),
      next: returnedOf(results[1]?.text),
    }).toStrictEqual({
      status: ["cancelled", "completed"],
      next: "next",
    });
  });
});
