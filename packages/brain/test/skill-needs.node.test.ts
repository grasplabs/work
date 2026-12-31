import { meetsSkillNeeds, skillNeedsFrom } from "@grasp-os/brain/skill-needs";
import { describe, expect, it } from "vite-plus/test";

describe("skill requirements", () => {
  it("matches host-defined capabilities on the account that supplies them", () => {
    const needs = skillNeedsFrom({
      connections: ["erp-sap", "erp:sap"],
      tools: ["inventory.reserve", "inventory:reserve"],
    });
    if (!needs) {
      throw new Error("Expected valid skill requirements");
    }
    const held = [
      { provider: "erp-sap", tools: new Set(["inventory.reserve"]) },
      { provider: "erp:sap", tools: new Set(["inventory:reserve"]) },
    ];
    expect(meetsSkillNeeds(held, needs)).toBeTruthy();
    expect(meetsSkillNeeds(held.slice(1), needs)).toBeFalsy();
  });

  it.each(["", "a b", "a\n", "a*", "a".repeat(257)])(
    "rejects malformed or oversized capability %j",
    (id) => {
      expect(skillNeedsFrom({ connections: [id] })).toBeNull();
      expect(skillNeedsFrom({ tools: [id] })).toBeNull();
    }
  );
});
