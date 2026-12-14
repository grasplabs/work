import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { nativeConnector } from "../src/bundled-connectors.ts";
import { addConnection, outcome } from "./connect.ts";

// A native contract is served at the major the release's build set from
// its record (build.ts), never at another: once a change raised it, a
// binding to the major before finds no contract, and its App or workflow
// stops until built again against the new one. The test bundle serves the
// sample connector's `sample.probe` at 2 (test/global-setup.ts
// `withRaisedMajor`) and its `sample.items` at its first.

/** A connection whose server is the sample connector. */
const sample = async (): Promise<string> =>
  await addConnection({
    provider: "microsoft",
    serverKind: "native",
    server: "sample",
  });

/** The contracts `connectionId` is listed as serving, in code-unit order. */
const listed = async (connectionId: string): Promise<string[]> => {
  const contracts = await exports.default.connectorContracts({ connectionId });
  return contracts.toSorted();
};

const served = async (connectionId: string, contract: string) =>
  await exports.default.connectorContract({ contract, connectionId });

/** The name `contract` is served under for `connectionId`. */
const servedAs = async (
  connectionId: string,
  contract: string
): Promise<string> => {
  const { contract: name } = await served(connectionId, contract);
  return name;
};

describe("a native contract's major", () => {
  it("is the one the build set: the one before it, and any after it, aren't served", async () => {
    const connectionId = await sample();
    expect({
      listed: await listed(connectionId),
      raised: await servedAs(connectionId, "sample.probe@2"),
      before: await outcome(served(connectionId, "sample.probe@1")),
      after: await outcome(served(connectionId, "sample.probe@3")),
      first: await servedAs(connectionId, "sample.items@1"),
      firstRaised: await outcome(served(connectionId, "sample.items@2")),
    }).toStrictEqual({
      listed: ["sample.items@1", "sample.probe@2"],
      raised: "sample.probe@2",
      before: "connect.contract_not_found",
      after: "connect.contract_not_found",
      first: "sample.items@1",
      firstRaised: "connect.contract_not_found",
    });
  });

  it("names a native operation at the major the build set", async () => {
    const declared = nativeConnector("sample")?.manifest.actions["probe.fetch"];
    if (declared === undefined) {
      throw new Error("The sample connector has no probe.fetch");
    }
    await expect(
      exports.default.nativeOperation({
        tool: "probe.fetch",
        input: JSON.stringify(declared.contract.input),
        output: JSON.stringify(declared.contract.output),
      })
    ).resolves.toStrictEqual({ contract: "sample.probe@2", readOnly: true });
  });
});
