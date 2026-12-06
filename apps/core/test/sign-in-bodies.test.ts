import { errorPayloadSchema } from "@grasp-os/shared/errors";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { authBodyMaxBytes } from "../src/routes.ts";
import { mockIdp } from "./idp.ts";
import { acmeTenant, clientOrigin } from "./sign-in-config.ts";
import {
  entraPerson,
  finishSignIn,
  routed,
  sessionCookieName,
} from "./sign-in.ts";

// Sign-in's routes (`/api/auth`) take anyone's request, signed in or not.
// From the threat model, tried here:
//
// - An outsider sends a body far larger than any sign-in sends, to have
//   core hold it all in memory until the isolate runs out, ending every
//   request and connection it serves: on each route anyone may call
//   (starting a sign-in, signing in with a code, signing out) and on a
//   path that is none.
// - The limit set below what a real sign-in sends, so that a person sent
//   to sign in from deep in the product can't.

const idp = mockIdp();

/** What one piece of a large body carries. */
const pieceBytes = 16 * 1024;

/**
 * A JSON body far larger than the limit, sent a piece at a time as the
 * reader asks for one, and how many bytes the reader has taken of it.
 */
const largeBody = () => {
  const total = 64 * authBodyMaxBytes;
  const taken = { bytes: 0 };
  const piece = new TextEncoder().encode(" ".repeat(pieceBytes));
  const stream = new ReadableStream<Uint8Array>(
    {
      pull: (controller) => {
        if (taken.bytes >= total) {
          controller.close();
          return;
        }
        taken.bytes += piece.byteLength;
        controller.enqueue(piece);
      },
    },
    { highWaterMark: 0 }
  );
  return { stream, taken };
};

/** Core's answer to a large body posted to `/api/auth<path>`, and how much of it core read. */
const posted = async (path: string) => {
  const body = largeBody();
  const response = await routed(`/api/auth${path}`, {
    method: "POST",
    headers: { origin: clientOrigin, "content-type": "application/json" },
    body: body.stream,
  });
  const payload = errorPayloadSchema.safeParse(
    await response.json().catch(() => null)
  );
  return {
    status: response.status,
    code: payload.success ? payload.data.code : undefined,
    readPastLimit: body.taken.bytes > authBodyMaxBytes + pieceBytes,
  };
};

/** The `name=value` pairs a response sets, as a `Cookie` header. */
const cookiesOf = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0] ?? "")
    .join("; ");

const startedSchema = z.object({ url: z.url() });

describe("a sign-in request's size", () => {
  it("refuses a body larger than any sign-in sends, reading no further than the limit", async () => {
    const refused = {
      status: 413,
      code: "request.too_large",
      readPastLimit: false,
    };
    expect({
      start: await posted("/sign-in/sso"),
      code: await posted("/sign-in/email-otp"),
      signOut: await posted("/sign-out"),
      none: await posted("/no-such-route"),
    }).toStrictEqual({
      start: refused,
      code: refused,
      signOut: refused,
      none: refused,
    });
  });

  it("signs in someone sent to sign in from a page whose address is as long as an address may be", async () => {
    // Cloudflare takes an address of up to 16 KB: the page the person was
    // on, which starting a sign-in names twice, to come back to signed in
    // and to come back to refused.
    const deepPage = `/apps/${"a".repeat(16 * 1024 - 32)}`;
    const started = await routed("/api/auth/sign-in/sso", {
      method: "POST",
      headers: { origin: clientOrigin, "content-type": "application/json" },
      body: JSON.stringify({
        providerId: "microsoft",
        callbackURL: deepPage,
        errorCallbackURL: deepPage,
      }),
    });
    const { url } = startedSchema.parse(await started.json());
    const callback = idp.authorize(new URL(url), entraPerson(acmeTenant));
    const finished = await finishSignIn(callback, {
      cookie: cookiesOf(started),
    });
    expect({
      location: finished.headers.get("location"),
      signedIn: cookiesOf(finished).includes(`${sessionCookieName}=`),
    }).toStrictEqual({ location: deepPage, signedIn: true });
  });
});
