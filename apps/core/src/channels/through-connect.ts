import type { InternalAxiosRequestConfig } from "axios";

type Send = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** Each env's sender per platform (`connectSend`). */
const sends = new WeakMap<Env, Map<"teams" | "slack", Send>>();

/**
 * Sends one of `platform`'s adapter's requests through connect, as the
 * client's bot: one function per env and platform, never one per adapter,
 * as axios' fetch adapter keeps what it makes for each `fetch` it is given
 * for the isolate's life.
 */
export const connectSend = (env: Env, platform: "teams" | "slack"): Send => {
  const ofEnv = sends.get(env) ?? new Map<"teams" | "slack", Send>();
  sends.set(env, ofEnv);
  const kept = ofEnv.get(platform);
  if (kept !== undefined) {
    return kept;
  }
  const send: Send = async (input, init) =>
    await env.CONNECT.channelFetch(platform, new Request(input, init));
  ofEnv.set(platform, send);
  return send;
};

/**
 * One request of an adapter whose platform SDK sends through axios (Slack's
 * Web API client, Microsoft's Teams SDK), set to go out through connect:
 * by axios' fetch adapter, with `send`, which hands it to connect to send
 * as the client's own bot.
 *
 * Each is a call to the platform's API that no cache may answer, so it says
 * `no-store` itself. Left unset, axios' fetch adapter fills in the
 * browser's `cache: "default"` (from 1.20.0), which workerd refuses as it
 * builds the request ("Unsupported cache mode"); a mode the request sets is
 * never replaced.
 */
export const throughConnect = (
  config: InternalAxiosRequestConfig,
  send: Send
): InternalAxiosRequestConfig => {
  config.adapter = "fetch";
  config.env = { ...config.env, fetch: send };
  config.fetchOptions = { ...config.fetchOptions, cache: "no-store" };
  return config;
};
