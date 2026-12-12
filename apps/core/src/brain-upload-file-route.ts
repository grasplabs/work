import {
  brainImageTypes,
  brainUploadFilesPrefix,
} from "@grasp-os/shared/brain-sources";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import { uploadTypes } from "@grasp-os/shared/uploads";

import { identify } from "./auth/identity.ts";
import { brainUploadFileFor } from "./brain-uploads.ts";
import { errorResponse } from "./errors.ts";
import { routeMember } from "./staff-audit.ts";

// The file a version of a Brain upload came from (brain-uploads.ts), as it
// came, for the page to show it or save it (`brainUploadFilePath`).
//
// How it can go wrong, and what stops it:
// - Someone reading an upload they may not read, by guessing its address
//   or knowing it: the route answers only a member signed in now who may
//   read the upload now, as core's record of it says (`mayRead`): one for
//   its uploader alone is theirs alone, admins' neither; a team's is its
//   members'; a removed one nobody's. Every other answer is not found, the
//   same as an upload that never was. A Grasp staff member's asking is in
//   the audit log (`routeMember`).
// - A browser running it: it is served only as a type core found its
//   bytes to be when it was uploaded, with `nosniff`, and a policy that
//   runs and loads nothing and gives it an origin of its own
//   (security-headers.ts). Only a PDF, a picture or plain text is shown
//   in place; anything else (a web page among them) is saved, never
//   opened.
// - It outliving the upload: it is read as core's record is now, goes with
//   the upload's erasure, and the browser keeps no copy.

/** `/api/brain/uploads/<upload>/versions/<version>/file`. */
const filePattern = new RegExp(
  `^${brainUploadFilesPrefix}(?<upload>[^/]+)/versions/(?<version>[1-9]\\d{0,8})/file$`,
  "u"
);

/** The types a kept file may be served as: those core finds files to be. */
const servedTypes: ReadonlySet<string> = new Set<string>([
  ...Object.values(uploadTypes),
  ...Object.values(brainImageTypes),
]);

/** The types shown in place rather than saved: none of them runs. */
const shownInPlace: ReadonlySet<string> = new Set<string>([
  "application/pdf",
  "text/plain",
  ...Object.values(brainImageTypes),
]);

/** `part` decoded from a path; `undefined` for one that isn't encoded right. */
const decoded = (part: string): string | undefined => {
  try {
    return decodeURIComponent(part);
  } catch {
    return undefined;
  }
};

/** What RFC 8187's attr-char leaves out and `encodeURIComponent` doesn't. */
const notAttrChar = /['()*]/gu;

/**
 * `Content-Disposition` for a file named `name`, shown in place or saved
 * (`kind`): ASCII first, and the name in full after (RFC 8187).
 */
const dispositionOf = (kind: "inline" | "attachment", name: string) => {
  const fallback = name.replaceAll(/[^\u0020-\u007E]|["\\]/gu, "_");
  const encoded = encodeURIComponent(name).replaceAll(
    notAttrChar,
    (character) =>
      `%${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}`
  );
  return `${kind}; filename="${fallback}"; filename*=UTF-8''${encoded}`;
};

/** The `Content-Type` a file of `type` is sent with. */
const contentTypeOf = (type: string): string =>
  type.startsWith("text/") || type === "application/json"
    ? `${type}; charset=utf-8`
    : type;

/**
 * The file a version of a Brain upload came from, to a signed-in member
 * who may read the upload now, as the type core found, never kept by the
 * browser: shown in place, or saved with `?download=1`. Anyone not signed
 * in is told to; anyone else, and any version with no file kept, is not
 * found. Undefined for any other path.
 */
export const brainUploadFileResponse = async (
  pathname: string,
  url: URL,
  request: Request,
  env: Env,
  requestId: string
): Promise<Response | undefined> => {
  const match = filePattern.exec(pathname)?.groups;
  if (match === undefined) {
    return undefined;
  }
  const notFound = () =>
    errorResponse(404, requestErrors.create("request.not_found"), requestId);
  const uploadId = decoded(match.upload ?? "");
  const version = Number(match.version);
  if (request.method !== "GET" || uploadId === undefined) {
    return notFound();
  }
  const person = await routeMember(
    env,
    await identify(env, request.headers),
    "brain.upload_file",
    { upload: uploadId, version }
  );
  if (person === undefined) {
    return errorResponse(
      401,
      authErrors.create("auth.unauthenticated"),
      requestId
    );
  }
  const kept = await brainUploadFileFor(env, person, uploadId, version);
  if (kept === null) {
    return notFound();
  }
  // Its type as it was found, kept with these very bytes.
  const type = kept.httpMetadata?.contentType;
  if (type === undefined || !servedTypes.has(type)) {
    await kept.body.cancel();
    return notFound();
  }
  const name = kept.customMetadata?.fileName ?? "file";
  const saved =
    url.searchParams.get("download") === "1" || !shownInPlace.has(type);
  // `nosniff` and a policy that runs nothing come with every answer on
  // this path (security-headers.ts). Streamed from the bucket, never
  // loaded whole.
  return new Response(kept.body, {
    headers: {
      "content-type": contentTypeOf(type),
      "content-length": String(kept.size),
      "content-disposition": dispositionOf(
        saved ? "attachment" : "inline",
        name
      ),
      "cache-control": "private, no-store",
    },
  });
};
