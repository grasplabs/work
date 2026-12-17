export type Scene = "reply" | "stranger" | "silence";
export type Stage = Scene | "sent" | "cancelled";
export const rehearse = (
  stage: Stage,
  action: Scene | "approve" | "answer"
): Stage => {
  if (action === "approve") {
    return stage === "reply" ? "sent" : stage;
  }
  if (action === "answer") {
    return stage === "silence" ? "cancelled" : stage;
  }
  return action;
};
