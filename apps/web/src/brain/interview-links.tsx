import type { LinkToSend } from "@grasp-os/shared/onboarding";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { DataTable } from "@grasp-os/ui/components/data-table";
import type {
  DataTableColumn,
  DataTableRowAction,
} from "@grasp-os/ui/components/data-table";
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
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { Field, FieldError, FieldLabel } from "@grasp-os/ui/components/field";
import { Form } from "@grasp-os/ui/components/form";
import { Input } from "@grasp-os/ui/components/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupClear,
  InputGroupInput,
} from "@grasp-os/ui/components/input-group";
import { Text } from "@grasp-os/ui/components/text";
import { toast } from "@grasp-os/ui/components/toast";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import { DownloadIcon, Icon, SearchIcon } from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId, useState } from "react";

import { copyText } from "../copy.ts";
import {
  changeFailureText,
  CoreDroppedError,
} from "../core/core-dropped-error.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { useCore } from "../core/use-core.ts";
import { downloadCsv } from "../csv.ts";
import { fullLink, linksCsv } from "../onboarding/links-to-send.ts";
import { RowAlert, SettingsGroup } from "../settings/section.tsx";
import { needsAdmin, statusRank } from "./interview-rows.ts";
import type { LinkRow, LinkStatus } from "./interview-rows.ts";
import { interviewStyles as styles } from "./interviews.styles.ts";

// Brain › Interviews › Links: everyone whose link is out, in one table,
// with what of it needs the admin first. Whose link mail failed for good
// (the campaign's `mail` asks): their address to put right, which sends it
// again (`onboarding.correctAddress`, only for a failed mail), or their
// link to hand over. And, where the deployment sends no mail
// (`OnboardingView.mailSends`), every link that is out and not sent yet
// (`LinkToSend.fresh`), to copy, send and mark as sent
// (`onboarding.linksTaken`). Core tells the admin nothing more of a link:
// not whether it was opened, nor whether its interview was held. A link is
// someone's own: it opens only once they sign in with the company's
// sign-in.

/** Which rows the table shows: what needs the admin, or every link that is out. */
export type LinksFilter = "attention" | "all";

/** How many links a page of the table holds. */
const pageSize = 25;

/** A whole email address, as far as the page checks it: something, an @, and a domain with a dot. */
const wholeAddress = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u;

/**
 * An address in a small dialog: one to add, one whose mail failed to put
 * right, or, where Grasp sends email, the one to email a link to that went
 * out by hand. Core's refusal is said at the field.
 */
const AddressDialog = ({
  row,
  mailSends,
  onClose,
  onChanged,
}: {
  row: LinkRow;
  /** Whether Grasp emails the link: where it doesn't, the address is only saved. */
  mailSends: boolean;
  onClose: () => void;
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const core = useCore();
  const formId = useId();
  const [address, setAddress] = useState(row.email);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string>();
  const { name } = row;
  // Someone without an address gets one; someone whose mail failed has theirs put right.
  const adding = row.email === "";
  const send = async (): Promise<void> => {
    // A whole address: a name, an @ and a domain with a dot (the browser's own check takes
    // "name@acme"). Core checks it again.
    if (!wholeAddress.test(address.trim())) {
      setRefused(t`Enter a whole email address.`);
      return;
    }
    setBusy(true);
    setRefused(undefined);
    try {
      await core.withSession(async (session) => {
        await session.onboarding.correctAddress(row.person, address.trim());
      });
    } catch (error) {
      setRefused(changeFailureText(error));
      setBusy(false);
      if (error instanceof CoreDroppedError) {
        // It may have been saved: read again, so the list says how it is.
        await onChanged();
      }
      return;
    }
    // Sent: the mail is no longer one that failed, so the row leaves what needs the admin.
    onClose();
    toast.success(
      mailSends && (row.path !== null || row.status === "failed")
        ? t`Address saved. Their link is on its way.`
        : t`Address saved.`
    );
    await onChanged();
  };
  let explanation = t`Grasp puts it on the staff list and emails their link to it.`;
  if (!mailSends) {
    explanation = t`Grasp puts it on the staff list. Grasp sends no email here, so their link goes to them from you.`;
  } else if (row.status === "send" && !adding) {
    explanation = t`Grasp emails their link to this address. Already sent it yourself? Mark it as sent instead.`;
  } else if (row.status === "failed") {
    explanation = t`Grasp puts it on the staff list and emails their link again.`;
  } else if (row.path === null) {
    explanation = t`Grasp puts it on the staff list and emails their link once it goes out.`;
  }
  // Sends where Grasp emails the link now; only saves where it doesn't.
  let submitWords = t`Save`;
  if (mailSends && row.status === "failed") {
    submitWords = t`Send again`;
  } else if (mailSends && row.path !== null) {
    submitWords = t`Send`;
  }
  let title = t`Correct the address of ${name}`;
  if (adding) {
    title = t`Add the address of ${name}`;
  } else if (row.status === "send") {
    title = t`Email the link to ${name}`;
  }
  return (
    <Dialog
      onOpenChange={(next) => {
        if (!next) {
          onClose();
        }
      }}
      open
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{explanation}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <Form
            aria-label={title}
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <Field data-invalid={refused !== undefined}>
              <FieldLabel>{t`Email address`}</FieldLabel>
              <Input
                autoComplete="off"
                onValueChange={(value) => {
                  setAddress(value);
                  setRefused(undefined);
                }}
                required
                style={styles.fill}
                type="email"
                value={address}
              />
              <FieldError match="valueMissing">{t`Enter their email address.`}</FieldError>
              <FieldError match="typeMismatch">{t`Enter a whole email address.`}</FieldError>
              {refused === undefined ? null : (
                <FieldError match>{refused}</FieldError>
              )}
            </Field>
          </Form>
        </DialogBody>
        <DialogFooter>
          <DialogClose>{t`Cancel`}</DialogClose>
          <Button disabled={busy} form={formId} type="submit">
            {submitWords}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/** Where the links stand, in one line at the card's foot. */
const useLinksLine = (
  links: readonly LinkToSend[],
  rows: readonly LinkRow[]
): string => {
  const { t } = useLingui();
  const all = links.length;
  const out = links.filter((link) => link.path !== null).length;
  const waiting = all - out;
  const owed = rows.filter(needsAdmin).length;
  if (waiting === 0 && owed > 0) {
    // Out, but not every one reached its person: those wait for the admin (an address, or by hand).
    return plural(owed, {
      one: "Every link is out. # still needs you.",
      other: "Every link is out. # still need you.",
    });
  }
  if (waiting === 0) {
    return plural(all, {
      one: "The one link is out.",
      other: "All # links are out.",
    });
  }
  return t`${out} of ${all} links are out. The others go out on their day, or once their team’s lead has talked.`;
};

/** The table's search and its filter, over it. */
const Toolbar = ({
  query,
  onQuery,
  filter,
  onFilter,
}: {
  query: string;
  onQuery: (query: string) => void;
  filter: LinksFilter;
  onFilter: (filter: LinksFilter) => void;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.toolbar)}>
      <InputGroup size="sm" style={styles.search}>
        <InputGroupAddon>
          <Icon icon={SearchIcon} />
        </InputGroupAddon>
        <InputGroupInput
          aria-label={t`Search links`}
          onValueChange={onQuery}
          placeholder={t`Search by name, team or email`}
          type="search"
          value={query}
        />
        <InputGroupClear aria-label={t`Clear search`} />
      </InputGroup>
      <ToggleGroup
        aria-label={t`Which links to show`}
        onValueChange={(pressed) => {
          // A press on the pressed one lifts nothing: one of the two always shows.
          const [next] = pressed;
          if (next === "attention" || next === "all") {
            onFilter(next);
          }
        }}
        size="sm"
        value={[filter]}
      >
        <ToggleGroupItem value="attention">{t`Needs attention`}</ToggleGroupItem>
        <ToggleGroupItem value="all">
          {t({ message: "All", context: "every link that is out" })}
        </ToggleGroupItem>
      </ToggleGroup>
    </div>
  );
};

/** The table's columns: who, their team, their address, and where their link stands. */
const useColumns = (): DataTableColumn<LinkRow>[] => {
  const { t } = useLingui();
  const words: Record<LinkStatus, string> = {
    failed: t`Didn’t arrive`,
    send: t`To send`,
    sent: t`Sent`,
    waiting: t`Not out yet`,
  };
  const variants = {
    failed: "destructive",
    send: "warning",
    sent: "secondary",
    waiting: "outline",
  } as const;
  return [
    { id: "name", header: t`Name`, value: (row) => row.name, sortable: true },
    { id: "team", header: t`Team`, value: (row) => row.team, sortable: true },
    {
      id: "email",
      header: t`Email`,
      value: (row) => row.email,
      cell: (row) =>
        row.email === "" ? (
          <Text as="span" color="muted" size="sm">{t`No email address`}</Text>
        ) : (
          row.email
        ),
      sortable: true,
    },
    {
      id: "status",
      header: t`Status`,
      value: (row) => statusRank(row.status),
      text: (row) => words[row.status],
      cell: (row) => (
        <Badge size="sm" variant={variants[row.status]}>
          {words[row.status]}
        </Badge>
      ),
      sortable: true,
    },
  ];
};

/** What the card says in the table's place when there is no row to show. */
const NoRows = ({
  filter,
  mailSends,
}: {
  filter: LinksFilter;
  mailSends: boolean;
}) => {
  const { t } = useLingui();
  let title = t`No one takes part yet`;
  let words = t`Everyone who takes part shows here, with their link once it is out.`;
  if (filter === "attention") {
    title = mailSends
      ? t`Every invitation was delivered.`
      : t`Every link that is out has been sent.`;
    words = mailSends
      ? t`No email failed. An address that doesn’t work shows here, to correct.`
      : t`A link that goes out later shows here, to send.`;
  }
  return (
    <Empty>
      <EmptyHeader>
        <EmptyTitle level={3}>{title}</EmptyTitle>
        <EmptyDescription>{words}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  );
};

/** Everyone's link that is out: what needs the admin first, and what to do with each. */
export const InterviewLinks = ({
  rows,
  links,
  mailSends,
  filter,
  onFilter,
  onChanged,
}: {
  /** The table's rows (`linkRows`). */
  rows: readonly LinkRow[];
  links: readonly LinkToSend[];
  /** Whether the deployment sends mail: where it doesn't, every link goes out by hand. */
  mailSends: boolean;
  filter: LinksFilter;
  onFilter: (filter: LinksFilter) => void;
  onChanged: () => Promise<void>;
}) => {
  const { t } = useLingui();
  const { busy, failure, run } = useCoreAction();
  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<string[]>([]);
  const [correcting, setCorrecting] = useState<LinkRow>();
  const columns = useColumns();
  const line = useLinksLine(links, rows);
  // A search looks through everyone, whichever filter is on.
  const shown =
    filter === "attention" && query.trim() === ""
      ? rows.filter(needsAdmin)
      : rows;
  const toSend = rows.filter((row) => row.status === "send");
  const selectedToSend = toSend.filter((row) => selection.includes(row.person));
  const markSent = async (people: string[]): Promise<void> => {
    const marked = await run(
      async (session) => {
        await session.onboarding.linksTaken(people);
        return true;
      },
      undefined,
      // Marking a link that is marked already changes nothing.
      { repeatable: true }
    );
    // Not confirmed: the ticks stay, so the admin can try again beside why.
    if (marked !== true) {
      return;
    }
    setSelection([]);
    await onChanged();
  };
  const actionsOf = (row: LinkRow): DataTableRowAction[] => {
    const { path, person } = row;
    let address: string | undefined;
    if (row.email === "") {
      address = t`Add an address`;
    } else if (row.status === "failed") {
      address = t`Correct the address`;
    } else if (row.status === "send" && mailSends) {
      // Out by hand before Grasp could email it: Grasp sends it now, at the admin's word.
      address = t`Email their link`;
    }
    return [
      ...(address === undefined
        ? []
        : [
            {
              label: address,
              onSelect: () => {
                setCorrecting(row);
              },
            },
          ]),
      ...(path === null
        ? []
        : [
            {
              label: t`Copy link`,
              onSelect: () => {
                void (async () => {
                  const copied = await copyText(
                    fullLink(path, window.location.origin)
                  );
                  if (copied) {
                    toast.success(t`Link copied`);
                  } else {
                    toast.error(t`Copying didn't work`);
                  }
                })();
              },
            },
          ]),
      ...(row.status === "send"
        ? [
            {
              label: t`Mark as sent`,
              onSelect: () => {
                void markSent([person]);
              },
            },
          ]
        : []),
    ];
  };
  return (
    <SettingsGroup
      actions={
        // Links still to send, whatever Grasp sends now: chosen, marked sent, or taken as a list.
        toSend.length === 0 ? undefined : (
          <>
            {selection.length === 0 ? null : (
              <Button
                disabled={busy || selectedToSend.length === 0}
                onClick={() => {
                  void markSent(selectedToSend.map(({ person }) => person));
                }}
                size="sm"
                variant="outline"
              >
                {t`Mark selected as sent`}
              </Button>
            )}
            <Button
              onClick={() => {
                downloadCsv(
                  linksCsv(
                    links.filter((link) =>
                      toSend.some(({ person }) => person === link.person)
                    ),
                    window.location.origin,
                    [t`Name`, t`Email`, t`Team`, t`Link`]
                  ),
                  "grasp-links.csv"
                );
              }}
              size="sm"
              variant="ghost"
            >
              <Icon icon={DownloadIcon} />
              {t`Download CSV`}
            </Button>
          </>
        )
      }
      description={
        mailSends
          ? t`Grasp emails everyone their own link. Here is what still needs you.`
          : t`Grasp sends no email here, so every link goes out by you: copy it, send it, then mark it as sent.`
      }
      flush
      footer={
        links.length === 0 ? undefined : (
          <Text color="muted" size="xs">
            {line}
          </Text>
        )
      }
      title={t`Links`}
    >
      {failure === undefined ? null : (
        <RowAlert variant="destructive">{failure}</RowAlert>
      )}
      {rows.length === 0 ? null : (
        <Toolbar
          filter={filter}
          onFilter={onFilter}
          onQuery={setQuery}
          query={query}
        />
      )}
      {shown.length === 0 ? (
        <NoRows filter={filter} mailSends={mailSends} />
      ) : (
        <DataTable
          aria-label={t`Links`}
          columns={columns}
          getRowId={(row) => row.person}
          onQueryChange={setQuery}
          onSelectionChange={setSelection}
          pageSize={pageSize}
          query={query}
          rowActions={actionsOf}
          rows={shown}
          selectable={toSend.length > 0}
          selection={selection}
          unit={{ one: t`link`, other: t`links` }}
        />
      )}
      {correcting === undefined ? null : (
        <AddressDialog
          mailSends={mailSends}
          onChanged={onChanged}
          onClose={() => {
            setCorrecting(undefined);
          }}
          row={correcting}
        />
      )}
    </SettingsGroup>
  );
};
