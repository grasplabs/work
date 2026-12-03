// The one part of workerd's `cloudflare:workers` this package reads
// (outlive.workerd.ts), as Workers' types declare it: the package is
// checked with the browser's and Node's globals, never Workers' whole set,
// and a Worker that bundles it checks it with its own.
declare module "cloudflare:workers" {
  export function waitUntil(promise: Promise<unknown>): void;
}
