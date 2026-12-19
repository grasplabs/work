import { describe, expect, it } from "vite-plus/test";

import { provisionProbeSchema } from "../src/provision-probe.ts";

// The probe's answer as the admin reads it: the current release's, every
// field it names.

/** A core's answer as the current release gives it. */
const current = {
  version: "version-1",
  connectVersion: null,
  clientId: "acme",
  release: "26.11.1",
  schema: { DB: "0270_last.sql" },
  bindings: { DB: true },
  startsClosed: false,
  clocks: { core: { armed: true, tasks: [] }, connect: null },
};

describe("the probe's answer", () => {
  it("reads a core's answer, dropping what it says beyond it, and refuses one that leaves out what the current release sends", () => {
    const { release: _release, schema: _schema, ...older } = current;
    const { startsClosed: _closed, ...beforeClosed } = current;
    expect({
      current: provisionProbeSchema.safeParse(current).data,
      more: provisionProbeSchema.safeParse({ ...current, later: "field" }).data,
      older: provisionProbeSchema.safeParse(older).success,
      beforeClosed: provisionProbeSchema.safeParse(beforeClosed).success,
    }).toStrictEqual({
      current,
      more: current,
      older: false,
      beforeClosed: false,
    });
  });

  it("reads how many members may use it as a count, and nothing else as one", () => {
    expect({
      counted: provisionProbeSchema.safeParse({ ...current, people: 12 }).data
        ?.people,
      uncounted: provisionProbeSchema.safeParse(current).data?.people,
      others: [-1, 1.5, "12", null].map(
        (people) =>
          provisionProbeSchema.safeParse({ ...current, people }).success
      ),
    }).toStrictEqual({
      counted: 12,
      uncounted: undefined,
      others: [false, false, false, false],
    });
  });
});
