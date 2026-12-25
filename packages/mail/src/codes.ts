// What Email Sending throws when it doesn't send a mail: an error with an
// `E_…` `code`, as the gateway's `Mail` answers too. Read here once for all
// who send.

/** The `E_…` code of what a send threw, if it has one. */
export const mailErrorCode = (error: unknown): string | undefined => {
  const code: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : undefined;
  return typeof code === "string" && /^E_[A-Z_]+$/u.test(code)
    ? code
    : undefined;
};

/** Email Sending's own failure, not a refusal of the mail. */
export const mailInternalError = "E_INTERNAL_SERVER_ERROR";

/**
 * Email Sending's codes for its own passing failures: worth trying again,
 * and no word on whether the mail left. Any other code is a refusal.
 */
export const passingMailErrors: ReadonlySet<string> = new Set([
  mailInternalError,
  "E_DELIVERY_FAILED",
]);
