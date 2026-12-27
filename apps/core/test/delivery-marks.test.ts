import { chatIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { DeliveryMarks } from "../src/platform/delivery-marks.ts";
import { chatSession } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";

// A delivery's mark (platform/delivery-marks.ts) in an object's own key-value
// storage: a delivery clears the mark it read as it began, never one that
// changed since, whatever its destination.

/** A pause before a failed try's next, whatever it failed as. */
const pause = (): number => 1000;

/** Runs `use` on the marks of an object of its own, in that object. */
const withMarks = async <T>(use: (marks: DeliveryMarks) => T): Promise<T> =>
  await runInDurableObject(
    chatSession(env, {
      workspaceId: personalWorkspaceId(crypto.randomUUID()),
      chatId: chatIdSchema.parse(crypto.randomUUID()),
    }),
    (_instance, state) => use(new DeliveryMarks(state.storage.kv))
  );

describe("a delivery's mark", () => {
  it("is cleared by the delivery that read it, kept when a try failed or it was asked for again meanwhile", async () => {
    const outcome = await withMarks((marks) => {
      // Nothing due as one delivery began; another failed meanwhile.
      const before = marks.of("a");
      marks.failed("a", pause);
      marks.done("a", before);
      const failedMeanwhile = marks.of("a") !== undefined;
      // Failing as a delivery began; asked for again meanwhile.
      const failing = marks.of("a");
      marks.due("a", Date.now());
      marks.done("a", failing);
      const askedWhileFailing = marks.of("a");
      // Due as a delivery began; asked for again meanwhile.
      marks.done("a", marks.of("a"));
      marks.due("b", Date.now());
      const due = marks.of("b");
      marks.due("b", Date.now());
      marks.done("b", due);
      const askedWhileDue = marks.of("b") !== undefined;
      // Each cleared by a delivery that read it as it is.
      marks.done("b", marks.of("b"));
      return {
        failedMeanwhile,
        askedWhileFailing: {
          kept: askedWhileFailing !== undefined,
          asked: askedWhileFailing?.asked,
          stillFailing: askedWhileFailing?.failing?.tries,
        },
        askedWhileDue,
        left: [marks.of("a") ?? null, marks.of("b") ?? null],
        next: marks.next() ?? null,
      };
    });

    expect(outcome).toStrictEqual({
      failedMeanwhile: true,
      askedWhileFailing: { kept: true, asked: 1, stillFailing: 1 },
      askedWhileDue: true,
      left: [null, null],
      next: null,
    });
  });

  it("stays due for a request while failing that comes as a retry that read an earlier one is under way", async () => {
    const kept = await withMarks((marks) => {
      marks.failed("posts", pause);
      // Asked for during the backoff, before the retry begins.
      marks.due("posts", Date.now());
      // The retry reads the mark as it begins; asked for again meanwhile.
      const seen = marks.of("posts");
      marks.due("posts", Date.now());
      marks.done("posts", seen);
      return marks.of("posts") !== undefined;
    });

    expect(kept).toBeTruthy();
  });

  it("wakes for the earliest of its destinations", async () => {
    const next = await withMarks((marks) => {
      marks.due("later", 5000);
      marks.due("earlier", 2000);
      return marks.next();
    });

    expect(next).toBe(2000);
  });
});
