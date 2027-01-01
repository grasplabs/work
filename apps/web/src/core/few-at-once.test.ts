import { describe, expect, it } from "vite-plus/test";

import { fewAtOnce } from "./few-at-once.ts";

describe(fewAtOnce, () => {
  it("sends every change, at most six at once", async () => {
    const sent: number[] = [];
    let running = 0;
    let peak = 0;
    await fewAtOnce(
      Array.from({ length: 20 }, (_, at) => at),
      async (item) => {
        running += 1;
        peak = Math.max(peak, running);
        await Promise.resolve();
        running -= 1;
        sent.push(item);
      }
    );

    expect({ sent: sent.length, peak }).toStrictEqual({ sent: 20, peak: 6 });
  });

  it("throws a refusal only once the changes on their way were answered, and sends no more", async () => {
    const slow = Promise.withResolvers<boolean>();
    const asked: number[] = [];
    let ended = "";
    const sending = (async () => {
      try {
        await fewAtOnce(
          Array.from({ length: 20 }, (_, at) => at),
          async (item) => {
            asked.push(item);
            if (item === 1) {
              throw new Error("Refused");
            }
            await slow.promise;
          }
        );
        ended = "sent";
      } catch (error) {
        ended = String(error);
      }
    })();
    for (let turn = 0; turn < 20; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
    const meanwhile = ended;
    slow.resolve(true);
    await sending;

    expect({ meanwhile, ended, asked }).toStrictEqual({
      meanwhile: "",
      ended: "Error: Refused",
      asked: [0, 1, 2, 3, 4, 5],
    });
  });
});
