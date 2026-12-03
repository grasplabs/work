/**
 * The share of requests whose trace Cloudflare records, by stage: the one
 * place for every Worker Grasp runs. The admin sets it on each client's
 * core and connect as it uploads them (apps/admin/src/deploy/upload.ts),
 * and the admin's, the router's and the connect gateway's wrangler.jsonc
 * carry it for each stage, held to this by `check:wrangler-configs`
 * (scripts/wrangler-config-rules.ts).
 *
 * Since 1 Dec 2026 Cloudflare bills what Workers Logs and Workers Traces
 * ingest and store alike, by size ("Pricing" at developers.cloudflare.com/
 * observability/pricing/, read 3 Dec 2026), and spans are nearly all of
 * it: a week of organization grasp's core and connect on staging was 6.1
 * million spans of about 1.8 KB each, beside 48,000 log events. Sampling
 * is head-based, decided as a request arrives, so a request that fails is
 * traced at the same rate as any other ("Sampling" at developers.
 * cloudflare.com/workers/observability/traces/, read 3 Dec 2026): Workers
 * offer no sampling that keeps failing requests' traces. Logs aren't
 * sampled (their own `head_sampling_rate`, left at its default of every
 * request), so every error and exception a Worker logs is kept.
 *
 * Staging traces every request: it is where Grasp debugs. Production
 * traces one in a hundred.
 */
import type { Stage } from "./names.ts";

const rates: Readonly<Record<Stage, number>> = {
  production: 0.01,
  staging: 1,
};

/** The share of requests, from 0 to 1, a Worker of `stage` traces. */
export const traceSampleRate = (stage: Stage): number => rates[stage];
