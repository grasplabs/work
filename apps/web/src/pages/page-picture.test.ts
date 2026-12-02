import { standInAnswer } from "@grasp-os/runtime/host";
import { bridgeTransport } from "@grasp-os/runtime/page";
import type { PageBridge } from "@grasp-os/runtime/page";
import { portTransport } from "@grasp-os/shared/page-port";
import { RpcSession } from "capnweb";
import type { RpcStub } from "capnweb";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { openBridge } from "./page-bridge.ts";
import { contractsOf, pictureTarget } from "./page-picture.ts";

// The frame an App's card picture is taken in (page-picture.ts), from its
// own end of a real `MessagePort`, as its runtime talks to the page: every
// read it makes is answered from what the build's queries declare they
// return, whatever it asks with, and nothing else it asks for gets
// anything. No value it is handed comes from anywhere but those
// declarations: not from its own requests, and not from core, which it
// never reaches.

/** What a build's capture hands the page: its queries' declared answers. */
const capture = {
  contracts: {
    "invoices.list": {
      descriptorVersion: 1,
      kind: "array",
      nullable: false,
      presence: "required",
      item: {
        descriptorVersion: 1,
        kind: "object",
        nullable: false,
        presence: "required",
        fields: {
          customer: {
            descriptorVersion: 1,
            kind: "string",
            nullable: false,
            presence: "required",
            trim: false,
            email: false,
          },
          amount: {
            descriptorVersion: 1,
            kind: "number",
            nullable: false,
            presence: "required",
            integer: false,
          },
        },
      },
    },
    "invoices.count": null,
  },
};

/** What a page's request names, with what it asks with. */
const request = (name: string, kind: string, args: unknown = {}): string =>
  JSON.stringify({ reference: { name, kind }, args });

/** A value no answer may hold: one only the frame's own requests carry. */
const secret = "Kantoorhuis Utrecht, IBAN NL91 ABNA 0417 1643 00";

const closes: (() => void)[] = [];

/** What a frame does with a stream's frames, or a lost query: nothing here. */
const ignoreFrame = async (): Promise<void> => {
  await Promise.resolve();
};
const ignored = (): void => {
  // Nothing follows a query the page let go of.
};

/** The picture's frame on its port, talking to the page as the runtime does. */
const framed = () => {
  const contracts = contractsOf(capture);
  const { port1, port2 } = new MessageChannel();
  closes.push(
    openBridge(port1, pictureTarget(contracts, "de"), () => {}),
    () => {
      port1.close();
      port2.close();
    }
  );
  const page: RpcStub<PageBridge> = new RpcSession<PageBridge>(
    portTransport(port2)
  ).getRemoteMain();
  return { page, contracts };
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

describe(pictureTarget, () => {
  afterEach(() => {
    for (const close of closes.splice(0)) {
      close();
    }
  });

  it("answers every read from its declared answer alone, whatever the frame asks with, and refuses anything else", async () => {
    const { page, contracts } = framed();
    const read = async (name: string, kind = "query") =>
      await outcome(
        page.callFunction(request(name, kind, { search: secret, [secret]: 1 }))
      );

    const answers = {
      list: await read("invoices.list"),
      count: await read("invoices.count"),
      // A read the build doesn't declare, a workflow's say: nothing.
      undeclared: await read("workflows.runs"),
      user: await read("people.user"),
      people: await read("people.search"),
      mutation: await read("invoices.pay", "mutation"),
      action: await read("invoices.send", "action"),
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
      report: await outcome(
        page.report({ kind: "error", message: secret, stack: secret })
      ),
      location: await outcome(page.location()),
    };

    expect(answers).toStrictEqual({
      list: {
        ok: true,
        value: standInAnswer(
          "invoices.list",
          contracts.get("invoices.list") ?? null,
          "de"
        ),
      },
      count: { ok: true, value: null },
      undeclared: { ok: true, value: null },
      user: {
        ok: true,
        value: standInAnswer(
          "people.user",
          contracts.get("people.user") ?? null,
          "de"
        ),
      },
      people: {
        ok: true,
        value: standInAnswer(
          "people.search",
          contracts.get("people.search") ?? null,
          "de"
        ),
      },
      mutation: "function.not_found",
      action: "function.not_found",
      stream: "function.not_found",
      cancel: "function.not_found",
      decide: "function.not_found",
      report: undefined,
      location: "/",
    });
    expect(JSON.stringify(answers)).not.toContain("Kantoorhuis");
  });

  it("hands a followed read one snapshot of its declared answer", async () => {
    const { page, contracts } = framed();
    const pushed: unknown[] = [];
    const { promise: arrived, resolve } = Promise.withResolvers<null>();

    const followed = await bridgeTransport(() => page).watch(
      request("invoices.list", "query", { secret }),
      (snapshot) => {
        pushed.push(snapshot);
        resolve(null);
      },
      ignored
    );
    await arrived;
    followed.release();

    expect(pushed).toStrictEqual([
      {
        revision: 1,
        result: {
          ok: true,
          value: standInAnswer(
            "invoices.list",
            contracts.get("invoices.list") ?? null,
            "de"
          ),
        },
      },
    ]);
  });

  it("takes no capture whose declared answers aren't descriptors", () => {
    expect(() =>
      contractsOf({ contracts: { "invoices.list": { kind: "script" } } })
    ).toThrow("descriptor");
  });
});
