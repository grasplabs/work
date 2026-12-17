import {
  catalogLogoRequestSchema,
  connectErrors,
  urlConnectorIdSchema,
} from "@grasp-os/shared/connect";
import type { CatalogLogo } from "@grasp-os/shared/connect";
import { log } from "@grasp-os/shared/log";

import { manifestOf } from "./connector-providers.ts";
import {
  logoDevLogo,
  logoTimeoutMs,
  LogoUnavailableError,
} from "./logo-dev.ts";
import { logoDomainOf } from "./logo-domain.ts";

// Core checks the caller can see the connector and serves its logo on the
// deployment's origin. Only Connect calls Logo.dev. The sole input to this
// lookup is the public registrable domain from the stored server URL.
// Never pass a connector credential, tenant name or caller header.
// Treat the answer as untrusted bytes and accept only bounded raster images.

const maxCachedBytes = 8 * 1024 * 1024;
const logoTtlMs = 24 * 60 * 60 * 1000;
const coolDownSeconds = 60;

interface CachedLogo {
  expiresAt: number;
  logo: CatalogLogo | null;
}

const logos = new Map<string, CachedLogo>();

export const forgetCatalogLogos = (): void => {
  logos.clear();
};

/** Evict expired results, then the oldest images until the new one fits. */
const keep = (domain: string, value: CachedLogo): void => {
  const now = Date.now();
  let bytes = value.logo?.bytes.byteLength ?? 0;
  for (const [key, { expiresAt, logo }] of logos) {
    if (expiresAt <= now) {
      logos.delete(key);
    } else {
      bytes += logo?.bytes.byteLength ?? 0;
    }
  }
  for (const [key, { logo }] of logos) {
    if (bytes <= maxCachedBytes) {
      break;
    }
    if (logo !== null) {
      logos.delete(key);
      bytes -= logo.bytes.byteLength;
    }
  }
  logos.set(domain, value);
};

/** A missing logo keeps its first letter for a day. Outages retry sooner. */
const noLogo = (ttlMs: number): CachedLogo => ({
  logo: null,
  expiresAt: Date.now() + ttlMs,
});

const loadLogo = async (key: string, domain: string): Promise<CachedLogo> => {
  try {
    const logo = await logoDevLogo(key, domain);
    return { logo, expiresAt: Date.now() + logoTtlMs };
  } catch (error) {
    if (!(error instanceof LogoUnavailableError)) {
      throw error;
    }
    const { status, retryAfterSeconds } = error;
    if (status === 401 || status === 402 || status === 403) {
      log.warn("catalog.logo_dev_refused", { status });
    } else {
      log.warn("catalog.logo_unavailable", { status });
    }
    const seconds = retryAfterSeconds ?? coolDownSeconds;
    return noLogo(Math.min(300, Math.max(30, seconds)) * 1000);
  }
};

/** One entry's logo, as `ConnectApi.catalogLogo` describes it. */
export const catalogLogo = async (
  env: Env,
  request: unknown
): Promise<CatalogLogo | null> => {
  const parsed = catalogLogoRequestSchema.safeParse(request);
  if (!parsed.success) {
    throw connectErrors.create("connect.invalid");
  }
  const { source, id } = parsed.data;
  const key = env.LOGO_DEV_SECRET_KEY;
  if (
    key === undefined ||
    key === "" ||
    source !== "connector" ||
    !urlConnectorIdSchema.safeParse(id).success
  ) {
    return null;
  }
  const manifest = await manifestOf(env.DB, id);
  const domain =
    manifest?.mcp === undefined ? undefined : logoDomainOf(manifest.mcp);
  if (domain === undefined) {
    return null;
  }
  const cached = logos.get(domain);
  if (cached !== undefined && cached.expiresAt > Date.now()) {
    return cached.logo;
  }

  // A Worker request cannot await another's I/O. Answer concurrent callers
  // with no logo until this load finishes. Expire the hold if cancelled.
  const loading = noLogo(2 * logoTimeoutMs);
  logos.delete(domain);
  logos.set(domain, loading);
  const result = await loadLogo(key, domain);
  if (logos.get(domain) === loading) {
    keep(domain, result);
  }
  return result.logo;
};
