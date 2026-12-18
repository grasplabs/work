/** Whether `id` can stand in a chat's key: never holding "/", which parts it. */
export const isKeyPart = (id: string): boolean =>
  id !== "" && !id.includes("/");

/**
 * What the id of every source of `personId`'s chats starts with: each
 * chat's group and each of its turns. Throws for an id holding "/", as
 * `chatSource` does.
 */
export const chatsOf = (personId: string): string => {
  if (!isKeyPart(personId)) {
    throw new Error("A chat's key is made of ids without /");
  }
  return `${personId}/`;
};

/** A hand-over placeholder, never evidence of a repeated request. */
export const oversizedChatQuestion =
  "A question asked in a chat, too large to keep.";

/** A chat turn's source, read back into its parts: undefined for any other id. */
export const chatTurnOf = (
  id: string
): { personId: string; chatId: string; answerId: number } | undefined => {
  const [personId, chatId, answer, ...rest] = id.split("/");
  const answerId = Number(answer);
  if (
    personId === undefined ||
    chatId === undefined ||
    rest.length > 0 ||
    !isKeyPart(personId) ||
    !isKeyPart(chatId) ||
    !Number.isSafeInteger(answerId) ||
    answerId < 1 ||
    String(answerId) !== answer
  ) {
    return undefined;
  }
  return { personId, chatId, answerId };
};
