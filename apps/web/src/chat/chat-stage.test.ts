import { describe, expect, it } from "vite-plus/test";

import { stageOf } from "./chat-stage.ts";

// What of Grasp's chat shows on a page: the chat as it was laid out, or
// nothing while it is closed; floating only where there is room.

const laid = {
  available: true,
  open: true,
  placement: "floating",
  roomBeside: true,
} as const;

describe(stageOf, () => {
  it("shows the chat where it was put", () => {
    expect(stageOf(laid)).toStrictEqual({
      card: true,
      placement: "floating",
    });
  });

  it("docks it where there is no room beside the page to float over", () => {
    expect(stageOf({ ...laid, roomBeside: false }).placement).toBe("docked");
  });

  it("shows nothing while the chat is closed", () => {
    expect(stageOf({ ...laid, open: false }).card).toBeFalsy();
  });

  it("shows nothing on a page the chat isn't on", () => {
    expect(stageOf({ ...laid, available: false }).card).toBeFalsy();
  });
});
