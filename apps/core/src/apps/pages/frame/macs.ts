import {
  fromBase64Url,
  sha256HexOfBytes,
  toBase64Url,
} from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";

import { derivedHmacKey } from "../../../platform/derived-keys.ts";

// What core signs of what a frame runs, and checks as it serves it.
//
// What a frame runs is checked again each time core serves it, not only
// as core opened the build. A preview's build sits in R2 in between
// (`stageFrame`), and the code core hands a frame says which build may be
// opened, not what bytes R2 hands back: anyone who can write the bucket
// without core's secret could otherwise swap a module or a manifest, and
// the frame would run it with the App's data. So:
//
// - A module is served only with core's MAC over its App, its scope, its
//   address and its bytes (`signMac`): it can't be changed, or moved to
//   another App, address or scope, without core's secret.
// - A manifest is served only with core's MAC over it and the build it
//   is for: it can't be written, edited, or moved to another build either.
// - Either one that doesn't pass is refused, logged and deleted, so the
//   next open stages the build again.
//
// A published build is never staged: its document is made from its
// release as it opens, every artifact read checked against the SHA-256
// its manifest names (apps/versions/releases.ts `sealedPages`), and each
// module is served from the release's artifact of it, only when storage
// recorded it as that SHA-256 (`releasedFileResponse`), at a name core's MAC
// binds to the App, scope, SHA-256 and generation.
//
// On top of that, the import map names the sha384 of each module the
// frame loads first (`integrity`, Subresource Integrity), carried in the
// MAC'd manifest, so the browser checks the bytes it got too, whatever
// sits between core and it. Both, rather than SRI alone: a browser that
// doesn't read an import map's `integrity` ignores it, and SRI alone
// would let a tampered object sit in R2 until the build is staged again.
// The check on serve holds for every browser, so it is the one this
// relies on, and the only one for the modules a preview's frame loads
// later: the document names the integrity the manifest
// recorded as the build was staged, and reads no module for it, as core
// serves each module exactly as it staged it; an import map can't change once
// modules loaded, a second one only in Chromium, and that inline script would
// need a nonce the page's own code could read; a module the frame fetched
// itself and imported from a `blob:` address can't import another so, as no
// two modules that import each other can name each other's `blob:` address,
// and would need a loader of our own.

export const encoder = new TextEncoder();

/** A MAC of core's, as `signMac` writes it: an HMAC-SHA-256, base64url. */
export const macPattern = /^[\w-]{43}$/u;

/** What a manifest's "staged in full" mark is for (`stageFrame`), as `manifestPurpose`. */
export const stagedPurpose = "grasp-os page frame staged";

/** What the manifests' MAC key is for: no other MAC of core's passes for one. */
export const manifestPurpose = "grasp-os page frame manifest";

/** What the staged modules' MAC key is for, as `manifestPurpose`. */
export const modulePurpose = "grasp-os page module";

/**
 * What the MAC key of a package file's address is for, as
 * `manifestPurpose`: a package file's MAC covers much what a module's does
 * (`packageSubject`), so under one key a MAC made for either would pass
 * for the other.
 */
export const packagePurpose = "grasp-os page package file address";

/** What the MAC key of a staged mark of a package's file that is no module is for (`packageAssetResponse`), as `manifestPurpose`. */
export const packageAssetPurpose = "grasp-os page package asset";

/** What the MAC key of a published build's App module's name is for (`releasedModuleName`), as `manifestPurpose`. */
export const releasedModulePurpose = "grasp-os page released module";

/** A published build's App module, as its name names it (`releasedModuleName`). */
export interface ReleasedModule {
  /** The SHA-256 of its bytes, which the release keeps them under. */
  sha256: string;
  /** The generation of the release's artifact holding them. */
  generation: string;
  /** Its address in the build, which its importers import it by. */
  address: string;
}

/**
 * What the MAC of a published build's App module's name covers
 * (`releasedModuleName`): whose App, the build's scope, its bytes'
 * SHA-256, the generation of the release's artifact holding them, and
 * its address, made without reading a byte. Under a key of its own
 * (`releasedModulePurpose`), never a staged module's or a package file's.
 */
export const releasedModuleSubject = (
  app: string,
  scope: string,
  { sha256, generation, address }: ReleasedModule
): Json => [app, scope, sha256, generation, address];

/** Core's MAC under `purpose` over `subject` (canonical JSON), base64url. */
export const signMac = async (
  env: Env,
  purpose: string,
  subject: Json
): Promise<string> => {
  const key = await derivedHmacKey(env, purpose, ["sign", "verify"]);
  return toBase64Url(
    new Uint8Array(
      await crypto.subtle.sign(
        "HMAC",
        key,
        encoder.encode(canonicalJson(subject))
      )
    )
  );
};

/**
 * Whether `mac` is core's under `purpose` over `subject`, spelled as
 * `signMac` spells it. The last of a MAC's 43 characters carries 2 bits
 * no byte holds, so 4 spellings decode to the same 32 bytes; only the one
 * `signMac` writes passes, so a file has one name, the one its import map
 * and integrity table name.
 */
export const isValidMac = async (
  env: Env,
  purpose: string,
  subject: Json,
  mac: string | undefined
): Promise<boolean> => {
  if (mac?.length !== 43) {
    return false;
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(mac);
  } catch {
    return false;
  }
  if (bytes.length !== 32 || toBase64Url(bytes) !== mac) {
    return false;
  }
  const key = await derivedHmacKey(env, purpose, ["sign", "verify"]);
  return await crypto.subtle.verify(
    "HMAC",
    key,
    bytes,
    encoder.encode(canonicalJson(subject))
  );
};

/** Whose a frame's file is: an App's, at its draft's address or its published one. */
export interface ModuleOwner {
  app: string;
  draft: boolean;
}

/**
 * What a staged module's MAC covers: whose preview it is, where it is
 * kept, its bytes, and the approved package graph of the build that
 * staged it (`graph`, none for a build of no packages): what a revocation
 * of it stops as it is served (`pageModuleResponse`), read from the
 * module alone. Only a draft's builds are staged, and served on its
 * address alone.
 */
export const moduleSubject = async (
  app: string,
  scope: string,
  hash: string,
  bytes: Uint8Array,
  graph: string | undefined
): Promise<Json> => [
  app,
  scope,
  hash,
  await sha256HexOfBytes(bytes),
  graph ?? null,
];

/**
 * What the MAC of a package file's address covers (`packageFileName`):
 * whose frame loads it, at which of the App's addresses, in which scope
 * (as a module's, `moduleSubject`), its bytes by the SHA-256 its manifest
 * gives them, so it is made without reading them, the package graph it
 * is of, what a revocation of it stops as it is served, and where it is
 * kept: core's copy of the builder's (packages/files.ts), or, by its
 * generation, the release's artifact of it. Under a key of its own
 * (`packagePurpose`), never a module's.
 */
export const packageSubject = (
  { app, draft }: ModuleOwner,
  scope: string,
  {
    sha256,
    graph,
    generation,
  }: { sha256: string; graph: string; generation: string | undefined }
): Json => [app, draft, scope, sha256, graph, generation ?? null];

/**
 * What the MAC of a preview's package file's mark covers
 * (`packageAssetKey`): whose preview, its scope, the file's SHA-256, its
 * graph, and its type, which says what it is served as.
 */
export const packageAssetSubject = (
  app: string,
  scope: string,
  { sha256, graph, type }: { sha256: string; graph: string; type: string }
): Json => [app, scope, sha256, graph, type];
