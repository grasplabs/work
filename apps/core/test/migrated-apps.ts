import { definitionManifest } from "@grasp-os/runtime/definition";
import { schemaHash } from "@grasp-os/runtime/host";
import type { Identity } from "@grasp-os/shared/rpc";
import { storedFieldsSchema } from "@grasp-os/shared/stores";
import type { StoreFields } from "@grasp-os/shared/stores";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";

import { openStore } from "../src/data-stores/data-stores.ts";
import type { OpenStore } from "../src/data-stores/data-stores.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { commitDefined } from "./apps.ts";
import { makeLive } from "./live-version.ts";
import { commit } from "./notes-stores.ts";
import { appWith, seal } from "./sealed-apps.ts";
import type { Fixture } from "./sealed-apps.ts";
import { newRecordId } from "./store-schemas.ts";

// A Notes App whose next version migrates its notes with an explicit
// migration (spec 17.2): the fixtures of custom-migration-runs.test.ts.

const placeholder = "0".repeat(64);

/**
 * The Notes App's definition with notes of `fields`, which its values.ts
 * exports as `noteFields` for its migrations.
 */
export const notesOfFields = (
  fields: Readonly<Record<string, string>>
): TestApp =>
  testApp(
    {
      tables: {
        notes: { fields, access: { read: "owner", write: "owner" } },
      },
    },
    {
      "values.ts": `import { v } from "@grasp-os/sdk/app";

export const noteFields = {
${Object.entries(fields)
  .map(([name, type]) => `  ${name}: ${type},`)
  .join("\n")}
};
`,
    }
  );

const title = "v.string().min(1).max(200)";

/** Notes of a title. */
export const v1Files = notesOfFields({ title });

/** Notes of a title and a category. */
export const v2Files = notesOfFields({
  title,
  category: 'v.enum(["launch", "general"])',
});

/** A fixture `deriving` passes: a launch note gets the launch category. */
export const passingFixtures = `[
    { row: { title: "launch day" }, expect: { title: "launch day", category: "launch" } },
    { row: { title: "Note" } },
  ]`;

/** The migration from `fromSchema` to `toSchema`, transforming with `handler`. */
export const migrationFile = (
  fromSchema: string,
  toSchema: string,
  handler: string,
  fixtures = passingFixtures
): string => `import { defineMigration, v } from "@grasp-os/sdk/app";
import { noteFields } from "../../values.ts";

export default defineMigration({
  name: "derive-category",
  table: "notes",
  fromSchema: ${JSON.stringify(fromSchema)},
  toSchema: ${JSON.stringify(toSchema)},
  input: v.object({ title: noteFields.title }),
  output: v.object(noteFields),
  fixtures: ${fixtures},
  handler: ${handler},
});
`;

export const deriving = `(ctx, row) => ({
  ...row,
  category: row.title.includes("launch") ? "launch" : "general",
})`;

/** The version's files that migrate to `toSchema` with `handler`. */
export const migratedFiles = (
  fromSchema: string,
  toSchema: string,
  handler: string,
  fixtures = passingFixtures,
  schema = v2Files
): TestApp =>
  withFiles(schema, {
    "server/migrations/derive-category.ts": migrationFile(
      fromSchema,
      toSchema,
      handler,
      fixtures
    ),
  });

/** Notes of a title and a category of type `category`. */
export const categorized = (category: string): TestApp =>
  notesOfFields({ title, category });

/** The hash of the schema the definition of `files` declares. */
export const schemaOf = async (files: TestApp): Promise<string> =>
  await schemaHash(definitionManifest(files.definition).schema);

/** A launch note's fixture, expecting the category `expected`. */
export const launchFixture = (expected: string): string =>
  `[{ row: { title: "Launch", category: "launch" }, expect: { title: "Launch", category: ${JSON.stringify(expected)} } }]`;

/**
 * Notes whose text category, in `from`, narrows to `launch` or `general`
 * in `to` (`categorized`), by a migration `narrowing` run on `fixtures`:
 * `to` with its migration.
 */
export const narrowed = async (
  from: TestApp,
  to: TestApp,
  fixtures = launchFixture("launch")
): Promise<TestApp> =>
  withFiles(to, {
    "server/migrations/narrowing.ts": `import { defineMigration, v } from "@grasp-os/sdk/app";
import { noteFields } from "../../values.ts";

export default defineMigration({
  name: "narrowing",
  table: "notes",
  fromSchema: ${JSON.stringify(await schemaOf(from))},
  toSchema: ${JSON.stringify(await schemaOf(to))},
  input: v.object({ title: noteFields.title, category: v.string() }),
  output: v.object(noteFields),
  fixtures: ${fixtures},
  handler: (ctx, row) => ({
    ...row,
    category: row.category === "launch" ? "launch" : "general",
  }),
});
`,
  });

/** The code and details of what `work` threw. */
export const refusalOf = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch (error) {
    if (typeof error !== "object" || error === null) {
      return { code: undefined, details: undefined };
    }
    const code: unknown = Reflect.get(error, "code");
    const details: unknown = Reflect.get(error, "details");
    return { code, details };
  }
  return { code: "ok", details: undefined };
};

/** The schema hash a seal's refusal names. */
export const namedSchema = (details: unknown): string => {
  const toSchema: unknown =
    typeof details === "object" && details !== null
      ? Reflect.get(details, "toSchema")
      : undefined;
  if (typeof toSchema !== "string") {
    throw new TypeError("The seal named no schema hash");
  }
  return toSchema;
};

/** Every note's fields and revision. */
export const notesOf = async (
  store: OpenStore
): Promise<{ fields: StoreFields; revision: number }[]> =>
  await runInDurableObject(
    env.DATA_STORES.getByName(store.id),
    (_instance, state) =>
      state.storage.sql
        .exec<{ value: string; revision: number }>(
          "SELECT value_json AS value, revision FROM sdk_records"
        )
        .toArray()
        .map(({ value, revision }) => ({
          fields: storedFieldsSchema.parse(JSON.parse(value)),
          revision,
        }))
  );

/**
 * Notes sealed as version 1 holding `count` notes, then version 3
 * migrating them with `handler` sealed (version 2 learned the schema hash
 * from the seal's refusal): the release whose store now runs it.
 */
export const migrated = async (
  count: number,
  handler: string,
  {
    extra = {},
    firstCurrent = false,
    fixtures = passingFixtures,
    owner,
    start = v1Files,
    next = v2Files,
  }: {
    extra?: Record<string, string>;
    firstCurrent?: boolean;
    fixtures?: string;
    /** Who creates the App and writes its notes: a new builder unless given. */
    owner?: Identity;
    /** The files the notes start under: `v1Files` unless given. */
    start?: TestApp;
    /** The files the migration migrates to: `v2Files` unless given. */
    next?: TestApp;
  } = {}
) => {
  const fixture: Fixture = await appWith(start, "Notes", owner);
  const first = await seal(fixture);
  if (firstCurrent) {
    await makeLive(env, fixture.owner, fixture.app, 1);
  }
  const store = await openStore(env, fixture.store);
  const fromSchema = first.manifest.schemaHash;
  for (let index = 0; index < count; index += 1) {
    // One commit after the other, as a person's would be.
    // oxlint-disable-next-line no-await-in-loop -- see above
    await commit(
      store,
      fromSchema,
      [
        {
          op: "insert",
          table: "notes",
          id: newRecordId(),
          fields: {
            title: index % 3 === 0 ? `launch ${index}` : `Note ${index}`,
          },
        },
      ],
      fixture.owner.userId
    );
  }
  await commitDefined(
    env,
    fixture.owner,
    fixture.app,
    withFiles(
      migratedFiles(fromSchema, placeholder, handler, fixtures, next),
      extra
    )
  );
  const refused = await refusalOf(async () => await seal(fixture, 2));
  const toSchema = namedSchema(refused.details);
  await commitDefined(
    env,
    fixture.owner,
    fixture.app,
    withFiles(
      migratedFiles(fromSchema, toSchema, handler, fixtures, next),
      extra
    )
  );
  const release = await seal(fixture, 3);
  return {
    fixture: { ...fixture, firstSchema: fromSchema },
    store,
    release,
  };
};
