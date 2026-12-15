import type { DataModelTable, IndexUse } from "@grasp-os/shared/data-model";
import { Alert, AlertDescription } from "@grasp-os/ui/components/alert";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@grasp-os/ui/components/card";
import { Checkbox, CheckboxGroup } from "@grasp-os/ui/components/checkbox";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import { Field, FieldLabel } from "@grasp-os/ui/components/field";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemDetail,
  ItemGroup,
  ItemMedia,
  ItemSeparator,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import {
  RadioGroup,
  RadioGroupItem,
} from "@grasp-os/ui/components/radio-group";
import {
  Select,
  SelectContent,
  SelectTrigger,
  SelectValue,
} from "@grasp-os/ui/components/select";
import { Text } from "@grasp-os/ui/components/text";
import {
  ArrowUpDownIcon,
  Icon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Fragment, useId, useState } from "react";

import { formatList } from "../format.ts";
import type { ModelOperation } from "./data-model-changes.tsx";

// A table's indexes and its search in an App's Data view, each by its
// fields and what uses it: the App’s queries that read it, and the pages
// that call them (core reads them from the App's code, `IndexUse`). One
// that nothing uses, and one a query reads that the table lacks, are said
// plainly. A new one is a field and what it's for, named from its field,
// added from the card's header in a dialog.

const styles = stylex.create({
  scroll: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  // A column a form's width at most, in the middle of the pane, as a
  // Settings page stands.
  view: {
    display: "grid",
    alignContent: "start",
    gap: space[6],
    width: "100%",
    maxWidth: size.formWidth,
    marginInline: "auto",
    paddingBlock: space[6],
    paddingInline: space[4],
    boxSizing: "border-box",
  },
  form: { display: "grid", gap: space[4] },
  missing: { margin: 0, paddingInlineStart: space[4] },
});

/** The fields an index can order by: its own scalar fields, and when records were added or changed. */
const orderable = (table: DataModelTable): string[] => [
  ...table.fields.flatMap(({ name, type }) =>
    ["other", "file", "money"].includes(type.kind) ? [] : [name]
  ),
  "_createdAt",
  "_updatedAt",
];

/** A free name for an index on `field`, as code names one: `by_stage`. */
const indexNameFor = (table: DataModelTable, field: string): string => {
  const base = `by_${field.replace(/^_+/u, "")}`;
  const taken = new Set(table.indexes.map(({ name }) => name));
  let name = base;
  for (let count = 2; taken.has(name); count += 1) {
    name = `${base}_${count}`;
  }
  return name;
};

/** What reads an index: its queries, each with the pages that call it. */
const UsedBy = ({ uses }: { uses: IndexUse[] }) => {
  const { t } = useLingui();
  if (uses.length === 0) {
    return (
      <Badge size="sm" variant="warning">
        {t`No query uses it yet`}
      </Badge>
    );
  }
  const queries = formatList(
    uses.map(({ query, pages }) => {
      const routes = formatList(pages);
      return pages.length === 0 ? query : t`${query} (on ${routes})`;
    })
  );
  return t`Used by ${queries}`;
};

/** One index or the search: its fields, what uses it, and removing it. */
const IndexRow = ({
  icon,
  title,
  name,
  uses,
  removeLabel,
  disabled,
  onRemove,
}: {
  icon: IconData;
  title: string;
  name?: string;
  uses: IndexUse[];
  removeLabel: string;
  disabled: boolean;
  onRemove: () => void;
}) => (
  <Item size="xs">
    <ItemMedia align="center" variant="icon">
      <Icon icon={icon} />
    </ItemMedia>
    <ItemContent>
      <ItemTitle>
        {title}
        {name === undefined ? null : <ItemDetail>{name}</ItemDetail>}
      </ItemTitle>
      <ItemDescription>
        <UsedBy uses={uses} />
      </ItemDescription>
    </ItemContent>
    <ItemActions>
      <Button
        aria-label={removeLabel}
        disabled={disabled}
        onClick={onRemove}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={TrashIcon} />
      </Button>
    </ItemActions>
  </Item>
);

/**
 * A new index, or the search, in one step, in a dialog: what it's for,
 * and its field or fields. Drawn afresh each time it opens (its `key`),
 * so its choices start again.
 */
const AddIndexDialog = ({
  table,
  open,
  disabled,
  onOpenChange,
  onChange,
}: {
  table: DataModelTable;
  open: boolean;
  disabled: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (operation: ModelOperation) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const formId = useId();
  const fields = orderable(table);
  const texts = table.fields.flatMap(({ name, type }) =>
    type.kind === "text" ? [name] : []
  );
  const searchable = table.searchIndex === null && texts.length > 0;
  const [kind, setKind] = useState<"index" | "search">("index");
  const [by, setBy] = useState(fields[0] ?? "");
  const [searched, setSearched] = useState<string[]>([]);
  const managed: Record<string, string> = {
    _createdAt: t`When it was added`,
    _updatedAt: t`When it last changed`,
  };
  const items = fields.map((field) => ({
    value: field,
    label: managed[field] ?? field,
  }));
  const searching = kind === "search" && searchable;
  const ready = searching ? searched.length > 0 : by !== "";
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t`Add an index`}</DialogTitle>
          <DialogDescription>
            {t`An index keeps records in order of a field, so queries that sort or filter by it stay fast. Search finds records by their words.`}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <form
            aria-label={t`Add an index`}
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void (async () => {
                const made = await onChange(
                  searching
                    ? {
                        op: "addSearchIndex",
                        table: table.name,
                        fields: searched,
                      }
                    : {
                        op: "addIndex",
                        table: table.name,
                        name: indexNameFor(table, by),
                        fields: [by],
                      }
                );
                if (made) {
                  onOpenChange(false);
                }
              })();
            }}
            {...stylex.props(styles.form)}
          >
            {searchable ? (
              <RadioGroup
                aria-label={t`What it’s for`}
                disabled={disabled}
                onValueChange={(next) => {
                  setKind(next === "search" ? "search" : "index");
                }}
                value={kind}
              >
                <Field orientation="horizontal">
                  <RadioGroupItem value="index" />
                  <FieldLabel>{t`An index, to sort and filter by a field`}</FieldLabel>
                </Field>
                <Field orientation="horizontal">
                  <RadioGroupItem value="search" />
                  <FieldLabel>
                    {t`Search, to find records by the words in them`}
                  </FieldLabel>
                </Field>
              </RadioGroup>
            ) : null}
            {searching ? (
              <Field>
                <FieldLabel>{t`Fields to search`}</FieldLabel>
                <CheckboxGroup>
                  {texts.map((field) => (
                    <Field key={field} orientation="horizontal">
                      <Checkbox
                        checked={searched.includes(field)}
                        disabled={disabled}
                        onCheckedChange={(checked) => {
                          const rest = searched.filter(
                            (held) => held !== field
                          );
                          setSearched(
                            checked === true ? [...rest, field] : rest
                          );
                        }}
                      />
                      <FieldLabel>{field}</FieldLabel>
                    </Field>
                  ))}
                </CheckboxGroup>
              </Field>
            ) : (
              <Field>
                <FieldLabel>{t`Field`}</FieldLabel>
                <Select
                  disabled={disabled}
                  items={items}
                  onValueChange={(next) => {
                    if (typeof next === "string") {
                      setBy(next);
                    }
                  }}
                  value={by}
                >
                  <SelectTrigger aria-label={t`Field`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent />
                </Select>
              </Field>
            )}
          </form>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button
            disabled={disabled || !ready}
            form={formId}
            type="submit"
            variant="default"
          >
            {searching ? t`Add search` : t`Add index`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** A table's indexes and search: what each orders or searches, what uses it, and adding one. */
export const IndexesView = ({
  table,
  uses,
  disabled,
  onChange,
}: {
  table: DataModelTable;
  /** Every index the App's functions read, of every table. */
  uses: IndexUse[];
  disabled: boolean;
  onChange: (operation: ModelOperation) => Promise<boolean>;
}) => {
  const { t } = useLingui();
  const [adding, setAdding] = useState(false);
  // Each opening draws the dialog afresh: its choices start again.
  const [opened, setOpened] = useState(0);
  const mine = uses.filter((use) => use.table === table.name);
  const names = new Set(table.indexes.map(({ name }) => name));
  const missing = mine.filter(
    ({ index }) =>
      (index !== null && !names.has(index)) ||
      (index === null && table.searchIndex === null)
  );
  const managed: Record<string, string> = {
    _createdAt: t`When it was added`,
    _updatedAt: t`When it last changed`,
  };
  const none = table.indexes.length === 0 && table.searchIndex === null;
  const searched = formatList(table.searchIndex ?? []);
  return (
    <div {...stylex.props(styles.scroll)}>
      <div {...stylex.props(styles.view)}>
        {missing.length === 0 ? null : (
          <Alert variant="warning">
            <AlertDescription>
              <ul {...stylex.props(styles.missing)}>
                {missing.map(({ query, index }) => (
                  <li key={`${query}/${index ?? ""}`}>
                    {index === null
                      ? t`${query} searches this table, which has no search.`
                      : t`${query} reads the index ${index}, which this table doesn’t have.`}
                  </li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        )}
        <Card size="sm" asChild>
          <section>
            <CardHeader>
              <CardTitle level={2}>{t`Indexes`}</CardTitle>
              <CardDescription>
                {t`Indexes keep the queries that sort, filter or search this table fast.`}
              </CardDescription>
              <CardAction>
                <Button
                  disabled={disabled}
                  onClick={() => {
                    setOpened((before) => before + 1);
                    setAdding(true);
                  }}
                  size="sm"
                  variant="outline"
                >
                  <Icon icon={PlusIcon} />
                  {t`Add index`}
                </Button>
              </CardAction>
            </CardHeader>
            <CardContent flush={!none}>
              {none ? (
                <Text size="sm" color="muted">
                  {t`The chat adds indexes as it writes the App’s queries.`}
                </Text>
              ) : (
                <ItemGroup aria-label={t`Indexes`}>
                  {table.indexes.map((index, at) => {
                    const indexName = index.name;
                    return (
                      <Fragment key={index.name}>
                        {at === 0 ? null : <ItemSeparator />}
                        <IndexRow
                          disabled={disabled}
                          icon={ArrowUpDownIcon}
                          name={index.name}
                          onRemove={() => {
                            void onChange({
                              op: "removeIndex",
                              table: table.name,
                              name: index.name,
                            });
                          }}
                          removeLabel={t`Remove the index ${indexName}`}
                          title={formatList(
                            index.fields.map((field) => managed[field] ?? field)
                          )}
                          uses={mine.filter((use) => use.index === index.name)}
                        />
                      </Fragment>
                    );
                  })}
                  {table.searchIndex === null ? null : (
                    <>
                      {table.indexes.length === 0 ? null : <ItemSeparator />}
                      <IndexRow
                        disabled={disabled}
                        icon={SearchIcon}
                        onRemove={() => {
                          void onChange({
                            op: "removeSearchIndex",
                            table: table.name,
                          });
                        }}
                        removeLabel={t`Remove the search`}
                        title={t`Search in ${searched}`}
                        uses={mine.filter((use) => use.index === null)}
                      />
                    </>
                  )}
                </ItemGroup>
              )}
            </CardContent>
          </section>
        </Card>
      </div>
      <AddIndexDialog
        disabled={disabled}
        key={opened}
        onChange={onChange}
        onOpenChange={setAdding}
        open={adding}
        table={table}
      />
    </div>
  );
};
