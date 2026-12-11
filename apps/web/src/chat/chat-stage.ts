import type { ChatPlacement } from "./chat-layout.ts";

// What of Grasp's chat shows on a page (global-chat.tsx): nothing while
// it is closed, or the chat itself in App shell's panels, docked or
// floating. App shell moves the chat between the two in one motion, the
// same card throughout, so a draft and a scroll stay.

interface ChatStage {
  card: boolean;
  /** Where the card is. */
  placement: ChatPlacement;
}

/** What shows: the chat open as laid out, or nothing. */
export const stageOf = ({
  available,
  open,
  placement,
  roomBeside,
}: {
  available: boolean;
  open: boolean;
  placement: ChatPlacement;
  /** Room beside the page to float over: not on a phone, where it is docked. */
  roomBeside: boolean;
}): ChatStage =>
  available && open
    ? { card: true, placement: roomBeside ? placement : "docked" }
    : { card: false, placement };
