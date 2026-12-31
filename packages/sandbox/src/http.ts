/** How the supervisor reads a request and answers one. */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Readable } from "node:stream";

import type { z } from "zod";

import { sandboxUnstartedHeader } from "../../../apps/core/src/sandbox/headers.ts";

/** For errors already handled where they're awaited. */
export const ignore = (): undefined => undefined;

/** Sent with a refusal of a call before it started (`sandboxUnstartedHeader`). */
export const unstarted = { [sandboxUnstartedHeader]: "1" };

/** The JSON of a refusal, as the sandbox host answers a failed call. */
export const refusal = (message: string): string =>
  JSON.stringify({ ok: false, message });

export const send = (
  response: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {}
): void => {
  if (response.headersSent || response.destroyed) {
    return;
  }
  response.writeHead(status, {
    "content-type": "application/json",
    ...headers,
  });
  response.end(body);
};

/** Bytes of a stream, or undefined past `limit` (the rest unread). */
export const readBytes = async (
  stream: Readable,
  limit: number
): Promise<Buffer | undefined> => {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const piece: unknown = chunk;
    if (!Buffer.isBuffer(piece)) {
      throw new TypeError("The body isn't bytes.");
    }
    size += piece.length;
    if (size > limit) {
      stream.destroy();
      return undefined;
    }
    chunks.push(piece);
  }
  return Buffer.concat(chunks);
};

/** A header's milliseconds, at most `max`; undefined if it gives none. */
export const millisOf = (
  request: IncomingMessage,
  header: string,
  max: number
): number | undefined => {
  const value = Number(request.headers[header]);
  return Number.isInteger(value) && value > 0
    ? Math.min(value, max)
    : undefined;
};

/** `bytes` as the JSON `schema` takes, or undefined where they aren't. */
export const parsedAs = <T>(
  schema: z.ZodType<T>,
  bytes: Buffer | undefined
): T | undefined => {
  let json: unknown;
  try {
    json = JSON.parse(bytes?.toString("utf-8") ?? "");
  } catch {
    // Not JSON: nothing the schema takes.
  }
  return schema.safeParse(json).data;
};
