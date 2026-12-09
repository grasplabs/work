import { describe, expect, it } from "vite-plus/test";

import { provisionProbeSchema } from "../src/provision-probe.ts";

// The probe's answer as the admin reads it, from a core older or newer
// than the admin: client releases and the admin reach production apart.

/** A core's answer, naming its release and schema. */
const named = {
  version: "version-1",
  clientId: "acme",
  release: "26.11.1",
  schema: { DB: "0270_last.sql" },
  bindings: { DB: true },
  clocks: { core: { armed: true, tasks: [] }, connect: null },
};

describe("the probe's answer", () => {
  it("reads a core that names its release and schema, and one that says more than the admin knows, but none that names neither", () => {
    const { release: _release, schema: _schema, ...unnamed } = named;
    expect({
      named: provisionProbeSchema.safeParse(named).data,
      newer: provisionProbeSchema.safeParse({ ...named, later: "field" }).data,
      unnamed: provisionProbeSchema.safeParse(unnamed).success,
    }).toStrictEqual({ named, newer: named, unnamed: false });
  });

  it("reads how many members may use it as a count, and nothing else as one", () => {
    expect({
      counted: provisionProbeSchema.safeParse({ ...named, people: 12 }).data
        ?.people,
      uncounted: provisionProbeSchema.safeParse(named).data?.people,
      others: [-1, 1.5, "12", null].map(
        (people) => provisionProbeSchema.safeParse({ ...named, people }).success
      ),
    }).toStrictEqual({
      counted: 12,
      uncounted: undefined,
      others: [false, false, false, false],
    });
  });
});
