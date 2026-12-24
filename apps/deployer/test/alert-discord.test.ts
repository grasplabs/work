import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import type { AlertEvent } from "../src/alerts/alert.ts";
import { discordPostsOf, embedOf } from "../src/alerts/discord.ts";
import type { DiscordEmbed } from "../src/alerts/discord.ts";
import { cardOf, messageOf, testMessageOf } from "../src/alerts/message.ts";
import type { AlertFacts, AlertOrganization } from "../src/alerts/message.ts";

const red = 0xed_42_45;
const green = 0x57_f2_87;
const grey = 0x99_aa_b5;

const failedAt = new Date("2026-11-28T07:33:12.000Z");
const recoveredAt = new Date("2026-11-28T09:23:40.000Z");
const link = "https://admin.grasp.test/organizations/acme/setup";
const acme: AlertOrganization = { name: "Acme" };

/** The env a message is built for: staging, on its own hostname. */
const staging = { ...env, STAGE: "staging", ADMIN_HOST: "admin.grasp.test" };

/** An alert of `event`, as a delivery lays it out: Acme's, on staging. */
const factsOf = (
  event: AlertEvent,
  given: Partial<AlertFacts> = {}
): AlertFacts => ({
  event,
  organization: "clientId" in event ? acme : null,
  at: failedAt,
  toldAt: given.at ?? failedAt,
  link,
  stage: "staging",
  test: false,
  ...given,
});

/** The card Discord shows of `facts`, alone. */
const embed = (facts: AlertFacts): DiscordEmbed => embedOf(cardOf([facts]));

const deployFailed: AlertEvent = {
  kind: "deploy_failed",
  clientId: "acme",
  releaseId: "26.11.7",
  code: "d1_migration_failed",
};

/** `text` as Discord shows it: each escape its character. */
const shown = (text: string) =>
  text.replaceAll(/\\(?<character>.)/gu, "$<character>");

/**
 * Whether `text` has a character Discord's markdown reads that isn't
 * escaped, but in the timestamps the card writes itself.
 */
const unescaped = (text: string) =>
  /[*_~`|<>#+\-[\]()@:]/u.test(
    text.replaceAll(/<t:\d+:[tf]>/gu, "").replaceAll(/\\./gu, "")
  );

/** `embed` as a reader sees it: its title, description and fields unescaped. */
const read = ({ title, description, fields, color, url }: DiscordEmbed) => ({
  title: shown(title),
  description: shown(description),
  fields: fields.map(({ name, value }) => `${name}: ${shown(value)}`),
  color,
  url,
});

/** A failed import of release `releaseId`, refused for `code` or failing with `message`. */
const importFailed = (
  releaseId: string,
  given: {
    code?:
      | "manifest_too_large"
      | "storage_read_failed"
      | "proof_invalid"
      | "proof_missing";
    message?: string;
    retryAt?: number;
  } = {}
): AlertEvent => ({
  kind: "import_failed",
  releaseId,
  message: "failed",
  // The run started at 07:33:00, and tries it again 50 s later.
  retryAt: Date.UTC(2026, 10, 28, 7, 33, 50),
  ...given,
});

/** The timestamps in `text`. */
const tags = (text: string) => text.match(/<t:\d+:[tf]>/gu);

/** The characters of `card` Discord counts toward a message's total. */
const weight = (card: DiscordEmbed) =>
  card.title.length +
  card.description.length +
  card.fields.reduce(
    (sum, { name, value }) => sum + name.length + value.length,
    0
  );

/** The link of each embed of each post in `posts`. */
const links = (posts: ReturnType<typeof discordPostsOf>) =>
  posts.map(({ embeds }) => embeds.map(({ url }) => url));

const whyOf = (code: string) =>
  read(embed(factsOf({ ...deployFailed, code }))).description.split("\n\n")[0];

const recovered = (releaseId: string, minutes: number) =>
  factsOf(
    {
      kind: "imported",
      releaseId,
      failedAt: recoveredAt.getTime() - minutes * 60_000,
    },
    { at: recoveredAt, link: null }
  );

describe("the Discord alert card", () => {
  it("says a release the import refused for good for its manifest's size in plain words, its code beside it, and that it won't be tried again", () => {
    const card = embed(
      factsOf(
        {
          kind: "import_refused",
          releaseId: "26.11.952",
          code: "manifest_too_large",
          message:
            "releases/26.11.952/manifest.json is 1636315 bytes; expected at most 1900000",
        },
        { link: "https://admin.grasp.test/platform/releases" }
      )
    );

    expect(read(card)).toStrictEqual({
      title: "Release won't import: 26.11.952",
      description: [
        "26.11.952 didn't import at <t:1795851192:t>, and won't be tried again. Its manifest is larger than the 1.9 MB a manifest may be.",
        "Trying again won't change this, as a published release never changes, and later releases still import. Someone needs to make the manifest smaller, or raise the import's limit, and publish a new release.",
        "[Open in the admin dashboard](https://admin.grasp.test/platform/releases)",
      ].join("\n\n"),
      fields: ["Code: `manifest_too_large`", "Stage: staging"],
      color: red,
      url: "https://admin.grasp.test/platform/releases",
    });
    // No footer and no timestamp: Discord shows when the message came.
    expect(Object.keys(card)).toStrictEqual([
      "title",
      "description",
      "url",
      "color",
      "fields",
    ]);
  });

  it("says a refusal that may pass by itself is tried again, from about the minute its next try starts", () => {
    const card = read(
      embed(factsOf(importFailed("26.11.952", { code: "storage_read_failed" })))
    );

    expect(card.description.split("\n\n").slice(0, 2)).toStrictEqual([
      "26.11.952 didn't import at <t:1795851192:t>. The release storage (R2) failed a read 4 times in a row.",
      "It is tried again automatically, from about <t:1795851240:t> and then less often. Until it imports, no release channel gets it: if the reason won't pass by itself, someone needs to fix it.",
    ]);
  });

  it("says what someone needs to do for a release without its proofs while it's tried again", () => {
    const card = read(
      embed(factsOf(importFailed("26.11.952", { code: "proof_missing" })))
    );

    expect(card.description.split("\n\n")[1]).toBe(
      "It is tried again automatically, from about <t:1795851240:t> and then less often. Until it imports, no release channel gets it: if the reason won't pass by itself, someone needs to fix it. If it's Grasp's, someone needs to put its proofs back: in production, running the Promote release workflow again does. If it isn't, someone needs to find out who wrote it to the releases bucket; releases are published only by CI and the Promote release workflow."
    );
  });

  it("says the next try once for releases told together, from the earliest", () => {
    const card = read(
      embedOf(
        cardOf([
          factsOf(importFailed("26.11.952", { message: "a" })),
          factsOf(
            importFailed("26.11.953", {
              message: "b",
              retryAt: Date.UTC(2026, 10, 28, 7, 35, 50),
            })
          ),
        ])
      )
    );

    expect(card.description.split("\n\n")[1]).toBe(
      "It is tried again automatically, from about <t:1795851240:t> and then less often. Until it imports, no release channel gets it: if the reason won't pass by itself, someone needs to fix it."
    );
  });

  it("says which claim of a release's proof failed, so staff need no log to act", () => {
    const card = read(
      embed(
        factsOf(
          importFailed("26.11.954", {
            code: "proof_invalid",
            message:
              'The ci proof names environment "stephen-eval"; expected "staging"',
          })
        )
      )
    );

    expect(card.description.split("\n\n")[0]).toBe(
      "26.11.954 didn't import at <t:1795851192:t>. Its proof from GitHub doesn't hold: it isn't signed by GitHub, or it vouches for another release, repository, branch or workflow. It may not be Grasp's. What failed: The ci proof names environment \"stephen-eval\"; expected \"staging\"."
    );
    expect(card.fields).toContain("Code: `proof_invalid`");
  });

  it("says a failure the import didn't name by its message, with no code", () => {
    const card = embed(
      factsOf({
        kind: "import_failed",
        releaseId: "26.11.953",
        message: "Unexpected end of input",
        retryAt: failedAt.getTime() + 50_000,
      })
    );

    expect(read(card).description.split("\n\n")[0]).toBe(
      "26.11.953 didn't import at <t:1795851192:t>. It failed with this error: Unexpected end of input"
    );
    expect(read(card).fields).toStrictEqual(["Stage: staging"]);
  });

  it("says a release imported after failing in one sentence, with the stage alone beside it", () => {
    const card = embed(
      factsOf(
        {
          kind: "imported",
          releaseId: "26.11.952",
          failedAt: failedAt.getTime(),
        },
        { at: recoveredAt, link: null }
      )
    );

    expect(read(card)).toStrictEqual({
      title: "Release imported: 26.11.952",
      description:
        "26.11.952 imported at <t:1795857820:t>, after failing for 1 hour 50 minutes.\n\nNobody needs to do anything.",
      fields: ["Stage: staging"],
      color: green,
      url: undefined,
    });
  });

  it("says a recovery failed for under a minute when its failure seems later, as a clock that drifted has it", () => {
    const card = embed(
      factsOf({
        kind: "imported",
        releaseId: "26.11.7",
        failedAt: failedAt.getTime() + 60_000,
      })
    );

    expect(read(card).description.split("\n\n")[0]).toBe(
      "26.11.7 imported at <t:1795851192:t>, after failing for under a minute."
    );
  });

  it("puts releases of one kind on one card, a line each, with what they share", () => {
    const card = embedOf(
      cardOf([recovered("26.11.952", 110), recovered("26.11.953", 55)])
    );

    expect(read(card)).toStrictEqual({
      title: "Releases imported: 26.11.952, 26.11.953",
      description: [
        "26.11.952 imported at <t:1795857820:t>, after failing for 1 hour 50 minutes.\n26.11.953 imported at <t:1795857820:t>, after failing for 55 minutes.",
        "Nobody needs to do anything.",
      ].join("\n\n"),
      fields: ["Stage: staging"],
      color: green,
      url: undefined,
    });
  });

  it("says a failed deploy, why in the Setup page's words, and that someone retries it there", () => {
    expect(read(embed(factsOf(deployFailed)))).toStrictEqual({
      title: "Deploy failed: Acme",
      description: [
        "The deploy of 26.11.7 to Acme failed at <t:1795851192:t>. A database migration failed to apply: release a fix.",
        "Someone needs to retry it on its Setup page once what stopped it is fixed.",
        `[Open in the admin dashboard](${link})`,
      ].join("\n\n"),
      fields: [
        "Organization ID: `acme`",
        "Code: `d1_migration_failed`",
        "Stage: staging",
      ],
      color: red,
      url: link,
    });
  });

  it.each([
    {
      code: "run_ended",
      why: "Its run ended without recording how the deploy went: retry it, and look at the run's logs if it fails again.",
      next: "Someone needs to retry it on its Setup page once what stopped it is fixed.",
    },
    {
      code: "run_not_created",
      why: "Its run couldn't be started, for a reason in the platform. It's tried again by itself.",
      next: "It failed for a reason in the platform, not in the release: the rollout tries it again by itself, and sets it aside, with an alert of its own, if it keeps failing. Nobody needs to do anything yet.",
    },
    {
      code: "not_active",
      why: "The organization isn't active any more, so nothing was changed.",
      next: "Someone needs to retry it on its Setup page once what stopped it is fixed.",
    },
  ])(
    "says a deploy that stopped with $code in words of its own",
    ({ code, why, next }) => {
      const { description, fields } = read(
        embed(factsOf({ ...deployFailed, code }))
      );

      expect({
        description: description.split("\n\n").slice(0, 2),
        fields,
      }).toStrictEqual({
        description: [
          `The deploy of 26.11.7 to Acme failed at <t:1795851192:t>. ${why}`,
          next,
        ],
        fields: [
          "Organization ID: `acme`",
          `Code: \`${code}\``,
          "Stage: staging",
        ],
      });
    }
  );

  it("names the secret a deploy stopped without in its words, with its bare code beside them", () => {
    const { description, fields } = read(
      embed(
        factsOf({
          ...deployFailed,
          code: "store_secret_missing: CLOUDFLARE_DEPLOY_TOKEN",
        })
      )
    );

    expect({
      line: description.split("\n\n")[0],
      fields,
    }).toStrictEqual({
      line: "The deploy of 26.11.7 to Acme failed at <t:1795851192:t>. Secrets Store has no CLOUDFLARE_DEPLOY_TOKEN, so nothing was started: add it (Deploy platform copies the store's secrets from 1Password), then resume.",
      fields: [
        "Organization ID: `acme`",
        "Code: `store_secret_missing`",
        "Stage: staging",
      ],
    });
  });

  it("names the secret a restore couldn't start without in its words, with the restore's bare code beside them", () => {
    const { description, fields } = read(
      embed(
        factsOf({
          kind: "restore_failed",
          clientId: "acme",
          releaseId: "26.11.7",
          code: "d1_migration_failed",
          restoreCode: "store_secret_missing: CLOUDFLARE_DEPLOY_TOKEN",
        })
      )
    );

    expect({
      line: description.split("\n\n")[0],
      fields,
    }).toStrictEqual({
      line: "The deploy of 26.11.7 to Acme failed at <t:1795851192:t>. A database migration failed to apply: release a fix. Putting the previous release back failed too. Secrets Store has no CLOUDFLARE_DEPLOY_TOKEN, so nothing was started: add it (Deploy platform copies the store's secrets from 1Password), then resume.",
      fields: [
        "Organization ID: `acme`",
        "Code: `d1_migration_failed`",
        "Restore code: `store_secret_missing`",
        "Stage: staging",
      ],
    });
  });

  it("says a deploy that failed on a platform fault is tried again by the rollout, and nobody needs to act yet", () => {
    const card = read(
      embed(factsOf({ ...deployFailed, code: "cloudflare_429_971" }))
    );

    expect(card.description.split("\n\n")[1]).toBe(
      "It failed for a reason in the platform, not in the release: the rollout tries it again by itself, and sets it aside, with an alert of its own, if it keeps failing. Nobody needs to do anything yet."
    );
  });

  it("writes a time with its date unless it's the alert's own moment or a next try within 12 hours, whatever the reader's zone", () => {
    // Just before midnight UTC: the next try is after it, the rollout's
    // start an hour before, on the same day.
    const at = new Date("2026-11-28T23:59:30.000Z");
    const next = read(
      embed(
        factsOf(
          importFailed("26.11.952", {
            code: "storage_read_failed",
            retryAt: Date.UTC(2026, 10, 29, 0, 0, 20),
          }),
          { at }
        )
      )
    );
    const later = read(
      embed(
        factsOf(
          importFailed("26.11.952", {
            code: "storage_read_failed",
            retryAt: at.getTime() + 13 * 3_600_000,
          }),
          { at }
        )
      )
    );
    const halted = read(
      embed(
        factsOf(
          {
            kind: "rollout_halted",
            rolloutId: "r-1",
            channel: "stable",
            releaseId: "26.11.7",
            done: 1,
            failed: 3,
            since: at.getTime() - 3_600_000,
          },
          { at }
        )
      )
    );

    expect({
      next: tags(next.description),
      later: tags(later.description),
      halted: tags(halted.description),
    }).toStrictEqual({
      next: ["<t:1795910370:t>", "<t:1795910460:t>"],
      later: ["<t:1795910370:t>", "<t:1795957200:f>"],
      halted: ["<t:1795910370:t>", "<t:1795906770:f>"],
    });
  });

  it("says each other kind plainly: what happened, when, why, and whether someone must act", () => {
    const kinds: AlertFacts[] = [
      factsOf({
        kind: "deployed",
        clientId: "acme",
        releaseId: "26.11.8",
        failedAt: failedAt.getTime() - 192 * 60_000,
      }),
      factsOf({
        kind: "restore_refused",
        clientId: "acme",
        releaseId: "26.11.7",
        code: "probe_release_mismatch",
        restoreCode: "rollback_past_chat_storage",
      }),
      factsOf({
        kind: "restore_failed",
        clientId: "acme",
        releaseId: "26.11.7",
        code: "probe_binding_unanswered",
        detail:
          "The database DB and the connector service's database DB didn't answer the health check after the deploy.",
        restoreCode: "probe_unanswered",
      }),
      factsOf({
        kind: "deploy_failed",
        clientId: "acme",
        releaseId: "26.11.7",
        code: "probe_binding_unanswered",
        detail:
          "The App sandbox LOADER didn't answer the health check after the deploy.",
        restored: true,
        runs: "26.11.6",
      }),
      factsOf({
        kind: "deploy_set_aside",
        clientId: "acme",
        releaseId: "26.11.7",
        code: "cloudflare_500_10013",
        since: failedAt.getTime() - 3_600_000,
      }),
      factsOf({
        kind: "rollout_halted",
        rolloutId: "r-1",
        channel: "stable",
        releaseId: "26.11.7",
        done: 1,
        failed: 3,
        since: Date.UTC(2026, 10, 27, 22, 10),
      }),
      factsOf({
        kind: "rollout_blocked",
        until: failedAt.getTime() + 5 * 60_000,
      }),
    ];

    expect(
      kinds.map((facts) => {
        const { title, description, fields, color } = read(embed(facts));
        return {
          title,
          description: description.split("\n\n").slice(0, 2),
          fields,
          color,
        };
      })
    ).toStrictEqual([
      {
        title: "Deploy recovered: Acme",
        description: [
          "Acme deployed 26.11.8 at <t:1795851192:t>, after failing for 3 hours 12 minutes.",
          "Nobody needs to do anything.",
        ],
        fields: ["Organization ID: `acme`", "Stage: staging"],
        color: green,
      },
      {
        title: "Urgent: deploy failed, restore refused: Acme",
        description: [
          "The deploy of 26.11.7 to Acme failed at <t:1795851192:t>. The signed health check was answered by a different release than the one just deployed, or reported no release. Going back to the previous release was refused. The release since changed how chats are stored, and the previous release can't read them, so the client stays where it is: release a fix instead.",
          "It was left as the failed deploy left it and may serve errors. Someone needs to release a fix to it now.",
        ],
        fields: [
          "Organization ID: `acme`",
          "Code: `probe_release_mismatch`",
          "Restore code: `rollback_past_chat_storage`",
          "Stage: staging",
        ],
        color: red,
      },
      {
        title: "Urgent: deploy and restore failed: Acme",
        description: [
          "The deploy of 26.11.7 to Acme failed at <t:1795851192:t>. The database DB and the connector service's database DB didn't answer the health check after the deploy. Putting the previous release back failed too. The new release didn't answer the signed health check after it went live. A release older than that check never answers it.",
          "It may serve nothing. Someone needs to look at its Setup page now.",
        ],
        fields: [
          "Organization ID: `acme`",
          "Code: `probe_binding_unanswered`",
          "Restore code: `probe_unanswered`",
          "Stage: staging",
        ],
        color: red,
      },
      {
        title: "Deploy failed, previous release back: Acme",
        description: [
          "The deploy of 26.11.7 to Acme failed at <t:1795851192:t>, and Grasp put 26.11.6 back. The App sandbox LOADER didn't answer the health check after the deploy.",
          "It runs the previous release, so nobody needs to act for it now. Someone needs to find out why the release failed. Later releases still go to it as usual.",
        ],
        fields: [
          "Organization ID: `acme`",
          "Code: `probe_binding_unanswered`",
          "Stage: staging",
        ],
        color: red,
      },
      {
        title: "Set aside from its rollout: Acme",
        description: [
          "Acme was set aside from the rollout of 26.11.7 at <t:1795851192:t>: its deploys kept failing for a reason in the platform, not in the release. Cloudflare failed a request the deploy needed, on its side.",
          "The rollout goes on without it. Someone needs to retry it on its Setup page, or resume the rollout, once what stopped it is fixed.",
        ],
        fields: [
          "Organization ID: `acme`",
          "Code: `cloudflare_500_10013`",
          "Stage: staging",
        ],
        color: red,
      },
      {
        title: "Rollout halted: Stable 26.11.7",
        description: [
          "The Stable rollout of 26.11.7 halted at <t:1795851192:t>: 3 organizations failed on it since <t:1795817400:f>, and 1 is done.",
          "Nothing new starts on Stable until someone resumes the rollout or promotes another release on the Platform page.",
        ],
        fields: ["Stage: staging"],
        color: red,
      },
      {
        title: "Rollouts paused: Cloudflare's rate limit",
        description: [
          "Cloudflare refused the deployer token at <t:1795851192:t> for making too many requests, so no organization starts deploying until <t:1795851492:f>.",
          "Deploys under way wait it out and go on by themselves. Nobody needs to do anything.",
        ],
        fields: ["Stage: staging"],
        color: red,
      },
    ]);
  });

  it("says what holds when it's told, for an alert that got through 23 hours later: a pause is over, and a setup stuck a day longer", () => {
    const late = { toldAt: new Date(failedAt.getTime() + 23 * 60 * 60_000) };
    const kinds = [
      factsOf(
        { kind: "rollout_blocked", until: failedAt.getTime() + 5 * 60_000 },
        late
      ),
      factsOf(
        {
          kind: "setup_needs_person",
          clientId: "acme",
          reason: "stuck",
          since: failedAt.getTime() - 45 * 60_000,
        },
        late
      ),
    ];

    expect(
      kinds.map((facts) =>
        read(embed(facts)).description.split("\n\n").slice(0, 2)
      )
    ).toStrictEqual([
      [
        "Cloudflare refused the deployer token at <t:1795851192:f> for making too many requests, so no organization started deploying until <t:1795851492:f>.",
        "Nobody needs to do anything.",
      ],
      [
        "Acme still isn't set up, 23 hours 45 minutes after it was last started.",
        "Grasp keeps trying by itself. Someone needs to look at its Setup page.",
      ],
    ]);
  });

  it("says that setting an organization up needs a person, by why, and once it's set up", () => {
    const since = failedAt.getTime() - 45 * 60_000;
    const kinds: AlertFacts[] = [
      factsOf({
        kind: "setup_needs_person",
        clientId: "acme",
        reason: "stuck",
        code: "probe_unanswered",
        since,
      }),
      factsOf({
        kind: "setup_needs_person",
        clientId: "acme",
        reason: "needs_person",
        code: "resource_outside_jurisdiction",
        since,
      }),
      factsOf({
        kind: "setup_needs_person",
        clientId: "acme",
        reason: "release",
        code: "release_behind_migration",
        since,
      }),
      factsOf({
        kind: "setup_needs_person",
        clientId: "acme",
        reason: "not_started",
        code: "no_release",
        since,
      }),
      factsOf(
        { kind: "set_up", clientId: "acme", failedAt: since },
        { at: recoveredAt }
      ),
    ];

    expect(
      kinds.map((facts) => {
        const { title, description, color } = read(embed(facts));
        return {
          title,
          description: description.split("\n\n").slice(0, 2),
          color,
        };
      })
    ).toStrictEqual([
      {
        title: "Setup needs a person: Acme",
        description: [
          "Acme still isn't set up, 45 minutes after it was last started. The new release didn't answer the signed health check after it went live. A release older than that check never answers it.",
          "Grasp keeps trying by itself. Someone needs to look at its Setup page.",
        ],
        color: red,
      },
      {
        title: "Setup needs a person: Acme",
        description: [
          "Setting up Acme stopped at <t:1795851192:t> for something Grasp can't fix by itself. Cloudflare reports a resource outside the jurisdiction the inventory records.",
          "Someone needs to fix what its Setup page says, then press Retry now.",
        ],
        color: red,
      },
      {
        title: "Setup needs a person: Acme",
        description: [
          "Setting up Acme stopped at <t:1795851192:t>: its release can't go there. That release lacks a Durable Object migration the client's scripts ran, which they never go back past: pick a later release.",
          "It resumes by itself once a release that fixes this reaches its channel.",
        ],
        color: red,
      },
      {
        title: "Setup needs a person: Acme",
        description: [
          "Acme hasn't started being set up since <t:1795848492:f>.",
          "Not started: its channel has no release yet. Promote a release to it first, from Platform.",
        ],
        color: red,
      },
      {
        title: "Set up: Acme",
        description: [
          "Acme was set up at <t:1795857820:t>, after needing a person for 2 hours 35 minutes.",
          "Nobody needs to do anything.",
        ],
        color: green,
      },
    ]);
  });

  it("shows a code only when it is one: never an error's class name or a sentence", () => {
    const codes = [
      "Error",
      "TypeError",
      "The manifest is broken",
      "unexpected",
    ];

    expect(
      codes.map((code) =>
        read(embed(factsOf({ ...deployFailed, code }))).fields.find((field) =>
          field.startsWith("Code:")
        )
      )
    ).toStrictEqual([undefined, undefined, undefined, "Code: `unexpected`"]);
  });

  it("says why in the Setup page's words, never what a deploy stopped with word for word", () => {
    expect([
      whyOf("store_secret_missing: CLIENT_KEY"),
      whyOf("The manifest at r2://x is broken"),
    ]).toStrictEqual([
      "The deploy of 26.11.7 to Acme failed at <t:1795851192:t>. Secrets Store has no CLIENT_KEY, so nothing was started: add it (Deploy platform copies the store's secrets from 1Password), then resume.",
      "The deploy of 26.11.7 to Acme failed at <t:1795851192:t>. The deploy stopped on an error it didn't expect: the admin Worker's logs in Cloudflare from then say what it was.",
    ]);
  });

  it("marks a test three ways: its title, grey, and its first line", () => {
    const card = embed(factsOf(deployFailed, { test: true }));

    expect({
      title: card.title,
      color: card.color,
      first: card.description.split("\n")[0],
    }).toStrictEqual({
      title: "Test: Deploy failed: Acme",
      color: grey,
      first:
        "**A test, sent by hand from the admin dashboard: no organization is affected and nothing failed.**",
    });
  });

  it("shows an organization's name as typed, on one line: nothing in it formats, pings or links", () => {
    const hostile = [
      "@everyone",
      "@here",
      "**bold** __under__ ~~gone~~ ||spoiler||",
      "[x](http://evil.test)",
      "https://evil.test/path",
      "<@123456789> <#987654321> <t:0:R> <:emoji:1>",
      "`code` ```block```",
      "# heading",
      "> quote",
      "- list",
      "back\\slash",
      "two\nlines\r\nand\ttabs",
      "‮reversed‬ order",
    ];
    const cards = hostile.map((name) => {
      const card = embed(factsOf(deployFailed, { organization: { name } }));
      const [line = ""] = card.description.split("\n\n");
      return {
        title: card.title.slice("Deploy failed: ".length),
        line,
      };
    });

    expect(
      cards.map(({ title, line }) => ({
        title: [shown(title), unescaped(title)],
        line: unescaped(line),
      }))
    ).toStrictEqual(
      hostile.map((name) => {
        const one = name.replaceAll(/[\s‪-‮]+/gu, " ").trim();
        return { title: [one, false], line: false };
      })
    );
    expect(cards[0]?.title).toBe("\\@everyone");
    expect(cards[3]?.title).toBe("\\[x\\]\\(http\\://evil.test\\)");
  });

  it("shows an id as inline code on one line, a backtick in it unable to end it, and escapes what isn't a code in the line", () => {
    const card = embed(
      factsOf({
        ...deployFailed,
        clientId: "`@everyone` <@1>\nmore",
        code: "`x`_y",
      })
    );

    expect({
      id: card.fields[0]?.value,
      line: unescaped(card.description.split("\n\n")[0] ?? ""),
    }).toStrictEqual({ id: "`ˋ@everyoneˋ <@1> more`", line: false });
  });

  it("cuts a title at Discord's limit, never inside an escape", () => {
    const long = embed(
      factsOf(deployFailed, { organization: { name: "a".repeat(2000) } })
    );
    const escaped = embed(
      factsOf(deployFailed, {
        organization: { name: "*".repeat(2000) },
        test: true,
      })
    );

    expect({
      title: [long.title.length, long.title.endsWith("a…")],
      escapedTitle: [
        escaped.title.length <= 256,
        escaped.title.startsWith("Test: Deploy failed: \\*"),
        escaped.title.endsWith("\\*…"),
      ],
    }).toStrictEqual({
      title: [256, true],
      escapedTitle: [true, true, true],
    });
  });

  it("cuts a line at 1,000 characters as a whole, never inside an escape", () => {
    const card = embed(
      factsOf(deployFailed, { organization: { name: "*".repeat(2000) } })
    );
    const [line = ""] = card.description.split("\n\n");

    expect([line.length <= 1000, line.endsWith("\\*…")]).toStrictEqual([
      true,
      true,
    ]);
  });

  it("tells every one of many long alerts, in as many cards and posts as keep within Discord's limits", () => {
    const releases = Array.from(
      { length: 20 },
      (_, index) => `26.11.${900 + index}`
    );
    const [first, ...rest] = releases.map((releaseId) =>
      factsOf(importFailed(releaseId, { message: "m".repeat(300) }))
    );
    if (first === undefined) {
      throw new Error("expected alerts");
    }
    const posts = discordPostsOf(messageOf(staging, [first, ...rest]));
    const embeds = posts.flatMap(({ embeds: cards }) => cards);

    expect({
      several: [posts.length > 1, embeds.length > 1],
      told: embeds
        .flatMap(
          ({ description }) => description.split("\n\n")[0]?.split("\n") ?? []
        )
        .map((line) => shown(line).split(" ", 1)[0]),
      within: [
        embeds.every(({ description }) => description.length <= 4096),
        posts.every(
          ({ embeds: cards }) =>
            cards.length <= 10 &&
            cards.reduce((sum, card) => sum + weight(card), 0) <= 6000
        ),
      ],
      titles: embeds.every(
        ({ title }) =>
          title.startsWith("Releases didn't import: ") ||
          title.startsWith("Release didn't import: ")
      ),
    }).toStrictEqual({
      several: [true, true],
      told: releases,
      within: [true, true],
      titles: true,
    });
  });

  it("never gives two embeds of one post the same link, as Discord would show only the first", () => {
    // A full card and a short last one, which share a post.
    const [first, ...rest] = Array.from({ length: 11 }, (_, index) =>
      factsOf(
        importFailed(`26.11.${900 + index}`, { message: "m".repeat(300) })
      )
    );
    if (first === undefined) {
      throw new Error("expected alerts");
    }
    const split = discordPostsOf(messageOf(staging, [first, ...rest]));
    const sample = discordPostsOf(testMessageOf(staging, failedAt));

    expect({
      shared: split.some(({ embeds }) => embeds.length > 1),
      split: links(split).every(
        (urls) =>
          new Set(urls.filter((url) => url !== undefined)).size ===
          urls.filter((url) => url !== undefined).length
      ),
      // The first embed of each post still links its title.
      firsts: links(split).map(([url]) => url),
      sample: links(sample),
      // Every embed still ends with the link.
      described: split
        .flatMap(({ embeds }) => embeds)
        .every(({ description }) =>
          description.endsWith(`[Open in the admin dashboard](${link})`)
        ),
    }).toStrictEqual({
      shared: true,
      split: true,
      firsts: split.map(() => link),
      sample: [
        [
          "https://admin.grasp.test/platform/maintenance#alerts",
          "https://admin.grasp.test/platform/maintenance?sample=recovery#alerts",
        ],
      ],
      described: true,
    });
  });

  it("writes mail's subject on one line, an organization's name with a line break in it too", () => {
    const message = messageOf(staging, [
      factsOf(deployFailed, {
        organization: { name: "Acme\r\nBcc: someone@evil.test" },
      }),
    ]);

    expect(message.subject).toBe(
      "[staging] Deploy failed: Acme Bcc: someone@evil.test"
    );
  });
});
