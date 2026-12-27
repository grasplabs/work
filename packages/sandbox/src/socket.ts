/**
 * A session's bytes on their way between core and its process: the head of
 * the host's answer to the upgrade, the close frame core sends, and a
 * socket's end.
 */
import { on, once } from "node:events";
import type { Socket } from "node:net";

/** The most an HTTP answer's head may take, in bytes. */
const MAX_HEAD_BYTES = 16 * 1024;

/**
 * The head of the HTTP answer arriving on `socket` (up to its blank line)
 * and what came after it; undefined if it closes, `signal` aborts or the
 * head is too long first.
 */
export const answerHead = async (
  socket: Socket,
  signal: AbortSignal
): Promise<{ head: string; rest: Buffer } | undefined> => {
  let received = Buffer.alloc(0);
  try {
    for await (const [chunk] of on(socket, "data", {
      signal,
      close: ["close", "end"],
    })) {
      const piece: unknown = chunk;
      if (!Buffer.isBuffer(piece)) {
        return undefined;
      }
      received = Buffer.concat([received, piece]);
      const end = received.indexOf("\r\n\r\n");
      if (end !== -1) {
        socket.pause();
        return {
          head: received.subarray(0, end).toString("latin1"),
          rest: received.subarray(end + 4),
        };
      }
      if (received.length > MAX_HEAD_BYTES) {
        return undefined;
      }
    }
  } catch {
    // Aborted: the session's bounds ended it first.
  }
  return undefined;
};

/** Settles once `signal` aborts, at once if it has already. */
export const abortOf = async (signal: AbortSignal): Promise<void> => {
  if (!signal.aborted) {
    await once(signal, "abort");
  }
};

/**
 * Settles once `socket` has closed, however it closed: never rejects, as
 * `once(socket, "close")` does on the `error` before it. On Linux a
 * process that dies with bytes it never read resets its connection
 * (ECONNRESET), as a session's process V8 aborted mid-call does when core
 * sent it more meanwhile: still the session's end, to be judged as one.
 */
export const closeOf = async (socket: Socket): Promise<void> => {
  const closed = new AbortController();
  socket.once("close", () => {
    closed.abort();
  });
  if (socket.closed) {
    closed.abort();
  }
  await abortOf(closed.signal);
};

/** A WebSocket frame's opcode for a close. */
const closeOpcode = 0x8;

/**
 * Watches the frames core sends on a session, as they pass, and says when
 * one is a close: core is done with the session, whether or not the sandbox
 * host ever answers the close (RFC 6455 section 5.2). Only each frame's
 * header is held; its payload is counted past.
 */
export const closeFrameWatcher = (onClose: () => void) => {
  let header = Buffer.alloc(0);
  let skip = 0;
  let closed = false;
  return (chunk: Buffer): void => {
    let rest = chunk;
    while (!closed && rest.length > 0) {
      if (skip > 0) {
        const skipped = Math.min(skip, rest.length);
        skip -= skipped;
        rest = rest.subarray(skipped);
        continue;
      }
      header = Buffer.concat([header, rest]);
      rest = Buffer.alloc(0);
      if (header.length < 2) {
        return;
      }
      // oxlint-disable-next-line no-bitwise -- a frame header's bit fields
      const opcode = (header[0] ?? 0) & 0x0f;
      const second = header[1] ?? 0;
      // oxlint-disable-next-line no-bitwise -- a frame header's bit fields
      const short = second & 0x7f;
      let lengthBytes = 0;
      if (short === 126) {
        lengthBytes = 2;
      } else if (short === 127) {
        lengthBytes = 8;
      }
      // oxlint-disable-next-line no-bitwise -- a frame header's bit fields
      const maskBytes = (second & 0x80) === 0 ? 0 : 4;
      const headerBytes = 2 + lengthBytes + maskBytes;
      if (header.length < headerBytes) {
        return;
      }
      if (opcode === closeOpcode) {
        closed = true;
        onClose();
        return;
      }
      let length = short;
      if (lengthBytes === 2) {
        length = header.readUInt16BE(2);
      } else if (lengthBytes === 8) {
        length = Number(header.readBigUInt64BE(2));
      }
      // What came after this header in the same chunk is its payload, then
      // the next frame.
      rest = header.subarray(headerBytes);
      header = Buffer.alloc(0);
      skip = length;
    }
  };
};

/** `head` with `name: value` added as its last header, and its blank line. */
export const withHeader = (head: string, name: string, value: string): string =>
  `${head}\r\n${name}: ${value}\r\n\r\n`;
