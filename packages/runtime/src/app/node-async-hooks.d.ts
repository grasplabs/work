// The runtime type-checks without Node's types: what the call runtime
// (call-runtime.ts) uses of `node:async_hooks`, which an App's function
// isolate has alone of Node.js (`nodejs_als`).
declare module "node:async_hooks" {
  export class AsyncLocalStorage<Store> {
    getStore(): Store | undefined;
    // oxlint-disable-next-line promise/prefer-await-to-callbacks -- node:async_hooks' own signature
    run<Result>(store: Store, callback: () => Result): Result;
  }
}
