import { testApp } from "../apps/core/test/app-definitions.ts";
import type { TestApp } from "../apps/core/test/app-definitions.ts";

/**
 * An App that shows a mailbox's unread mail and the next week's meetings as
 * it opens, opens a message, answers it and sums the mailbox up: what it
 * reads, what it sends and what it asks of a model, one of each, for what a
 * draft makes of them (chat-preview.e2e.ts).
 */

const server = `import { KnownError, v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

const mailbox = "office@acme.test";

const header = (
  headers: readonly { name: string; value: string }[] | undefined,
  name: string
) => headers?.find((each) => each.name === name)?.value ?? "";

const letter = v.object({
  id: v.string(),
  from: v.string(),
  subject: v.string(),
  snippet: v.string(),
});

export const overview = action({
  args: {},
  returns: v.object({
    mail: v.array(letter),
    meetings: v.array(
      v.object({ id: v.string(), title: v.string(), starts: v.string() })
    ),
  }),
  handler: async (ctx) => {
    const mail = await ctx.connections.gmail.list({
      userId: mailbox,
      labelIds: ["INBOX", "UNREAD"],
      maxResults: 8,
    });
    const now = Date.now();
    const meetings = await ctx.connections.calendar.list({
      calendarId: mailbox,
      timeMin: new Date(now).toISOString(),
      timeMax: new Date(now + 7 * 24 * 60 * 60 * 1000).toISOString(),
      maxResults: 6,
    });
    return {
      mail: mail.items.map(({ id, snippet, payload }) => ({
        id,
        from: header(payload?.headers, "From").replace(/ <.*$/u, ""),
        subject: header(payload?.headers, "Subject"),
        snippet: snippet ?? "",
      })),
      meetings: meetings.items.map(({ id, summary, start }) => ({
        id: id ?? "",
        title: summary ?? "No title",
        starts: start?.dateTime ?? start?.date ?? "",
      })),
    };
  },
});

export const open = action({
  args: { id: v.string() },
  returns: v.string(),
  handler: async (ctx, { id }) => {
    const message = await ctx.connections.gmail.get({ userId: mailbox, id });
    if (message.body === null || message.body === undefined) {
      throw new KnownError("mail.empty", "This message says nothing.");
    }
    return message.body.content;
  },
});

export const reply = action({
  args: { subject: v.string() },
  returns: v.null(),
  handler: async (ctx, { subject }) => {
    await ctx.connections.gmail.send({
      userId: mailbox,
      to: ["kim@example.com"],
      subject: \`Re: \${subject}\`,
      body: "Thank you, we are on it.",
    });
    return null;
  },
});

export const summary = action({
  args: {},
  returns: v.string(),
  handler: async (ctx) => await ctx.ai.generate({ prompt: "Sum up the mail." }),
});
`;

const page = `import { Button } from "@grasp-os/app-kit/components/button";
import { Card, CardContent, CardHeader, CardTitle } from "@grasp-os/app-kit/components/card";
import { useAction } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";

interface Letter { id: string; from: string; subject: string; snippet: string }
interface Meeting { id: string; title: string; starts: string }

const when = (starts: string) =>
  new Date(starts).toLocaleDateString("en", {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(starts.includes("T") ? { hour: "2-digit", minute: "2-digit" } : {}),
  });

const Desk = () => {
  const read = useAction(api.desk.overview);
  const open = useAction(api.desk.open);
  const reply = useAction(api.desk.reply);
  const summary = useAction(api.desk.summary);
  const [desk, setDesk] = useState<{ mail: Letter[]; meetings: Meeting[] }>();
  const [opened, setOpened] = useState<{ letter: Letter; text: string }>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const load = async () => {
      try {
        setDesk(await read({}));
      } catch {
        setFailed(true);
      }
    };
    void load();
  }, [read]);
  const handleSummary = async () => {
    try {
      await summary({});
    } catch {
      // Grasp says why above the app.
    }
  };
  const handleReply = async (subject: string) => {
    try {
      await reply({ subject });
    } catch {
      // Grasp says why above the app.
    }
  };
  if (desk === undefined) {
    return <output className="block p-6">{failed ? "The mail shows here once it can be read." : "Reading the mail…"}</output>;
  }
  return (
    <main className="flex flex-col gap-6 p-6">
      <div className="flex items-center justify-between gap-4">
        <h1 className="text-xl font-semibold">Front desk</h1>
        <Button variant="outline" onClick={() => { void handleSummary(); }}>Sum up</Button>
      </div>
      <div className="grid gap-6 md:grid-cols-3">
        <section aria-label="Unread mail" className="flex min-w-0 flex-col gap-1 md:col-span-2">
          <h2 className="text-sm font-medium text-muted-foreground">Unread mail</h2>
          <ul className="flex flex-col divide-y">
            {desk.mail.map((letter) => (
              <li key={letter.id} className="flex min-w-0 flex-col gap-1 py-3">
                <button
                  type="button"
                  className="min-w-0 text-left"
                  onClick={() => {
                    void (async () => {
                      setOpened({ letter, text: await open({ id: letter.id }) });
                    })();
                  }}
                >
                  <span className="block truncate font-medium">{letter.subject === "" ? "(no subject)" : letter.subject}</span>
                  <span className="block truncate text-sm text-muted-foreground">{letter.from} · {letter.snippet}</span>
                </button>
                {opened?.letter.id === letter.id ? (
                  <Card>
                    <CardHeader><CardTitle>{letter.from}</CardTitle></CardHeader>
                    <CardContent>
                      <div className="flex flex-col items-start gap-4">
                        <p className="whitespace-pre-line text-sm">{opened.text}</p>
                        <Button onClick={() => { void handleReply(letter.subject); }}>Reply</Button>
                      </div>
                    </CardContent>
                  </Card>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
        <section aria-label="This week" className="flex min-w-0 flex-col gap-1">
          <h2 className="text-sm font-medium text-muted-foreground">This week</h2>
          <ul className="flex flex-col divide-y">
            {desk.meetings.map((meeting) => (
              <li key={meeting.id} className="flex flex-col py-3">
                <span className="font-medium">{meeting.title}</span>
                <span className="text-sm text-muted-foreground">{when(meeting.starts)}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
};

export const Route = createFileRoute("/")({ component: Desk });
`;

/** The mail App: its code, and the connections and model it declares. */
export const mailApp = (): TestApp =>
  testApp(
    {
      bindings: [
        'binding.connector("gmail", { contract: "google-workspace.gmail.users.messages@1", actions: ["get", "list", "send"] })',
        'binding.connector("calendar", { contract: "google-workspace.calendar.calendars.events@1", actions: ["list"] })',
        "binding.model({ maxOutputTokens: 100 })",
      ],
    },
    { "server/desk.ts": server, "src/routes/index.tsx": page }
  );
