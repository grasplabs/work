import {
  exactVersionSchema,
  integritySchema,
  npmRegistryOrigin,
  packageNameSchema,
} from "@grasp-os/shared/dependencies";
import { log } from "@grasp-os/shared/log";
import { npmTarballPath, registryLimits } from "@grasp-os/shared/packages";
import { WorkerEntrypoint } from "cloudflare:workers";

// The package builder's one way out of its container (builder.ts): npm
// tarballs by their integrity, from the `PACKAGES` bucket, a missing one
// fetched from the npm registry and checked against the integrity before
// a byte of it is kept or served. Public package files, the same for
// every organization, so the bucket holds nothing of anyone's. Only a
// `GET` of a tarball's own path, naming a SHA-512 integrity, is served.

/** What the package store binds. */
interface PackageStoreEnv {
  PACKAGES: R2Bucket;
}

/** The host the builder's container fetches packages from, routed here (builder-instance.ts). */
export const packagesHost = "packages.internal";

/** `bytes` in hex. */
const hexOf = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** The bytes base64 `text` holds. */
const bytesOf = (text: string): Uint8Array =>
  Uint8Array.from(atob(text), (char) => char.codePointAt(0) ?? 0);

/** The key a tarball of integrity `integrity` is kept by: its SHA-512, in hex. */
const keyOf = (integrity: string): string =>
  `npm/${hexOf(bytesOf(integrity.slice("sha512-".length)))}`;

/** The SHA-512 of `bytes`, as an integrity string. */
const integrityOf = async (bytes: ArrayBuffer): Promise<string> =>
  `sha512-${btoa(String.fromCodePoint(...new Uint8Array(await crypto.subtle.digest("SHA-512", bytes))))}`;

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
    const key = keyOf(integrity.data);
    const kept = await this.env.PACKAGES.get(key);
    if (kept !== null) {
      return new Response(kept.body);
    }
    const fetched = await fetch(`${npmRegistryOrigin}${url.pathname}`, {
      redirect: "manual",
    });
    if (!fetched.ok) {
      await fetched.body?.cancel();
      return new Response(null, {
        status: fetched.status === 404 ? 404 : 502,
      });
    }
    const bytes = await fetched.arrayBuffer();
    if (
      bytes.byteLength > registryLimits.archiveBytes ||
      (await integrityOf(bytes)) !== integrity.data
    ) {
      log.warn("gateway.package_refused", {
        package: `${tarball.name}@${tarball.version}`,
      });
      return new Response(null, { status: 422 });
    }
    await this.env.PACKAGES.put(key, bytes);
    return new Response(bytes);
  }
}
