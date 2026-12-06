import { bridgeTransport } from "@grasp-os/runtime/page";
import type { PageBridge } from "@grasp-os/runtime/page";
import { appIdSchema } from "@grasp-os/shared/ids";
import { portTransport } from "@grasp-os/shared/page-port";
import { RpcSession } from "capnweb";
import type { RpcStub } from "capnweb";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { openBridge } from "./page-bridge.ts";
import { pictureReads, pictureTarget, takePicture } from "./page-picture.ts";
import type { WriteSamples } from "./page-picture.ts";

// The frame an App's card picture is taken in (page-picture.ts), from its
// own end of a real `MessagePort`, as its runtime talks to the page: the
// reads its page makes as it first renders are answered with one call for
// made-up answers of exactly those queries, any their answers lead to with
// a second, and any after that with nothing; it is handed only what core
// wrote for each, whatever it asks with; nothing else it asks for gets
// anything; a problem it reports is told, so no picture is taken; and a
// picture stopped asks core for nothing more.

/** A value no answer may hold: one only the frame's own requests carry. */
const secret = "Kantoorhuis Utrecht, IBAN NL91 ABNA 0417 1643 00";

/** What a page's request names, with what it asks with. */
const request = (name: string, kind = "query"): string =>
  JSON.stringify({ reference: { name, kind }, args: { secret } });

/** Core's made-up answers, by query: what each call asked for, kept. */
const coreWriting = (answers: Record<string, unknown> | null) => {
  const asked: string[][] = [];
  const write: WriteSamples = async (names) => {
    await Promise.resolve();
    asked.push([...names].toSorted());
    return answers === null
      ? null
      : Object.fromEntries(
          names.flatMap((name) =>
            Object.hasOwn(answers, name) ? [[name, answers[name]]] : []
          )
        );
  };
  return { asked, write };
};

const closes: (() => void)[] = [];

/** The picture's frame on its port, its reads answered by `write`. */
const framed = (write: WriteSamples, signal?: AbortSignal) => {
  const reads = pictureReads(write, signal);
  const problems: string[] = [];
  const { port1, port2 } = new MessageChannel();
  closes.push(
    openBridge(
      port1,
      pictureTarget(reads, () => {
        problems.push("reported");
      }),
      () => {}
    ),
    () => {
      port1.close();
      port2.close();
    }
  );
  const page: RpcStub<PageBridge> = new RpcSession<PageBridge>(
    portTransport(port2)
  ).getRemoteMain();
  return { page, reads, problems };
};

/** What a call answered, or the code of the error it was refused with. */
const outcome = async (call: Promise<unknown>): Promise<unknown> => {
  try {
    return await call;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error
      ? error.code
      : String(error);
  }
};

/** What a frame does with a stream's frames: nothing here. */
const ignoreFrame = async (): Promise<void> => {
  await Promise.resolve();
};

describe(pictureTarget, () => {
  afterEach(() => {
    for (const close of closes.splice(0)) {
      close();
    }
  });

  it("answers the page's first reads with one call for exactly those queries, a read their answers lead to with a second, a query read again with its answer, and any after with nothing", async () => {
    const core = coreWriting({
      "invoices.list": [{ supplier: "Noordwind BV", amount: 1840 }],
      "invoices.count": 3,
      "invoices.byStage": { open: 2 },
    });
    const { page } = framed(core.write);

    const first = await Promise.all([
      outcome(page.callFunction(request("invoices.list"))),
      outcome(page.callFunction(request("invoices.count"))),
    ]);
    const followed: unknown[] = [];
    const { promise: snapshot, resolve } = Promise.withResolvers<null>();
    const watched = await bridgeTransport(() => page).watch(
      request("invoices.byStage"),
      (pushed) => {
        followed.push(pushed);
        resolve(null);
      },
      () => {}
    );
    await snapshot;
    watched.release();
    const again = await outcome(page.callFunction(request("invoices.list")));
    const late = await outcome(page.callFunction(request("invoices.total")));

    expect({ first, followed, again, late, asked: core.asked }).toStrictEqual({
      first: [
        { ok: true, value: [{ supplier: "Noordwind BV", amount: 1840 }] },
        { ok: true, value: 3 },
      ],
      followed: [{ revision: 1, result: { ok: true, value: { open: 2 } } }],
      again: { ok: true, value: [{ supplier: "Noordwind BV", amount: 1840 }] },
      // Past the second call: nothing, and no call more.
      late: { ok: true, value: null },
      asked: [["invoices.count", "invoices.list"], ["invoices.byStage"]],
    });
  });

  it("hands the frame nothing but what core wrote, and refuses everything else", async () => {
    const core = coreWriting({ "invoices.list": [] });
    const { page, problems } = framed(core.write);

    const answers = {
      // Core wrote none for it: nothing.
      unwritten: await outcome(page.callFunction(request("invoices.gone"))),
      mutation: await outcome(
        page.callFunction(request("invoices.pay", "mutation"))
      ),
      action: await outcome(
        page.callFunction(request("invoices.send", "action"))
      ),
      stream: await outcome(
        page.streamFunction(
          "stream",
          request("invoices.send", "action"),
          ignoreFrame
        )
      ),
      cancel: await outcome(
        page.cancelStream(request("invoices.send", "action"))
      ),
      decide: await outcome(page.decide("run-1", "approve", { secret })),
      location: await outcome(page.location()),
      report: await outcome(
        page.report({ kind: "error", message: secret, stack: secret })
      ),
    };

    expect({ answers, problems }).toStrictEqual({
      answers: {
        unwritten: { ok: true, value: null },
        mutation: "function.not_found",
        action: "function.not_found",
        stream: "function.not_found",
        cancel: "function.not_found",
        decide: "function.not_found",
        location: "/",
        report: undefined,
      },
      // A problem the page reports: no picture is taken.
      problems: ["reported"],
    });
    expect(JSON.stringify(answers)).not.toContain("Kantoorhuis");
  });

  it("says a call failed when core wrote nothing, so no picture is taken", async () => {
    const core = coreWriting(null);
    const { page, reads } = framed(core.write);

    const answered = await outcome(page.callFunction(request("invoices.list")));

    expect({ answered, failed: reads.failed() }).toStrictEqual({
      answered: { ok: true, value: null },
      failed: true,
    });
  });

  it("asks core for nothing once the picture is stopped while it gathers the page's reads", async () => {
    const core = coreWriting({ "invoices.list": [{ total: 1 }] });
    const stopped = new AbortController();
    const { page, reads } = framed(core.write, stopped.signal);

    const reading = outcome(page.callFunction(request("invoices.list")));
    // Its read has crossed the port: the gather wait is under way.
    await vi.waitFor(() => {
      expect(reads.calls()).toBe(1);
    });
    stopped.abort();
    const answered = await reading;

    expect({
      answered,
      asked: core.asked,
      failed: reads.failed(),
    }).toStrictEqual({
      answered: { ok: true, value: null },
      asked: [],
      failed: true,
    });
  });

  it("makes no frame and asks core for nothing for a picture already stopped", async () => {
    const core = coreWriting({});

    // This file runs without a DOM: making a frame would throw here.
    const picture = await takePicture(
      {
        app: appIdSchema.parse("0190a6b4-0000-7000-8000-000000000001"),
        version: 1,
        artifact: "build",
        frame: { address: "https://app.example", code: "code", key: "key" },
      },
      core.write,
      AbortSignal.abort()
    );

    expect({ picture, asked: core.asked }).toStrictEqual({
      picture: undefined,
      asked: [],
    });
  });
});
