import { connectErrors } from "@grasp-os/shared/connect";
import { catalogLogoRequestSchema } from "@grasp-os/shared/connector-catalog";
import type { CatalogLogo } from "@grasp-os/shared/connector-catalog";
import { log } from "@grasp-os/shared/log";

import { manifestOf } from "../mcp/server-providers.ts";
import { ImageCache } from "./image-cache.ts";
import type { FoundImage } from "./image-cache.ts";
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

const logos = new ImageCache(maxCachedBytes);

export const forgetCatalogLogos = (): void => {
  logos.clear();
};

/** A missing logo keeps its first letter for a day. Outages retry sooner. */
const loadLogo = async (key: string, domain: string): Promise<FoundImage> => {
  try {
    const logo = await logoDevLogo(key, domain);
    return { logo, ttlMs: logoTtlMs };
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
    return { logo: null, ttlMs: Math.min(300, Math.max(30, seconds)) * 1000 };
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
  const { id } = parsed.data;
  const key = env.LOGO_DEV_SECRET_KEY;
  if (key === undefined || key === "") {
    return null;
  }
  const manifest = await manifestOf(env.DB, id);
  const domain =
    manifest?.mcp === undefined ? undefined : logoDomainOf(manifest.mcp);
  if (domain === undefined) {
    return null;
  }
  return await logos.get(
    domain,
    2 * logoTimeoutMs,
    async () => await loadLogo(key, domain)
  );
};
