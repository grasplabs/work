import { clientConnectorLimits } from "@grasp-os/shared/client-connectors";
import { describe, expect, it } from "vite-plus/test";

import pipedrive from "../../connect/test/fixtures/pipedrive/connector.ts";
import { mockIdp } from "./idp.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";

// The company's own connectors over `session.clientConnectors`, and a
// connector's draft checked through `drafts.check`, from their threat
// model: only the company's admins and builders create, list, read or
// delete one; a spec is read only in the sandbox, and one that gives no
// tools creates nothing; a draft is checked as its code, its spec left
// out, and says what is wrong in words its builder can act on.
// Pipedrive's fixture is the connector of record, its spec beside it.

const idp = mockIdp();

/** Reading specs and checking code in the sandbox can be slow on CI. */
const sandboxTime = { timeout: 120_000 };

const fixtureFolder = "../../connect/test/fixtures/pipedrive/";

/** Pipedrive's fixture, as its files: its code and its spec. */
const fixture = import.meta.glob<string>(
  "../../connect/test/fixtures/pipedrive/**/*.{ts,yaml}",
  { query: "?raw", import: "default", eager: true }
);

/** The fixture's file `name`. */
const fixtureFile = (name: string): string => {
  const text = fixture[`${fixtureFolder}${name}`];
  if (text === undefined) {
    throw new Error(`No ${name} in Pipedrive's fixture.`);
  }
  return text;
};

/** Pipedrive's spec, as its vendor publishes it, and where. */
const spec = fixtureFile("openapi.yaml");

/** The company's connectors titled `title`, as `builder` lists them: their titles. */
const titlesOf = async (
  builder: Awaited<ReturnType<typeof signedInApi>>,
  title: string
): Promise<string[]> => {
  const listed = await builder.api.clientConnectors.list();
  return listed.flatMap((each) => (each.title === title ? [each.title] : []));
};
const specUrl = pipedrive.declaration.openapi?.url ?? "";

describe("the company's own connectors", () => {
  it("are created, listed, read and deleted by a builder, newest first", async () => {
    const ada = await signedInApi(idp, "builder");
    const first = await ada.api.clientConnectors.create(`Stock ${unique()}`);
    const second = await ada.api.clientConnectors.create(`Orders ${unique()}`);
    const mine = new Set([first.id, second.id]);
    const listed = async () => {
      const all = await ada.api.clientConnectors.list();
      return all.filter(({ id }) => mine.has(id)).map(({ id }) => id);
    };

    const before = await listed();
    const read = await ada.api.clientConnectors.get(first.id);
    await ada.api.clientConnectors.delete(first.id);

    expect({
      before,
      read,
      after: await listed(),
      gone: await outcome(ada.api.clientConnectors.get(first.id)),
    }).toStrictEqual({
      before: [second.id, first.id],
      read: {
        id: first.id,
        title: first.title,
        createdBy: ada.userId,
        createdAt: first.createdAt,
      },
      after: [second.id],
      gone: "connector.not_found",
    });
  });

  it("are refused to someone who doesn't build, a spec included before it is read", async () => {
    const ada = await signedInApi(idp, "builder");
    const made = await ada.api.clientConnectors.create(`Stock ${unique()}`);
    const user = await signedInApi(idp, "user");

    await expect(
      Promise.all([
        outcome(user.api.clientConnectors.list()),
        outcome(user.api.clientConnectors.get(made.id)),
        outcome(user.api.clientConnectors.create("Mine")),
        outcome(
          user.api.clientConnectors.createFromSpec({
            title: "Mine",
            spec,
            url: specUrl,
          })
        ),
        outcome(user.api.clientConnectors.delete(made.id)),
      ])
    ).resolves.toStrictEqual(Array.from({ length: 5 }, () => "role.forbidden"));
  });

  it(
    "is created from a vendor's spec with its tools generated beside it, and checked once its builder writes it",
    sandboxTime,
    async () => {
      const ada = await signedInApi(idp, "builder");

      const made = await ada.api.clientConnectors.createFromSpec({
        title: "Pipedrive",
        spec,
        url: specUrl,
        scheme: "api_key",
        reach: "company",
      });
      if (!made.ok) {
        throw new Error(made.problems.map(({ message }) => message).join("\n"));
      }
      const subject = { kind: "connector" as const, id: made.connector.id };
      const created = await ada.api.drafts.files(subject);
      const { revision } = await ada.api.drafts.get(subject);
      const unwritten = await ada.api.drafts.check(subject);
      const written = await ada.api.drafts.write(subject, revision, {
        "connector.ts": fixtureFile("connector.ts"),
        "deals-sync.ts": fixtureFile("deals-sync.ts"),
      });
      const checked = await ada.api.drafts.check(subject);

      expect({
        title: made.connector.title,
        tools: made.tools > 0,
        files: Object.keys(created).toSorted(),
        specAsGiven: created["openapi.yaml"] === spec,
        toolsAsTheRepoMadeThem:
          created["tools.gen.ts"] === fixtureFile("tools.gen.ts"),
        unwritten,
        checked,
      }).toStrictEqual({
        title: "Pipedrive",
        tools: true,
        files: ["openapi.yaml", "tools.gen.ts"],
        specAsGiven: true,
        toolsAsTheRepoMadeThem: true,
        unwritten: {
          revision,
          passed: false,
          problems: [
            {
              at: null,
              line: null,
              message: "Its entry, connector.ts, isn't among its files.",
            },
          ],
        },
        checked: { revision: written.revision, passed: true, problems: [] },
      });
    }
  );

  it(
    "says where its code is wrong, by file and line",
    sandboxTime,
    async () => {
      const ada = await signedInApi(idp, "builder");
      const made = await ada.api.clientConnectors.create(`Stock ${unique()}`);
      const subject = { kind: "connector" as const, id: made.id };
      await ada.api.drafts.write(subject, 0, {
        "connector.ts": [
          'import { defineConnector } from "@grasp-os/sdk/connector";',
          "",
          "export const title: string = 42;",
          "export default defineConnector;",
          "",
        ].join("\n"),
      });

      const checked = await ada.api.drafts.check(subject);

      expect({
        passed: checked.passed,
        placed: checked.problems.map(
          ({ at, line }) => `${at ?? ""}@${line ?? ""}`
        ),
      }).toStrictEqual({ passed: false, placed: ["connector.ts@3"] });
    }
  );

  it(
    "is not created from a spec that gives no tools, and says what is wrong with it",
    sandboxTime,
    async () => {
      const ada = await signedInApi(idp, "builder");
      const title = `Broken ${unique()}`;

      const made = await ada.api.clientConnectors.createFromSpec({
        title,
        spec: "openapi: 3.1.0\ninfo: [\n",
        url: "https://api.example.test/openapi.yaml",
      });
      const listed = await ada.api.clientConnectors.list();

      expect({
        ok: made.ok,
        problems: made.ok ? [] : made.problems,
        created: listed.some((each) => each.title === title),
        plainUrl: await outcome(
          ada.api.clientConnectors.createFromSpec({
            title,
            spec,
            url: "http://api.example.test/openapi.yaml",
          })
        ),
      }).toStrictEqual({
        ok: false,
        problems: [
          {
            at: null,
            line: null,
            message:
              "The spec can't be read as JSON or YAML. Check that it is the whole spec, as it was published, and try again. It stops making sense at line 3, column 1.",
          },
        ],
        created: false,
        plainUrl: "connector.invalid",
      });
    }
  );

  it(
    "is not created from a spec whose tools take it past what a draft holds, nor from an address or a scheme connect's build would refuse",
    sandboxTime,
    async () => {
      const ada = await signedInApi(idp, "builder");
      const title = `Pipedrive ${unique()}`;
      // As long as a draft's files may be together, and still Pipedrive's
      // spec: its tools are more.
      const padded = spec.padEnd(clientConnectorLimits.totalLength, " ");
      const tried = async (overrides: Record<string, unknown>) =>
        await outcome(
          ada.api.clientConnectors.createFromSpec({
            title,
            spec,
            url: specUrl,
            ...overrides,
          })
        );

      expect({
        padded: await tried({ spec: padded }),
        longUrl: await tried({
          url: `https://api.example.test/${"a".repeat(2048)}`,
        }),
        spacedScheme: await tried({ scheme: "api key" }),
        titles: await titlesOf(ada, title),
      }).toStrictEqual({
        padded: "connector.too_large",
        longUrl: "connector.invalid",
        spacedScheme: "connector.invalid",
        titles: [],
      });
    }
  );
});
