import { describe, expect, it } from "vite-plus/test";

import { readySouls } from "../src/ready-souls.ts";
import { soulDefinitionSchema } from "../src/teammates.ts";

const wordsIn = (text: string) => text.split(/\s+/u).length;

describe("Ready-made Souls", () => {
  it("are each their own", () => {
    for (const each of ["id", "name", "role"] as const) {
      expect(new Set(readySouls.map((soul) => soul[each])).size).toBe(
        readySouls.length
      );
    }
  });

  it.each(readySouls)("can be made as it is: $id", (soul) => {
    const { name, role, about, starter, job, way, asks } = soul;
    const playbook = [job, way, asks].join("\n");
    expect(
      soulDefinitionSchema
        .pick({ name: true, role: true, starter: true, playbook: true })
        .parse({ name, role, starter, playbook })
    ).toStrictEqual({ name, role, starter, playbook });
    expect(wordsIn(role)).toBeLessThanOrEqual(4);
    expect(about).toMatch(/^I [^.]+\.$/u);
    expect(wordsIn(job)).toBeLessThanOrEqual(120);
    expect(asks).toMatch(/^When /u);
  });

  it("hold no figure, which would count as the company's own in every reply", () => {
    expect(JSON.stringify(readySouls)).not.toMatch(/\d/u);
  });
});
