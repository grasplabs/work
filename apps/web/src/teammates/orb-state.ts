import type { TeammatePage } from "@grasp-os/shared/teammate-actions";

export const orbState = (
  paused: boolean,
  items: readonly Pick<TeammatePage["items"][number], "status">[]
) => {
  if (paused) {
    return { state: "sleep", word: "paused" } as const;
  }
  if (
    items.some(
      ({ status }) => status === "failed" || status === "unknown_outcome"
    )
  ) {
    return { state: "listen", word: "check" } as const;
  }
  if (
    items.some(
      ({ status }) =>
        status === "drafting" || status === "approved" || status === "held"
    )
  ) {
    return { state: "think", word: "working" } as const;
  }
  if (items.some(({ status }) => status === "pending")) {
    return { state: "listen", word: "waiting" } as const;
  }
  return { state: "idle", word: "watching" } as const;
};
