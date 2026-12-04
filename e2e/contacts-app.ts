import { testApp } from "../apps/core/test/app-definitions.ts";
import type { TestApp } from "../apps/core/test/app-definitions.ts";

/**
 * A contact list, as an App's chat writes one into its draft (the fake
 * model's `buildsApp`, e2e/model-scripts.ts): spec 8's layout, a table of
 * contacts, a query that lists them and a mutation that adds one, and a
 * page that adds a contact by name and lists them live.
 */
export const contactsApp: TestApp = testApp(
  {
    name: "Contacts",
    tables: {
      contacts: {
        fields: { name: "v.string().max(200)" },
        access: { read: "appMembers", write: "appMembers" },
      },
    },
  },
  {
    "server/contacts.ts": `import { v } from "@grasp-os/sdk";
import { mutation, query } from "@server/_generated/server";

export const list = query({
  args: {},
  returns: v.array(v.string().max(200)),
  handler: async (ctx) => {
    const contacts = await ctx.db.query("contacts").take(100);
    return contacts.map(({ name }) => name);
  },
});

export const add = mutation({
  args: { name: v.string().min(1).max(200) },
  returns: v.id("contacts"),
  handler: async (ctx, args) => await ctx.db.insert("contacts", args),
});
`,
    "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "@grasp-os/sdk/react";
import { Button } from "@grasp-os/app-kit/components/button";
import { Input } from "@grasp-os/app-kit/components/input";
import { useState } from "react";
import { api } from "@server/_generated/api";

const Contacts = () => {
  const names = useQuery(api.contacts.list, {});
  const add = useMutation(api.contacts.add);
  const [name, setName] = useState("");
  return (
    <main className="flex flex-col gap-4 p-6">
      {/* No <form>: a page's frame is sandboxed without forms, so
          the browser submits nothing. */}
      <div className="flex gap-2">
        <Input
          aria-label="Contact's name"
          onChange={(event) => {
            setName(event.target.value);
          }}
          value={name}
        />
        <Button
          onClick={() => {
            void add({ name });
            setName("");
          }}
        >
          Add contact
        </Button>
      </div>
      <ul aria-label="Contacts">
        {(names ?? []).map((each) => (
          <li key={each}>{each}</li>
        ))}
      </ul>
    </main>
  );
};

export const Route = createFileRoute("/")({ component: Contacts });
`,
  }
);

/**
 * The contact list's page with its button saying `button` (the fake
 * model's `changesContacts`, e2e/chat-preview.e2e.ts).
 */
export const contactsPage = (button: string): string =>
  (contactsApp.files["src/routes/index.tsx"] ?? "").replace(
    "Add contact\n",
    `${button}\n`
  );

/**
 * The contact list's server code, each name it lists in capitals when
 * `shouting` (the fake model's `changesContacts`).
 */
export const contactsServer = (shouting: boolean): string =>
  (contactsApp.files["server/contacts.ts"] ?? "").replace(
    "map(({ name }) => name)",
    shouting
      ? "map(({ name }) => name.toUpperCase())"
      : "map(({ name }) => name)"
  );
