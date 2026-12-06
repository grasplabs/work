/**
 * A setup file for the test projects that run in workerd: fails the suite
 * when it runs anywhere else. Were the Workers pool not to start, Vitest
 * would run the files in Node, and only those importing `cloudflare:test`
 * or `cloudflare:workers` would notice; the rest would pass against the
 * wrong runtime. Pure logic that needs no workerd is named `*.node.test.ts`
 * and runs in Node instead (the root config's `scripts`). workerd's user
 * agent is fixed; Node's names Node.
 */
if (navigator.userAgent !== "Cloudflare-Workers") {
  throw new Error(
    `These tests must run in workerd, but navigator.userAgent is ${JSON.stringify(navigator.userAgent)}: the Workers test pool did not start. Fix the pool; don't remove this check.`
  );
}
