import { describe, expect, it } from "vite-plus/test";

import { readySouls } from "../src/ready-souls.ts";
import type { ReadySoulId } from "../src/ready-souls.ts";
import { soulDefinitionSchema } from "../src/teammates.ts";

const wordsIn = (text: string) => text.trim().split(/\s+/u).length;
const between = (count: number, min: number, max: number) =>
  count >= min && count <= max;

describe("Ready-made Souls", () => {
  it("are each their own with stable slug ids", () => {
    const ids: readonly ReadySoulId[] = readySouls.map(({ id }) => id);
    expect({
      uniqueIds: new Set(ids).size,
      uniqueNames: new Set(readySouls.map(({ name }) => name)).size,
      uniqueRoles: new Set(readySouls.map(({ role }) => role)).size,
      allSlugs: ids.every((id) => /^[a-z]+(?:-[a-z]+)*$/u.test(id)),
    }).toStrictEqual({
      uniqueIds: readySouls.length,
      uniqueNames: readySouls.length,
      uniqueRoles: readySouls.length,
      allSlugs: true,
    });
  });

  it.each(readySouls)("fits New Soul and card limits: $id", (soul) => {
    const { name, role, about, starter, job, way, asks } = soul;
    const playbook = [job, way, asks].join("\n");
    expect(
      soulDefinitionSchema
        .pick({ name: true, role: true, starter: true, playbook: true })
        .parse({ name, role, starter, playbook })
    ).toStrictEqual({ name, role, starter, playbook });
    expect({
      role: between(wordsIn(role), 1, 4),
      aboutWords: between(wordsIn(about), 5, 7),
      aboutSentences: about
        .trim()
        .split(/[.!?]+/u)
        .filter(Boolean).length,
      job: between(wordsIn(job), 1, 120),
      way: between(wordsIn(way), 1, 40),
      asks: between(wordsIn(asks), 1, 40),
    }).toStrictEqual({
      role: true,
      aboutWords: true,
      aboutSentences: 1,
      job: true,
      way: true,
      asks: true,
    });
  });

  it("hold no figure, which would count as the company's own in every reply", () => {
    expect(JSON.stringify(readySouls)).not.toMatch(/\d/u);
  });
});
