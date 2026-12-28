import type { AppDataAccess, AppDataTable } from "@grasp-os/shared/app-data";
import { fieldCode } from "@grasp-os/shared/data-model";
import type {
  DataModel,
  DataModelTable,
  DefinitionPlan,
  DraftDataModel,
  IndexUse,
  PlanField,
} from "@grasp-os/shared/data-model";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@grasp-os/ui/components/field";
import { Input } from "@grasp-os/ui/components/input";
import {
  Item,
  ItemContent,
  ItemDetail,
  ItemGroup,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  ArrowUpDownIcon,
  DatabaseIcon,
  EllipsisIcon,
  FileInvoiceIcon,
  Icon,
  ListIcon,
  LockIcon,
  PlusIcon,
  TableIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import { colors, media, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";
import type { ReactNode } from "react";

import { ErrorText } from "../errors/error-text.tsx";
import { formatCompact } from "../format.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import { AccessView } from "./access-view.tsx";
import { TableRecords } from "./app-data.tsx";
import { RefreshFailed } from "./app-read.tsx";
import { PlanList, planLines, useModelChanges } from "./data-model-changes.tsx";
import type { ModelChange, ModelOperation } from "./data-model-changes.tsx";
import { FieldsView } from "./field-editor.tsx";
import { identifierOf } from "./identifier.ts";
import { IndexesView } from "./indexes-view.tsx";
import { ResetTestData } from "./reset-test-data.tsx";
import { AddTestData, TestDataEmptied, useTurnsEnded } from "./test-data.tsx";
import { useCoreRead, useHeldCoreRead } from "./use-core-read.ts";

// An App's data model in its workspace's Data view, as a database studio
// shows one: the tables in a column, each with how many records it holds,
// and the open one as a table whose column heads are its fields and
// whose rows are the test records of the draft's preview, which its
// builders share, loaded as people scroll. They start empty: Add test
// data, under a table with none, asks the App's chat for some, as Fix
// with Grasp asks it to fix something, and its agent adds them through
// the App's own functions, read again in place once its turn ends; Reset
// test data clears them for everyone (reset-test-data.tsx). Its
// Fields view lists the fields, each changed in place with room for all
// it takes, and adds new ones; who reaches the records and the orders
// they're read in sit behind the bar's two quieter toggles. Whoever builds the App changes it
// here as the chat's agent does, through the definition's own operations,
// into the App's draft (`apps.define`): nothing changes for the
// App's people until the draft is published, and a change that removes,
// retypes, changes access or needs a value for records is reviewed first
// (data-model-changes.tsx). While the chat's agent works on the App, the
// model is read only: two writers would only refuse each other.

// How tall the table list may grow above the table on a narrow screen,
// and how wide it stands beside it on a wide one: Damsko has no token
// for a side list's measure (app-code.tsx's file tree takes the same).
const LIST_TALL = "14rem";
const LIST_WIDE = "15rem";

const styles = stylex.create({
  page: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  notice: { flexShrink: 0 },
  studio: {
    display: "flex",
    flexDirection: { default: "column", [media.md]: "row" },
    flexGrow: 1,
    minHeight: 0,
  },
  // Flush to the canvas's edges, as Code's file tree is: one hairline
  // parts it from the table, beside it or, on a narrow screen, under it.
  tables: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: space[3],
    maxHeight: { default: LIST_TALL, [media.md]: "none" },
    width: { default: "auto", [media.md]: LIST_WIDE },
    overflowY: "auto",
    padding: space[3],
    backgroundColor: colors.sidebar,
    borderBlockEndWidth: { default: size.hairline, [media.md]: 0 },
    borderBlockEndStyle: "solid",
    borderBlockEndColor: colors.border,
    borderInlineEndWidth: { default: 0, [media.md]: size.hairline },
    borderInlineEndStyle: "solid",
    borderInlineEndColor: colors.border,
  },
  foot: { marginBlockStart: "auto" },
  plan: { display: "grid", gap: space[2] },
  wide: { width: "100%" },
  model: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
  },
  failure: {
    flexShrink: 0,
    paddingBlock: space[3],
    paddingInline: space[4],
  },
  empty: { flexGrow: 1 },
  padded: { padding: space[4] },
  form: { display: "grid", gap: space[4] },
});

/**
 * The tables of the draft preview's test data, with their counts: read
 * again at each revision of the draft (`revision`), and each time the
 * test data may have changed besides (`reads`).
 */
const useTestTables = (app: string, revision: number, reads: number) => {
  const read = useCoreRead(
    `${app}/${revision}/${reads}`,
    async (session) => await session.apps.preview.tables(app),
    // The last read stays while the next is read: nothing blinks away.
    app
  );
  return read?.state === "ready" ? read.data : undefined;
};

/** What a table's bar shows: its records, fields, access or indexes. */
const showings = ["records", "fields", "access", "indexes"] as const;

type Showing = (typeof showings)[number];

/** The table open: its fields as the table's columns, its records as rows. */
const TableView = ({
  app,
  held,
  table,
  tables,
  uses,
  disabled,
  onChange,
  reads,
  reset,
  fill,
}: {
  app: string;
  /** The test data's tables; none while read. */
  held: AppDataTable[] | undefined;
  table: DataModelTable;
  tables: string[];
  uses: IndexUse[];
  disabled: boolean;
  onChange: (change: ModelChange) => Promise<boolean>;
  /** Each time the test data may have changed: its records read again, in place. */
  reads: number;
  /** Reset test data, at the bar's end. */
  reset: ReactNode;
  /** Add test data, under a table with no test records. */
  fill: ReactNode;
}) => {
  const { t } = useLingui();
  const [showing, setShowing] = useState<Showing>("records");
  const { name } = table;
  return (
    <TableRecords
      app={app}
      columns={table.fields.map((field) => ({
        field: field.name,
        header: field.name,
      }))}
      instead={
        {
          records: undefined,
          fields: (
            <FieldsView
              disabled={disabled}
              onChange={onChange}
              table={table}
              tables={tables}
            />
          ),
          access: (
            <AccessView
              disabled={disabled}
              // Its answers start again from the table as it now is.
              key={JSON.stringify([table.access, table.sensitive])}
              onChange={onChange}
              table={table}
            />
          ),
          indexes: (
            <IndexesView
              disabled={disabled}
              onChange={onChange}
              table={table}
              uses={uses}
            />
          ),
        }[showing]
      }
      emptyAction={fill}
      end={reset}
      label={name}
      reads={reads}
      source={{ kind: "test" }}
      // The test data's records of this table, once its store has it.
      table={held?.find((each) => each.name === name)}
      toolbar={
        <>
          <ToggleGroup
            aria-label={t`Show`}
            onValueChange={(chosen: unknown[]) => {
              setShowing(
                showings.find((each) => each === chosen[0]) ?? "records"
              );
            }}
            size="xs"
            value={[showing]}
          >
            <ToggleGroupItem value="records">
              <Icon icon={FileInvoiceIcon} />
              {t({ message: "Records", context: "a table's records" })}
            </ToggleGroupItem>
            <ToggleGroupItem value="fields">
              <Icon icon={ListIcon} />
              {t({ message: "Fields", context: "a table's fields" })}
            </ToggleGroupItem>
            <ToggleGroupItem value="access">
              <Icon icon={LockIcon} />
              {t({
                message: "Access",
                context: "who reaches a table's records",
              })}
            </ToggleGroupItem>
            <ToggleGroupItem value="indexes">
              <Icon icon={ArrowUpDownIcon} />
              {t({ message: "Indexes", context: "a table's indexes" })}
            </ToggleGroupItem>
          </ToggleGroup>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label={t`Change ${name}`}
                disabled={disabled}
                size="icon-sm"
                variant="ghost"
              >
                <Icon icon={EllipsisIcon} />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem
                icon={TrashIcon}
                onSelect={() => {
                  void onChange({ op: "removeTable", table: table.name });
                }}
                variant="destructive"
              >
                {t`Remove table`}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      }
    />
  );
};

/** A new table: its name, and who can see and change its records. */
const NewTableDialog = ({
  open,
  busy,
  onOpenChange,
  onAdd,
}: {
  open: boolean;
  busy: boolean;
  onOpenChange: (open: boolean) => void;
  onAdd: (operation: ModelOperation) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const formId = useId();
  const [name, setName] = useState("");
  const [mode, setMode] = useState<AppDataAccess>("appMembers");
  const named = identifierOf(name);
  const items: { value: AppDataAccess; label: string }[] = [
    { value: "appMembers", label: t`Everyone who uses the App` },
    { value: "owner", label: t`Only the person who added each record` },
    { value: "appBuilders", label: t`Only the App's builders` },
  ];
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`New table`}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (named === "") {
                return;
              }
              void (async () => {
                const made = await onAdd({
                  op: "addTable",
                  name: named,
                  access: { read: mode, write: mode },
                });
                if (made) {
                  setName("");
                  onOpenChange(false);
                }
              })();
            }}
            {...stylex.props(styles.form)}
          >
            <Field>
              <FieldLabel>{t`Name`}</FieldLabel>
              <Input
                onValueChange={(value: string) => {
                  setName(value);
                }}
                placeholder={t`tasks`}
                value={name}
              />
              {named !== "" && named !== name.trim() ? (
                <FieldDescription>{t`Saved as ${named}`}</FieldDescription>
              ) : null}
            </Field>
            <Field>
              <FieldLabel>{t`Who can see and change its records`}</FieldLabel>
              <Select
                items={items}
                onValueChange={(next) => {
                  const picked = items.find(({ value }) => value === next);
                  if (picked !== undefined) {
                    setMode(picked.value);
                  }
                }}
                value={mode}
              >
                <SelectTrigger
                  aria-label={t`Who can see and change its records`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent />
              </Select>
            </Field>
          </form>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            disabled={busy || named === ""}
            form={formId}
            type="submit"
            variant="default"
          >
            {t`Create table`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** What publishing does to the records the App holds, line by line. */
const PublishPlan = ({
  plan,
  onAnswer,
}: {
  plan: DefinitionPlan;
  onAnswer: (field: PlanField) => void;
}) => {
  const { t, i18n } = useLingui();
  const [open, setOpen] = useState(false);
  const lines = planLines(plan, i18n);
  const needs = lines.filter(({ tone }) => tone === "needs").length;
  const changeCount = lines.length;
  if (changeCount === 0) {
    return null;
  }
  return (
    <div {...stylex.props(styles.plan)}>
      <Button
        style={styles.wide}
        onClick={() => {
          setOpen(true);
        }}
        size="sm"
        variant="outline"
      >
        {t`${plural(changeCount, {
          one: "# change to publish",
          other: "# changes to publish",
        })}`}
      </Button>
      {needs === 0 ? null : (
        <Badge variant="warning">
          {t`${plural(needs, { one: "# needs you", other: "# need you" })}`}
        </Badge>
      )}
      <Sheet onOpenChange={setOpen} open={open}>
        <SheetContent>
          <SheetHeader>
            <SheetTitle>{t`When you publish`}</SheetTitle>
          </SheetHeader>
          <SheetBody>
            <PlanList
              lines={lines}
              onAnswer={(field) => {
                setOpen(false);
                onAnswer(field);
              }}
            />
          </SheetBody>
        </SheetContent>
      </Sheet>
    </div>
  );
};

/**
 * The data model of the App's draft of `app` at its `revision`, changed
 * here (`onChanged` after each change); read only while the chat's agent
 * is `running`. `onTestDataReset` once its test data was reset here, so
 * the preview starts afresh on it; `onFillTestData` asks the App's chat
 * for test data (true once the question was sent), which can't be asked
 * while `fillUnavailable` says why.
 */
export const AppDataModel = ({
  app,
  revision,
  running,
  onChanged,
  onTestDataReset,
  onFillTestData,
  fillUnavailable,
}: {
  app: string;
  revision: number;
  running: boolean;
  onChanged?: () => void;
  onTestDataReset?: () => void;
  onFillTestData: () => Promise<boolean>;
  fillUnavailable?: string | undefined;
}) => {
  const { t } = useLingui();
  const {
    loaded: read,
    id: readId,
    again,
  } = useHeldCoreRead(`${app}/${revision}`, async (session) => ({
    ...(await session.apps.dataModel(app)),
    revision,
  }));
  // The latest of what was read and what a change made here answered. It
  // stays while the draft's next revision is read, and when that fails:
  // what a person is typing beside it is never taken away.
  const [shown, setShown] = useState<
    DraftDataModel & { revision: number; readId?: string | undefined }
  >();
  if (
    read?.state === "ready" &&
    readId !== shown?.readId &&
    read.data.revision >= (shown?.revision ?? 0)
  ) {
    setShown({ ...read.data, readId });
  }
  // Each reset of the test data reads it afresh.
  const [resets, setResets] = useState(0);
  // The end of each turn of the chat's agent, which may have added
  // records (Add test data), reads its tables and records again in place.
  const turnsEnded = useTurnsEnded(running);
  const reads = resets + turnsEnded;
  const held = useTestTables(app, revision, reads);
  const fill = (
    <AddTestData
      onAsk={onFillTestData}
      running={running}
      unavailable={fillUnavailable}
    />
  );
  const [picked, setPicked] = useState<string>();
  const [creating, setCreating] = useState(false);
  const changes = useModelChanges({
    app,
    revision,
    onMade: (next) => {
      onChanged?.();
      // What uses the indexes comes with the next read of the draft.
      setShown({ ...next, uses: shown?.uses ?? [] });
    },
  });
  if (shown === undefined) {
    return (
      <div {...stylex.props(styles.padded)}>
        {read === undefined || read.state === "ready" ? (
          <LoadingLines lines={6} />
        ) : (
          <NotLoadedState again={again} heading="h2" page={read} />
        )}
      </div>
    );
  }
  const { model, plan }: { model: DataModel; plan: DefinitionPlan } = shown;
  const tables = model.tables.map(({ name }) => name);
  const table =
    model.tables.find(({ id, name }) => id === picked || name === picked) ??
    model.tables.at(0);
  const disabled = running || changes.busy;
  const change = async (next: ModelChange): Promise<boolean> => {
    const done = await changes.make(next);
    if (done && "op" in next && next.op === "addTable") {
      setPicked(next.name);
    }
    return done;
  };
  const answer = (asked: PlanField): void => {
    const field = model.tables
      .find(({ name }) => name === asked.table)
      ?.fields.find(({ name }) => name === asked.field);
    if (field !== undefined) {
      void change({
        op: "changeField",
        table: asked.table,
        field: asked.field,
        type: fieldCode(field.code, field.required),
      });
    }
  };
  return (
    <div {...stylex.props(styles.page)}>
      <RefreshFailed
        part="data-model"
        reads={[
          read === undefined || read.state === "ready"
            ? undefined
            : { refresh: { failure: read, retry: again } },
        ]}
      />
      <TestDataEmptied
        app={app}
        reads={reads}
        revision={revision}
        style={styles.notice}
      />
      <div {...stylex.props(styles.studio)}>
        <nav aria-label={t`Tables`} {...stylex.props(styles.tables)}>
          <Button
            disabled={disabled}
            onClick={() => {
              setCreating(true);
            }}
            size="sm"
            variant="outline"
          >
            <Icon icon={PlusIcon} />
            {t`New table`}
          </Button>
          <ItemGroup>
            {model.tables.map((each) => {
              const records = held?.find(
                ({ name }) => name === each.name
              )?.records;
              return (
                <Item
                  active={each.id === table?.id}
                  asChild
                  key={each.id}
                  size="sm"
                >
                  <button
                    aria-label={each.name}
                    onClick={() => {
                      setPicked(each.id);
                    }}
                    type="button"
                  >
                    <ItemMedia>
                      <Icon icon={TableIcon} />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>
                        {each.name}
                        {/* How many test records it holds; none for a table
                        the test data doesn't have yet, or whose records
                        each person sees only some of. */}
                        {records === undefined || records === null ? null : (
                          <ItemDetail>{formatCompact(records)}</ItemDetail>
                        )}
                      </ItemTitle>
                    </ItemContent>
                  </button>
                </Item>
              );
            })}
          </ItemGroup>
          <div {...stylex.props(styles.foot)}>
            <PublishPlan onAnswer={answer} plan={plan} />
          </div>
        </nav>
        <section aria-label={t`Data model`} {...stylex.props(styles.model)}>
          {changes.failure === undefined ? null : (
            <div {...stylex.props(styles.failure)}>
              <ErrorText>{changes.failure}</ErrorText>
            </div>
          )}
          {table === undefined ? (
            <Empty style={styles.empty}>
              <EmptyHeader>
                <EmptyMedia icon={DatabaseIcon} />
                <EmptyTitle>{t`No tables yet`}</EmptyTitle>
              </EmptyHeader>
            </Empty>
          ) : (
            <TableView
              app={app}
              disabled={disabled}
              held={held}
              // Each table its own records, popovers and sheets, read afresh
              // once the test data was reset.
              key={`${table.id}/${resets}`}
              fill={fill}
              onChange={change}
              reads={turnsEnded}
              reset={
                <ResetTestData
                  app={app}
                  onReset={() => {
                    setResets((before) => before + 1);
                    onTestDataReset?.();
                  }}
                />
              }
              table={table}
              tables={tables}
              uses={shown.uses}
            />
          )}
        </section>
        <NewTableDialog
          busy={changes.busy}
          onAdd={change}
          onOpenChange={setCreating}
          open={creating}
        />
        {changes.dialog}
      </div>
    </div>
  );
};
