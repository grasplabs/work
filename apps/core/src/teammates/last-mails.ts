import type { ConnectionId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { onlyNames, quotesAnother } from "@grasp-os/shared/pasted-mail";
import type { SyncAbout } from "@grasp-os/shared/sync";
import { cleanTeammateText } from "@grasp-os/shared/teammates";

import { memberOf } from "../auth/identity.ts";
import { ownSyncedReaderAs } from "../brain/index.ts";
import type { AboutAfter } from "../brain/index.ts";
import { citeKeyOf, writtenMailOf } from "../home/brief.ts";
import type { WrittenMail } from "../home/brief.ts";
import { addressIn, companyAddresses, readHomeReach } from "../home/calls.ts";
import { homeConnectionsOf } from "../home/choices.ts";
import { machineSender } from "../home/mail-text.ts";
import { inTurns } from "../platform/in-turns.ts";
import { wordsIn } from "./writing.ts";

// The last mails between a person and whom a teammate's reply to them goes
// to, as a colleague would look at them before answering. What could go
// wrong, and what stops it:
//
// - Somebody else's mailbox is read, or one switched off: only the person's
//   own store is asked, as they, for what came to mailboxes that are on for
//   their Home, and that is asked again before a model is told of it.
// - What was written for inside goes out: only a mail from that very address,
//   or one the mailbox itself says the person sent to it. Never the rest of
//   its thread, nor one that passes on what somebody else wrote.
// - A stranger's mail names a customer, and gets told what they wrote: an
//   address the request only has in its words is looked up nowhere. Nor is
//   one a machine writes from, as it writes for many people.
// - A mail only says who it is from: whoever tells the writer of one from
//   outside tells it as the sender's word (writing.ts).
// - The reply waits for a mailbox: what isn't there in time is left out.

const lookMs = 2000;
const windowMs = 60 * 86_400_000;
const mailsMax = 3;

export interface MailboxLook {
  /** The latest first. */
  mails: WrittenMail[];
  /** Whether the look ended, or had to be left with nothing found. */
  answered: boolean;
  /** Whether each mailbox a mail came from may still be read. */
  stands: () => Promise<boolean>;
}

/** `personId` as their Home knows them; none once they are gone. */
const personOf = async (env: Env, personId: string) => {
  const [member, known] = await Promise.all([
    memberOf(env, personId),
    env.DB.prepare("select name,email from users where id=?")
      .bind(personId)
      .first<{ name: string; email: string }>(),
  ]);
  return member === undefined || known === null
    ? undefined
    : { ...member, ...known };
};

/** `personId`'s last mails with `address`, but the one that `task` holds: most likely the one to answer. */
export const lastMailsWith = async (
  env: Env,
  personId: string,
  contact: string,
  task: string
): Promise<MailboxLook> => {
  const address = contact.trim().toLowerCase();
  const started = Date.now();
  const until = new Date();
  const from = new Date(started - windowMs);
  const isLate = () => Date.now() - started >= lookMs;
  const asked = ` ${wordsIn(task).join(" ")} `;
  const found: { mail: WrittenMail; connectionId: ConnectionId }[] = [];
  const look = async () => {
    if (onlyNames(task, address) || machineSender(address)) {
      return;
    }
    const person = await personOf(env, personId);
    if (person === undefined) {
      return;
    }
    const [{ own, suites }, reader] = await Promise.all([
      readHomeReach(env, person),
      ownSyncedReaderAs(env, personId),
    ]);
    if (own.has(address) || companyAddresses(env, [person.email])(address)) {
      return;
    }
    const isTheirs = (about: SyncAbout): boolean => {
      if (!("thread" in about) || about.automated) {
        return false;
      }
      const at = Date.parse(about.at);
      return (
        at >= from.getTime() &&
        at < until.getTime() &&
        (about.sent === true
          ? about.to.some((to) => addressIn(to) === address)
          : addressIn(about.from) === address)
      );
    };
    await inTurns(suites, async ({ connectionId }) => {
      let after: AboutAfter | null | undefined;
      let left = mailsMax;
      while (after !== null && left > 0 && !isLate()) {
        // oxlint-disable-next-line no-await-in-loop -- the last item of a page starts the next
        const page = await reader.about(connectionId, {
          kind: "mail",
          from,
          until,
          who: address,
          ...(after && { after }),
        });
        after = page.next;
        for (const source of page.sources) {
          if (isTheirs(source.about) && left > 0 && !isLate()) {
            // Facts can refresh without changing the text version: recheck with the body read.
            // oxlint-disable-next-line no-await-in-loop -- stops at the last one wanted
            const mail = await writtenMailOf(
              reader,
              {
                key: citeKeyOf(source),
                connectionId,
                version: source.version,
              },
              isTheirs
            );
            const words = mail === null ? [] : wordsIn(mail.text);
            if (
              mail !== null &&
              !mail.passedOn &&
              // Their address in it: most likely their own mail, under a line no cut knows.
              !(
                mail.yours &&
                (mail.text.toLowerCase().includes(address) ||
                  quotesAnother(mail.text, own))
              ) &&
              words.length > 0 &&
              !asked.includes(` ${words.join(" ")} `)
            ) {
              // Others could hold an order its person can't read.
              const text = cleanTeammateText(mail.text);
              found.push({ mail: { ...mail, text }, connectionId });
              left -= 1;
            }
          }
        }
      }
    });
  };
  const ended = await Promise.race([
    look()
      .then(() => !isLate())
      .catch((error: unknown) => {
        log.warn("teammate.mailbox_unread", errorFields(error));
        return false;
      }),
    scheduler.wait(lookMs).then(() => false),
  ]);
  const latest = found
    .toSorted((a, b) => b.mail.at - a.mail.at)
    .slice(0, mailsMax);
  log.info("teammate.mailbox_read", {
    mails: latest.length,
    ms: Date.now() - started,
  });
  return {
    mails: latest.map(({ mail }) => mail),
    answered: ended || latest.length > 0,
    stands: async () => {
      if (latest.length === 0) {
        return true;
      }
      const person = await personOf(env, personId);
      if (person === undefined) {
        return false;
      }
      const { enabled } = await homeConnectionsOf(env, person);
      return latest.every(({ connectionId }) => enabled.has(connectionId));
    },
  };
};
