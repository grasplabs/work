import { exports } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";
import { z } from "zod";

import {
  openVoice,
  origin,
  post,
  providerResponse,
  success,
} from "./interview.ts";
import type { Browser } from "./interview.ts";

export const wave = (channels = 2, samples = 1600) => {
  const data = channels * 2 * samples;
  const buffer = new Uint8Array(44 + data);
  const header = new DataView(buffer.buffer);
  const encoder = new TextEncoder();
  buffer.set(encoder.encode("RIFF"));
  header.setUint32(4, 36 + data, true);
  buffer.set(encoder.encode("WAVEfmt "), 8);
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, channels, true);
  header.setUint32(24, 16_000, true);
  header.setUint32(28, 32_000 * channels, true);
  header.setUint16(32, 2 * channels, true);
  header.setUint16(34, 16, true);
  buffer.set(encoder.encode("data"), 36);
  header.setUint32(40, data, true);
  return buffer;
};
export const join = async (browser: Browser) => {
  const provider = vi.spyOn(globalThis, "fetch").mockImplementationOnce(
    providerResponse({
      token: "test-conversation",
      conversation_id: "conv_test",
    })
  );
  try {
    return z
      .object({ pass: z.string() })
      .parse(await success(await post(browser, "interview", openVoice))).pass;
  } finally {
    provider.mockRestore();
  }
};
export const upload = async (
  {
    id,
    cookie,
    pass,
    clip,
    at,
  }: Browser & { pass: string; clip: string; at: number },
  body: BodyInit = wave(),
  extra: Record<string, string> = {}
) => {
  const response = await exports.default.fetch(`${origin}/api/audio`, {
    method: "POST",
    headers: {
      origin,
      cookie,
      "x-interview-id": id,
      "x-voice-pass": pass,
      "x-clip-id": clip,
      "x-clip-time": String(at),
      "content-type": "audio/wav",
      ...extra,
    },
    body,
  });
  expect(response.headers.get("cache-control")).toContain("no-store");
  await response.arrayBuffer();
  return response.status;
};
