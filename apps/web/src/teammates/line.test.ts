import { describe, expect, it } from "vite-plus/test";

import { orbState } from "./orb-state.ts";
import { rehearse } from "./scenes.ts";

describe("The Line", () => {
  it("lets only the reviewed reply cross and withdraws a nudge on reply", () => {
    expect(rehearse("reply", "approve")).toBe("sent");
    expect(rehearse("stranger", "approve")).toBe("stranger");
    expect(rehearse(rehearse("silence", "answer"), "approve")).toBe(
      "cancelled"
    );
  });

  it("puts a pause and uncertain deliveries ahead of work and review", () => {
    const items = [
      { status: "pending" },
      { status: "drafting" },
      { status: "unknown_outcome" },
    ] as const;
    expect(orbState(true, items).state).toBe("sleep");
    expect(orbState(false, items).word).toBe("check");
    expect(orbState(false, items.slice(0, 2)).state).toBe("think");
    expect(orbState(false, items.slice(0, 1)).word).toBe("waiting");
    expect(orbState(false, [{ status: "sent" }]).word).toBe("watching");
  });
});
