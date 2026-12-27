import { ownEventTypes } from "@grasp-os/shared/connector-events";
import { i18n } from "@lingui/core";
import type { Messages } from "@lingui/core";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { messages as german } from "../locales/de/messages.po";
import { messages as spanish } from "../locales/es/messages.po";
import { messages as french } from "../locales/fr/messages.po";
import { messages as dutch } from "../locales/nl/messages.po";
import { eventNameOf } from "./event-names.ts";

// What an event says happened: the release's own events in the page's
// language, by their type; any other (a release connector's that Grasp
// doesn't word, a connector's made from a URL) as connect sent it or the
// trigger kept it, the same in every language.

describe(eventNameOf, () => {
  afterEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  const languages: [string, Messages][] = [
    ["en", {}],
    ["de", german],
    ["nl", dutch],
    ["es", spanish],
    ["fr", french],
  ];

  /** What `read` gives in each language. */
  const inEach = <T>(read: () => T): Record<string, T> =>
    Object.fromEntries(
      languages.map(([locale, messages]) => {
        i18n.loadAndActivate({ locale, messages });
        return [locale, read()];
      })
    );

  it("words each of the release's own events in the page's language, whatever words came with it", () => {
    const named = inEach(() =>
      ownEventTypes.map((type) => eventNameOf(type, "Kept words"))
    );

    expect({ english: named.en, dutch: named.nl }).toStrictEqual({
      english: [
        "New mail arrives in a mailbox",
        "A new file is created in a drive",
        "New mail arrives in a mailbox",
        "A new file is created in a shared drive",
      ],
      dutch: [
        "Er komt nieuwe e-mail binnen in een postvak",
        "Er wordt een nieuw bestand gemaakt op een schijf",
        "Er komt nieuwe e-mail binnen in een postvak",
        "Er wordt een nieuw bestand gemaakt op een gedeelde schijf",
      ],
    });
  });

  it("keeps any other event's words unchanged in every language, and none where it came with none", () => {
    const others = [
      ["sample-deals/deal.won", "A deal is won"],
      [`mcp_${"0".repeat(32)}/lead.created`, "A new lead is created"],
      ["m365.mail.received.v2", "New mail"],
      [null, "Kept words"],
      ["sample-deals/deal.won", null],
    ] as const;
    const named = inEach(() =>
      others.map(([type, words]) => eventNameOf(type, words))
    );

    expect(named).toStrictEqual(
      Object.fromEntries(
        languages.map(([locale]) => [
          locale,
          [
            "A deal is won",
            "A new lead is created",
            "New mail",
            "Kept words",
            null,
          ],
        ])
      )
    );
  });
});
