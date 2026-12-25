import { onlyInOwnStore } from "@grasp-os/brain/contract";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import migrations from "../src/db/migrations/migrations.js";
import {
  audience,
  readerOf,
  shared,
  syncEvent,
  unique,
} from "./entity-helpers.ts";

// Await rejected RPCs as plain promises so only the assertion handles them.
const called = async <T>(rpc: Promise<T>): Promise<T> => await rpc;

// A shared audience must never admit private facts, even if a caller
// leaves the group out or tries the separate instructions entrypoint.
const about = syncEvent("2026-12-01T10:00:00Z", "Review");

describe("private facts on the current source", () => {
  it("clears only obsolete mail and event facts, keeping the source versions and their texts", async () => {
    const person = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const group = unique("sync:private");
    const reader = readerOf(person);
    const add = async (name: string) => {
      const source = `${group}/${name}`;
      await own.addSource({
        source,
        group,
        text: name,
        change: unique("read"),
        access: { kind: "owner", person },
        about,
      });
      return { source, version: 1, reader };
    };
    const mail = await add("mail");
    const event = await add("event");
    const current = await add("current");
    const cleared = await runInDurableObject(own, (_store, state) => {
      const { sql } = state.storage;
      return state.storage.transactionSync(() => {
        for (const [kind, source] of [
          ["mail", mail.source],
          ["event", event.source],
        ] as const) {
          sql.exec(
            "UPDATE current_versions SET about_kind = ?, about = ? WHERE source = ?",
            kind,
            JSON.stringify({ title: "Obsolete", at: about.at }),
            source
          );
        }
        sql.exec(migrations.migrations.m0036);
        return sql
          .exec(
            "SELECT source FROM current_versions WHERE about IS NULL AND about_kind IS NULL AND about_at IS NULL ORDER BY source"
          )
          .toArray();
      });
    });
    expect(cleared).toStrictEqual([
      { source: event.source },
      { source: mail.source },
    ]);
    await expect(own.readVersion(mail)).resolves.toMatchObject({
      text: "mail",
      version: 1,
    });
    await expect(own.readVersion(event)).resolves.toMatchObject({
      text: "event",
      version: 1,
    });
    await expect(
      own.readVersion({ ...current, withAbout: true })
    ).resolves.toMatchObject({ text: "current", version: 1, about });
  });

  it("reads only the current citation with its facts and waits for a new sync to replace an older format", async () => {
    const person = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const group = unique("sync:calendar");
    const source = `${group}/event`;
    const input = {
      source,
      group,
      text: "Review",
      about,
      access: { kind: "owner" as const, person },
    };
    const reader = readerOf(person);
    const request = { source, version: 1, reader, withAbout: true as const };
    const window = {
      reader,
      kind: "event" as const,
      prefixes: [`${group}/`],
      from: new Date("2026-12-01T00:00:00Z"),
      until: new Date("2026-12-02T00:00:00Z"),
    };
    await own.addSource({ ...input, change: "first" });
    await runInDurableObject(own, (_store, state) => {
      state.storage.sql.exec(
        "UPDATE current_versions SET about_kind = 'event', about = ? WHERE source = ?",
        JSON.stringify({ at: about.at, title: about.title, pending: true }),
        source
      );
    });
    const read = async () => {
      const current = await own.readVersion(request);
      const { sources: listed } = await own.listAbout(window);
      return {
        version:
          current === null
            ? null
            : { text: current.text, about: current.about },
        listed,
      };
    };
    await expect(read()).resolves.toStrictEqual({
      version: null,
      listed: [],
    });
    await expect(
      own.addSource({ ...input, change: "relisted" })
    ).resolves.toMatchObject({ version: 1 });
    await expect(read()).resolves.toStrictEqual({
      version: { text: input.text, about },
      listed: [{ source, version: 1, about }],
    });
    await own.addSource({ ...input, change: "moved", text: "Review tomorrow" });
    await expect(own.readVersion(request)).resolves.toBeNull();
    await expect(
      own.readVersion({ source, version: 1, reader })
    ).resolves.toMatchObject({
      source,
      version: 1,
      text: input.text,
    });
  });

  it("keeps facts only in a person's own sync group", async () => {
    const group = unique("sync:mail");
    const source = `${group}/event`;
    const added = {
      source,
      text: "Review",
      change: unique("read"),
      about,
      access: audience("company"),
    };
    await expect(called(shared().addSource(added))).rejects.toThrow(
      onlyInOwnStore
    );
    await expect(
      called(shared().addSource({ ...added, group }))
    ).rejects.toThrow(onlyInOwnStore);
    const person = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const personal = { ...added, access: { kind: "owner" as const, person } };
    await expect(called(own.addSource(personal))).rejects.toThrow(
      onlyInOwnStore
    );
    const instructions = { ...personal, source: unique("instructions:own") };
    await expect(called(own.addInstructions(instructions))).rejects.toThrow(
      "about"
    );
    await expect(own.addSource({ ...personal, group })).resolves.toMatchObject({
      source,
      version: 1,
    });
  });

  it("keeps an existing source and its readers when the store gains mail and event facts", async () => {
    const person = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const source = unique("sync:old");
    const text = "Existing correspondence";
    await own.addSource({
      source,
      change: unique("read"),
      text,
      access: { kind: "owner", person },
    });
    // Put the populated table back in its shape before 0035, then apply
    // the shipped statements with the current pointer and file still held.
    const row = await runInDurableObject(own, (_store, state) => {
      const { sql } = state.storage;
      return state.storage.transactionSync(() => {
        sql.exec("DROP INDEX current_versions_about_idx");
        sql.exec("ALTER TABLE current_versions DROP COLUMN about_kind");
        sql.exec("ALTER TABLE current_versions DROP COLUMN about_at");
        sql.exec("ALTER TABLE current_versions DROP COLUMN about");
        for (const statement of migrations.migrations.m0035.split(
          "--> statement-breakpoint"
        )) {
          sql.exec(statement);
        }
        return sql
          .exec(
            "SELECT version, about_kind, about_at, about FROM current_versions JOIN source_versions ON version_row = row WHERE current_versions.source = ?",
            source
          )
          .one();
      });
    });
    expect(row).toStrictEqual({
      version: 1,
      about_kind: null,
      about_at: null,
      about: null,
    });
    await expect(
      own.readVersion({ source, version: 1, reader: readerOf(person) })
    ).resolves.toMatchObject({ text });
  });

  it("removes the facts with the pointer on removal and erasure", async () => {
    const person = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const group = unique("sync:calendar");
    const add = async (source: string) =>
      await own.addSource({
        source,
        group,
        about,
        change: unique("read"),
        text: "Review",
        access: { kind: "owner", person },
      });
    const removed = `${group}/removed`;
    const erased = `${group}/erased`;
    await add(removed);
    await add(erased);
    const remaining = async () =>
      await runInDurableObject(own, (_store, state) =>
        state.storage.sql
          .exec(
            "SELECT source FROM current_versions WHERE about IS NOT NULL ORDER BY source"
          )
          .toArray()
      );
    await expect(remaining()).resolves.toStrictEqual([
      { source: erased },
      { source: removed },
    ]);
    await own.removeSources({ sources: [removed] });
    await expect(remaining()).resolves.toStrictEqual([{ source: erased }]);
    await own.eraseSource({ source: erased, reason: "deleted" });
    await expect(remaining()).resolves.toStrictEqual([]);
  });

  it("lists a reader's own sources by the time their facts name, of one kind, latest or earliest first, page by page, and nothing of anyone else's", async () => {
    const person = unique("person");
    const other = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const group = unique("sync:calendar");
    const add = async (source: string, facts: typeof about | typeof mail) =>
      await own.addSource({
        source: `${group}/${source}`,
        group,
        about: facts,
        change: unique("read"),
        text: facts.title,
        access: { kind: "owner" as const, person },
      });
    const mail = {
      at: "2026-12-01T09:00:00Z",
      title: "Contract",
      thread: "t",
      sent: false,
      to: [],
      automated: false,
      inInbox: null,
      category: null,
      from: null,
      fromName: null,
      link: null,
      bodyLength: 0,
    };
    await add("early", { ...about, at: "2026-12-01T08:00:00Z" });
    await add("late", { ...about, at: "2026-12-01T11:00:00+01:00" });
    await add("before", { ...about, at: "2026-11-30T23:59:59Z" });
    await add("until", { ...about, at: "2026-12-02T00:00:00Z" });
    await add("mail", mail);
    const window = {
      reader: readerOf(person),
      kind: "event" as const,
      prefixes: [`${group}/`],
      from: new Date("2026-12-01T00:00:00Z"),
      until: new Date("2026-12-02T00:00:00Z"),
    };

    const all = await own.listAbout(window);
    const first = await own.listAbout({ ...window, limit: 1 });
    const [last] = first.sources;
    const rest =
      last === undefined
        ? undefined
        : await own.listAbout({
            ...window,
            after: { at: new Date(last.about.at), source: last.source },
          });
    const firstEarly = await own.listAbout({
      ...window,
      order: "earliest",
      limit: 1,
    });
    const [early] = firstEarly.sources;
    const restEarly =
      early === undefined
        ? undefined
        : await own.listAbout({
            ...window,
            order: "earliest",
            after: { at: new Date(early.about.at), source: early.source },
          });
    const mails = await own.listAbout({ ...window, kind: "mail" });
    const theirs = await called(
      own.listAbout({ ...window, reader: readerOf(other) })
    ).catch(String);

    expect({
      all: all.sources.map(({ source, version, about: facts }) => [
        source,
        version,
        facts.at,
      ]),
      first: {
        sources: first.sources.map(({ source }) => source),
        more: first.more,
      },
      rest: rest?.sources.map(({ source }) => source),
      earliest: [
        ...firstEarly.sources.map(({ source }) => source),
        ...(restEarly?.sources.map(({ source }) => source) ?? []),
      ],
      mails: mails.sources.map(({ about: facts }) => facts),
      theirs,
    }).toStrictEqual({
      all: [
        [`${group}/late`, 1, "2026-12-01T11:00:00+01:00"],
        [`${group}/early`, 1, "2026-12-01T08:00:00Z"],
      ],
      first: { sources: [`${group}/late`], more: true },
      rest: [`${group}/early`],
      earliest: [`${group}/early`, `${group}/late`],
      mails: [mail],
      // Another person's own store answers only them.
      theirs: String(
        new Error(
          "The Brain refused it: this store answers only the person whose it is"
        )
      ),
    });
  });

  it("lists the mails from or to one address in a page of their own, however many of others are newer", async () => {
    const person = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const group = unique("sync:mail");
    const nora = "nora@customer.test";
    const mails = [
      { name: "to-nora", from: "me@acme.test", to: ["lena@x.test", nora] },
      { name: "from-nora", from: nora, to: ["me@acme.test"] },
      { name: "names-nora", from: "lena@x.test", to: ["me@acme.test"] },
      { name: "longer", from: `eleo${nora}`, to: [`${nora}.example`] },
      { name: "nobody", from: null, to: [] },
    ];
    for (const [i, { name, from, to }] of mails.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- kept one by one, as a sync keeps them
      await own.addSource({
        source: `${group}/${name}`,
        group,
        about: {
          at: `2026-12-01T0${i + 1}:00:00Z`,
          title: `About ${nora}`,
          thread: "t",
          sent: null,
          to,
          automated: false,
          inInbox: null,
          category: null,
          from,
          fromName: nora,
          link: null,
          bodyLength: 0,
        },
        change: unique("read"),
        text: name,
        access: { kind: "owner" as const, person },
      });
    }
    const window = {
      reader: readerOf(person),
      kind: "mail" as const,
      prefixes: [`${group}/`],
      from: new Date("2026-12-01T00:00:00Z"),
      until: new Date("2026-12-02T00:00:00Z"),
      who: nora,
    };
    const listed = async (more: { limit?: number }) => {
      const page = await own.listAbout({ ...window, ...more });
      return {
        names: page.sources.map(({ source }) => source.slice(group.length + 1)),
        more: page.more,
      };
    };

    await expect(listed({ limit: 1 })).resolves.toStrictEqual({
      names: ["from-nora"],
      more: true,
    });
    await expect(listed({ limit: 2 })).resolves.toStrictEqual({
      names: ["from-nora", "to-nora"],
      more: false,
    });
  });

  it("pages past items of one time one by one, in either order, with none repeated or skipped", async () => {
    const person = unique("person");
    const own = env.BRAIN_STORE.getByName(`person:${person}`);
    const group = unique("sync:calendar");
    for (const name of ["b", "a", "c", "d"]) {
      // oxlint-disable-next-line no-await-in-loop -- kept one by one, as a sync keeps them
      await own.addSource({
        source: `${group}/${name}`,
        group,
        about: {
          ...about,
          at: name === "d" ? "2026-12-01T09:00:00Z" : about.at,
        },
        change: unique("read"),
        text: about.title,
        access: { kind: "owner" as const, person },
      });
    }
    const window = {
      reader: readerOf(person),
      kind: "event" as const,
      prefixes: [`${group}/`],
      from: new Date("2026-12-01T00:00:00Z"),
      until: new Date("2026-12-02T00:00:00Z"),
    };
    const paged = async (order: "latest" | "earliest") => {
      const seen: string[] = [];
      let after: { at: Date; source: string } | undefined;
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- each page starts after the last
        const page = await own.listAbout({ ...window, order, limit: 1, after });
        const [item] = page.sources;
        if (item === undefined) {
          return seen;
        }
        seen.push(item.source.slice(group.length + 1));
        after = { at: new Date(item.about.at), source: item.source };
      }
    };
    const whole = async (order: "latest" | "earliest") => {
      const { sources } = await own.listAbout({ ...window, order });
      return sources.map(({ source }) => source.slice(group.length + 1));
    };

    expect({
      latest: await paged("latest"),
      earliest: await paged("earliest"),
      wholeLatest: await whole("latest"),
      wholeEarliest: await whole("earliest"),
    }).toStrictEqual({
      latest: ["c", "b", "a", "d"],
      earliest: ["d", "a", "b", "c"],
      wholeLatest: ["c", "b", "a", "d"],
      wholeEarliest: ["d", "a", "b", "c"],
    });
  });
});
