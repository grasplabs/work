/**
 * Whether `error` is the platform's, or wraps it (a query's error names
 * what it failed on as its `cause`): the invocation made all the
 * subrequests it may. rpc.ts closes a socket that hit it; a call on it
 * lets it through rather than answer in words of its own.
 */
export const outOfSubrequests = (error: unknown, depth = 0): boolean =>
  error instanceof Error &&
  depth < 5 &&
  (/too many subrequests/iu.test(error.message) ||
    outOfSubrequests(error.cause, depth + 1));
