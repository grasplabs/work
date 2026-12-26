import {
  exactVersionSchema,
  integritySchema,
  npmRegistryOrigin,
  packageNameSchema,
} from "@grasp-os/shared/dependencies";
import { toHex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { npmTarballPath } from "@grasp-os/shared/packages";
import { WorkerEntrypoint } from "cloudflare:workers";

import { keptIn, streamAndSave } from "./saved-stream.ts";

// The package builder's one way out of its container (builder.ts): npm
// tarballs by their name, version and integrity, from the `PACKAGES`
// bucket, a missing one fetched from the npm registry. Public package
// files, the same for every organization, so the bucket holds nothing of
// anyone's. Only a `GET` of a tarball's own path, naming a SHA-512
// integrity, is served, and only what is kept under that name, version
// and integrity: a tarball kept for one package is never served for
// another. A fetched one is passed on to the builder as it arrives and
// streamed into the bucket at the same pace, never held whole (the gateway
// also carries connect and mail), so a tarball of any size passes: a
// failed answer (502) unless the registry says its length, which R2 needs
// to take it as a stream, and kept only if R2 finds its SHA-512 is the
// integrity's, which R2 checks as it stores.
//
// Every answer states its tarball's length in `x-length`, which the
// builder holds what arrives to before it checks the integrity (its
// store.ts): the runtime ignores a `content-length` set on a streamed
// body and sends it chunked, so without it a body cut short on the way
// into the container would end as if whole, and be refused for good as
// a mismatch.

/** What the package store binds. */
interface PackageStoreEnv {
  PACKAGES: R2Bucket;
}

/** The host the builder's container fetches packages from, routed here (builder-instance.ts). */
export const packagesHost = "packages.internal";

/** The bytes base64 `text` holds. */
const bytesOf = (text: string): Uint8Array =>
  Uint8Array.from(atob(text), (char) => char.codePointAt(0) ?? 0);

/** The package and version a tarball path names, if it is one, as the builder asks for it. */
const tarballOf = (
  pathname: string
): { name: string; version: string } | undefined => {
  const at = pathname.indexOf("/-/");
  const name = packageNameSchema.safeParse(pathname.slice(1, at));
  const file = pathname.slice(at + "/-/".length);
  const base = `${name.data?.split("/").at(-1) ?? ""}-`;
  const version = exactVersionSchema.safeParse(
    file.startsWith(base) && file.endsWith(".tgz")
      ? file.slice(base.length, -".tgz".length)
      : ""
  );
  return at > 0 &&
    name.success &&
    version.success &&
    npmTarballPath(name.data, version.data) === pathname
    ? { name: name.data, version: version.data }
    : undefined;
};

export class PackageStore extends WorkerEntrypoint<PackageStoreEnv> {
  /** An npm tarball the container asks for by path, checked against the integrity it names. */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const integrity = integritySchema.safeParse(
      request.headers.get("x-integrity")
    );
    const tarball = tarballOf(url.pathname);
    if (
      request.method !== "GET" ||
      url.hostname !== packagesHost ||
      tarball === undefined ||
      !integrity.success
    ) {
      return new Response(null, { status: 403 });
    }
    const sha512 = toHex(bytesOf(integrity.data.slice("sha512-".length)));
    const key = `npm/${tarball.name}/${tarball.version}/${sha512}`;
    const kept = await keptIn(this.env.PACKAGES, key);
    if (kept !== null) {
      return new Response(kept.body, {
        headers: { "x-length": String(kept.size) },
      });
    }
    // No deadline of its own: the builder, which reads this as it arrives,
    // gives up on a registry that stalls (its store.ts, `progressMs`).
    const fetched = await fetch(`${npmRegistryOrigin}${url.pathname}`, {
      redirect: "manual",
    });
    const length = Number(fetched.headers.get("content-length"));
    if (!fetched.ok || fetched.body === null) {
      await fetched.body?.cancel();
      return new Response(null, {
        status: fetched.status === 404 ? 404 : 502,
      });
    }
    const who = { package: `${tarball.name}@${tarball.version}` };
    // No stated length is the registry's answer failing: try again.
    if (!Number.isSafeInteger(length) || length <= 0) {
      await fetched.body.cancel();
      log.warn("gateway.package_refused", { ...who, why: "no length" });
      return new Response(null, { status: 502 });
    }
    // Passed on to the builder as it arrives and saved at the same pace
    // (saved-stream.ts): the builder's progress rule sees the bytes from
    // the first. R2 keeps the object only if its own SHA-512 check
    // matches; the builder's own check of the integrity, before it
    // unpacks a byte, is the gate. A body shorter than the registry said
    // ends the builder's copy with an error (the registry's, now), never
    // as a short download it would refuse for good.
    const passed = streamAndSave({
      source: fetched.body,
      length,
      who: "The registry",
      save: async (copy) => {
        try {
          await this.env.PACKAGES.put(key, copy, { sha512 });
        } catch (error) {
          // R2's own SHA-512 check failing is its error code 10037, which
          // its binding gives only at the end of the message.
          log.warn("gateway.package_refused", {
            ...who,
            why: String(error).endsWith("(10037)") ? "integrity" : "store",
          });
          throw error;
        }
      },
      waitUntil: (promise) => {
        this.ctx.waitUntil(promise);
      },
    });
    return new Response(passed, { headers: { "x-length": String(length) } });
  }
}
