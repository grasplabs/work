import type { Channel } from "./channel-ids.ts";
/**
 * What a request for approval asks, in plain words (src/rollout/approvals.ts):
 * one sentence the approve dialog leads with and the alert tells, so a
 * page and a message never put it differently. Plain data, for the pages
 * and the alerts alike.
 */
import { channelWords } from "./channel-words.ts";

/** What a request asks, as the pages and alerts read it. */
export type AskedView =
  | {
      action: "channel.promote";
      channel: Channel;
      releaseId: string;
      fromReleaseId: string | null;
    }
  | {
      action: "client.pin";
      clientId: string;
      channel: Channel;
      releaseId: string | null;
      fromReleaseId: string | null;
    }
  | {
      action: "client.channel";
      clientId: string;
      channel: Channel;
      toChannel: Channel;
    };

/**
 * What `asked` does, as the start of a sentence: "Move Stable from
 * 26.11.39 to 26.11.40", "Pin Acme to 26.11.38", "Unpin Acme", "Move Acme
 * from Stable to Beta". `name` is the organization's name, when it's
 * about one.
 */
export const askedWords = (asked: AskedView, name: string): string => {
  if (asked.action === "channel.promote") {
    const channel = channelWords[asked.channel];
    return asked.fromReleaseId === null
      ? `Put ${channel} on ${asked.releaseId}`
      : `Move ${channel} from ${asked.fromReleaseId} to ${asked.releaseId}`;
  }
  if (asked.action === "client.pin") {
    return asked.releaseId === null
      ? `Unpin ${name}`
      : `Pin ${name} to ${asked.releaseId}`;
  }
  return `Move ${name} from ${channelWords[asked.channel]} to ${channelWords[asked.toChannel]}`;
};
