/**
 * Structured logs for Workers Logs: one object per line, so every field is
 * searchable. Never log secrets, headers, prompts or bodies.
 */
export type LogFields = Readonly<Record<string, string | number | undefined>>;

// Workers Logs collects what the Worker writes to the console.
export const log = {
  info: (event: string, fields: LogFields): void => {
    console.info({ event, ...fields });
  },
  warn: (event: string, fields: LogFields): void => {
    console.warn({ event, ...fields });
  },
  error: (event: string, fields: LogFields): void => {
    console.error({ event, ...fields });
  },
};

/**
 * The name of something that was thrown (`Error.name`), no more: for a log
 * whose fields must not carry what it was about, as its message could.
 */
export const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : typeof error;

/**
 * `error` as it was thrown, or, for a database statement that failed, one
 * without the values it carried: Drizzle ends that message with every
 * value, so what someone wrote or whom they mailed. Known by its text, as
 * an error keeps no class of its own over RPC.
 */
export const withoutQueryValues = (error: unknown): unknown => {
  if (!(error instanceof Error) || !error.message.includes("Failed query: ")) {
    return error;
  }
  const [query = ""] = error.message.split("\nparams: ", 1);
  const cause = error.cause instanceof Error ? `: ${error.cause.message}` : "";
  const safe = new Error(`${query}${cause}`);
  // Where it failed: the lines after its message, never found by their
  // look, as a value may look like one.
  const [, frames = ""] = error.stack?.split(error.message, 2) ?? [];
  safe.stack = `${safe.name}: ${safe.message}${frames}`;
  return safe;
};

/** What to log about something that was thrown. */
export const errorFields = (thrown: unknown): LogFields => {
  const error = withoutQueryValues(thrown);
  return error instanceof Error
    ? {
        errorName: errorName(error),
        errorMessage: error.message,
        errorStack: error.stack,
      }
    : { errorName: errorName(error) };
};
