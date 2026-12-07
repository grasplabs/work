// Compile-time guarantees of the references and data model the host
// generates (spec 7.3, 8, 32.1), checked against the Notes fixture's
// generated modules: what a browser calls with them infers each
// function's arguments, return, kind, visibility and progress, written
// from its descriptors where it declares `returns` and from its own code
// otherwise, without a cast or a generic argument, and to exactly the
// types the server's own definitions infer; a record's type is exactly
// what a read of its table answers. This file is type-checked by
// `vp check` and never run: every `@ts-expect-error` below must stay an
// error.
import { expectTypeOf } from "vite-plus/test";

import type {
  AnyFunctionReference,
  FunctionArgs,
  Id,
  FunctionReference,
  ProgressOf,
  FunctionReturn,
} from "../src/app/index.ts";
import type { Doc as SdkDoc } from "../src/app/server.ts";
import type {
  Doc,
  Id as RecordId,
  TableNames,
} from "./notes/.grasp/dataModel.ts";
import type { workflows } from "./notes/server/_generated/api.ts";
import { api, permissions } from "./notes/server/_generated/api.ts";
import type { Doc as ServerDoc } from "./notes/server/_generated/dataModel.ts";
import { internal } from "./notes/server/_generated/internal.ts";
import type {
  count,
  create,
  exportAll,
  get,
  list,
  remove,
  setSummary,
  tally,
  update,
} from "./notes/server/notes.ts";
import type schema from "./notes/server/schema.ts";

// What a browser's call signatures look like: one public reference of the
// right kind, with its arguments, answering its return. The real hooks
// come with the client SDK; these hold the reference types to them.
declare const query: <Reference extends FunctionReference<"query">>(
  reference: Reference,
  args: FunctionArgs<Reference>
) => Promise<FunctionReturn<Reference>>;
declare const mutation: <Reference extends FunctionReference<"mutation">>(
  reference: Reference,
  args: FunctionArgs<Reference>
) => Promise<FunctionReturn<Reference>>;
declare const action: <Reference extends FunctionReference<"action">>(
  reference: Reference,
  args: FunctionArgs<Reference>
) => Promise<FunctionReturn<Reference>>;
/** A single answer only: a streaming reference has its own entry. */
declare const single: (reference: FunctionReference<"action">) => void;
declare const noteId: Id<"notes">;

// Each reference's arguments and return are exactly its definition's.
expectTypeOf<FunctionArgs<typeof api.notes.create>>().toEqualTypeOf<
  FunctionArgs<typeof create>
>();
expectTypeOf<FunctionReturn<typeof api.notes.create>>().toEqualTypeOf<
  FunctionReturn<typeof create>
>();
expectTypeOf<FunctionArgs<typeof api.notes.list>>().toEqualTypeOf<
  FunctionArgs<typeof list>
>();
expectTypeOf<FunctionReturn<typeof api.notes.list>>().toEqualTypeOf<
  FunctionReturn<typeof list>
>();
expectTypeOf<FunctionReturn<typeof api.notes.get>>().toEqualTypeOf<
  FunctionReturn<typeof get>
>();
expectTypeOf<FunctionArgs<typeof api.notes.update>>().toEqualTypeOf<
  FunctionArgs<typeof update>
>();
expectTypeOf<FunctionReturn<typeof api.notes.update>>().toEqualTypeOf<
  FunctionReturn<typeof update>
>();
expectTypeOf<FunctionArgs<typeof api.notes.remove>>().toEqualTypeOf<
  FunctionArgs<typeof remove>
>();
expectTypeOf<FunctionReturn<typeof api.notes.tally>>().toEqualTypeOf<
  FunctionReturn<typeof tally>
>();
expectTypeOf<FunctionArgs<typeof api.notes.exportAll>>().toEqualTypeOf<
  FunctionArgs<typeof exportAll>
>();
expectTypeOf<FunctionArgs<typeof api.notes.get>>().toEqualTypeOf<
  FunctionArgs<typeof get>
>();
expectTypeOf<FunctionArgs<typeof api.notes.setSummary>>().toEqualTypeOf<
  FunctionArgs<typeof setSummary>
>();
expectTypeOf<FunctionReturn<typeof api.notes.setSummary>>().toEqualTypeOf<
  FunctionReturn<typeof setSummary>
>();
expectTypeOf<FunctionArgs<typeof internal.notes.count>>().toEqualTypeOf<
  FunctionArgs<typeof count>
>();
expectTypeOf<FunctionReturn<typeof internal.notes.count>>().toEqualTypeOf<
  FunctionReturn<typeof count>
>();

// A page's record of a table is exactly what a read of it answers, and
// what server code's data model says.
expectTypeOf<Doc<"notes">>().toEqualTypeOf<
  SdkDoc<(typeof schema)["tables"]["notes"], "notes">
>();
expectTypeOf<Doc<"notes">>().toEqualTypeOf<ServerDoc<"notes">>();

// A record of a table a generic names keeps that table's ID, so code
// written for any table (a list's row, a lookup by ID) is checked.
export const idOf = <Table extends TableNames>(
  record: Doc<Table>
): RecordId<Table> => record._id;
export const findById = <Table extends TableNames>(
  records: readonly Doc<Table>[],
  id: RecordId<Table>
): Doc<Table> | undefined => records.find((record) => record._id === id);
// @ts-expect-error a record's ID is never another table's
export const otherId = (record: Doc<"notes">): RecordId<never> => record._id;

// A reference holds its name alone: no kind, which its hook says, nor
// descriptors, which the page's build brings.
// A reference holds no kind.
expectTypeOf(api.notes.create).not.toHaveProperty("kind");
// Nor its arguments.
expectTypeOf(api.notes.create).not.toHaveProperty("args");
// Nor its return.
expectTypeOf(api.notes.get).not.toHaveProperty("returns");

// A streaming reference carries its progress type; any other none.
expectTypeOf<ProgressOf<typeof api.notes.exportAll>>().toEqualTypeOf<{
  done: number;
}>();
expectTypeOf<ProgressOf<typeof api.notes.create>>().toBeNever();
single(api.notes.tally);
// @ts-expect-error a streaming action isn't a single answer
single(api.notes.exportAll);

// The phantom members are no names an editor offers or JSON holds.
expectTypeOf<
  Extract<keyof typeof api.notes.create, string>
>().toEqualTypeOf<"name">();
expectTypeOf<
  Extract<keyof typeof api.notes.get, string>
>().toEqualTypeOf<"name">();

// A function that declares no `returns` answers what its handler does.
expectTypeOf(query(api.notes.titles, {})).resolves.toEqualTypeOf<string[]>();
// Through the internal tree the App's own module is typed from, too.
expectTypeOf(action(api.notes.tallied, {})).resolves.toEqualTypeOf<number>();

// Calls infer from the reference alone: no cast, no generic argument.
expectTypeOf(
  mutation(api.notes.create, { title: "Launch" })
).resolves.toEqualTypeOf<Id<"notes">>();
expectTypeOf(query(api.notes.get, { id: noteId })).resolves.toEqualTypeOf<
  FunctionReturn<typeof get>
>();
expectTypeOf(query(api.notes.list, { pagination: {} })).resolves.toEqualTypeOf<
  FunctionReturn<typeof list>
>();
expectTypeOf(action(api.notes.tally, {})).resolves.toEqualTypeOf<number>();

// A defaulted argument may be left out; a required one may not.
void mutation(api.notes.create, { title: "Launch", body: "" });
// @ts-expect-error `title` is required
void mutation(api.notes.create, { body: "" });
// @ts-expect-error `title` is a string
void mutation(api.notes.create, { title: 1 });
// @ts-expect-error no key the arguments don't declare
void mutation(api.notes.create, { title: "Launch", owner: "someone" });
// @ts-expect-error an ID of another table
void query(api.notes.get, { id: "not-an-id" });

// The wrong kind fails, whichever way round.
// @ts-expect-error a mutation isn't a query
void query(api.notes.create, { title: "Launch" });
// @ts-expect-error a query isn't a mutation
void mutation(api.notes.get, { id: noteId });
// @ts-expect-error a query isn't an action
void action(api.notes.list, { pagination: {} });

// Internal references never reach a browser's signatures, nor its api.
// @ts-expect-error an internal reference isn't public
void query(internal.notes.count, {});
// The api has no internal function.
expectTypeOf(api.notes).not.toHaveProperty("count");

// The literal permissions.
expectTypeOf(permissions.files.operations).toEqualTypeOf<
  readonly ["upload", "read", "attach"]
>();
expectTypeOf(permissions.links.origins).toEqualTypeOf<
  readonly ["https://help.example.com"]
>();
// A permission the App doesn't declare.
expectTypeOf(permissions).not.toHaveProperty("mail");

// The workflows the App binds, and nothing else (workflow-references.test-d.ts).
expectTypeOf<keyof typeof workflows>().toEqualTypeOf<
  "archiveNotes" | "summarizeNote"
>();

// Any reference takes a single answer's and a stream's alike.
expectTypeOf([
  api.notes.create,
  api.notes.exportAll,
  internal.notes.count,
]).toExtend<readonly AnyFunctionReference[]>();
