/**
 * Microsoft's side of the client's Teams bot, as the real connect reaches
 * it behind core in core's tests: Entra issues the bot's token for its
 * secret, and the Bot Connector, on the `serviceUrl` host Teams names,
 * takes activities only with a token Entra issued and reads a
 * conversation's members from its roster. Tests set the roster and read
 * back what was posted.
 *
 * Self-contained, with nothing from outside the function: it runs inside
 * the Worker that stands in for the internet behind connect
 * (test/connect-providers.ts embeds its source).
 */
export const botConnectorFake = (bot: {
  id: string;
  tenant: string;
  secret: string;
}) => {
  const loginHost = "login.microsoftonline.com";
  const botConnectorHost = "smba.trafficmanager.net";
  const issued = new Set<string>();
  /**
   * Each conversation's activities, as their bodies, in order: each post
   * with the id the Bot Connector gave it, each edit with the id of the
   * activity it replaced (`editOf`).
   */
  const posted: {
    conversation: string;
    activity: unknown;
    id?: string;
    editOf?: string;
  }[] = [];
  /**
   * Every roster read, as `<conversation> <user id>`, or `<conversation> *`
   * for a page of the whole roster.
   */
  const asked: string[] = [];
  /** The roster: `<conversation> <user id>` to what Teams says of them. */
  const members: Record<string, unknown> = {};
  /** Conversations the bot was removed from: Teams refuses its posts there. */
  const uninstalled = new Set<string>();
  /**
   * Posts Teams fails once, by what their body holds: each one met is
   * answered with its status (429 as Teams throttles, 400 as it refuses
   * what a post says, else 502) and
   * forgotten, so it is never refused twice.
   */
  const failing: { conversation: string; holding: string; status: number }[] =
    [];
  /**
   * Posts Teams throttles (429) every time, by what their body holds,
   * until let go (`unthrottle`): however often core tries one again, and
   * whatever its clock says.
   */
  const throttled: { conversation: string; holding: string }[] = [];
  /** The posts Teams failed so (`failing`, `throttled`), in order. */
  const refused: typeof failing = [];
  /**
   * Posts Teams holds back, once, by what their body holds, as a slow
   * Teams does: each answered only once let go (`letGo`).
   */
  const slow: {
    conversation: string;
    holding: string;
    met: boolean;
    letGo: boolean;
  }[] = [];

  /** Until a post in `conversation` that `said` (`slow`) is let go. */
  const heldBack = async (conversation: string, said: string) => {
    const held = slow.find(
      (each) =>
        each.conversation === conversation &&
        !each.met &&
        said.includes(each.holding)
    );
    if (held === undefined) {
      return;
    }
    held.met = true;
    while (!held.letGo) {
      // oxlint-disable-next-line no-await-in-loop -- until let go
      await scheduler.wait(20);
    }
  };

  const membersPath =
    /\/v3\/conversations\/(?<conversation>[^/]+)\/members\/(?<member>[^/]+)$/u;
  const rosterPath =
    /\/v3\/conversations\/(?<conversation>[^/]+)\/pagedMembers$/u;
  /** Members a roster page holds here: small, so tests page through. */
  const rosterPageSize = 2;
  const activitiesPath =
    /\/v3\/conversations\/(?<conversation>[^/]+)\/activities(?:\/[^/]+)?$/u;
  const editPath =
    /\/v3\/conversations\/(?<conversation>[^/]+)\/activities\/(?<activity>[^/]+)$/u;

  const token = async (request: Request): Promise<Response | undefined> => {
    const form = new URLSearchParams(await request.clone().text());
    if (form.get("client_id") !== bot.id) {
      return undefined;
    }
    if (
      form.get("grant_type") !== "client_credentials" ||
      form.get("client_secret") !== bot.secret ||
      form.get("scope") !== "https://api.botframework.com/.default"
    ) {
      return Response.json({ error: "invalid_client" }, { status: 401 });
    }
    const value = `bot-token-${crypto.randomUUID()}`;
    issued.add(value);
    return Response.json({
      token_type: "Bearer",
      expires_in: 3600,
      access_token: value,
    });
  };

  /**
   * Teams throttling a post, with a `retry-after` longer than connect
   * waits out itself: passed back to core.
   */
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the fake runs as its own script, from this function's source alone
  const tooMany = (): Response =>
    Response.json(
      { error: { code: "TooManyRequests" } },
      { status: 429, headers: { "retry-after": "60" } }
    );

  /**
   * Takes a post in `conversation`, unless the bot was taken out of it
   * (`uninstall`).
   */
  const post = (conversation: string, body: unknown): Response => {
    if (uninstalled.has(conversation)) {
      return Response.json(
        {
          error: {
            code: "BotNotInConversationRoster",
            message: "The bot is not part of the conversation roster.",
          },
        },
        { status: 403 }
      );
    }
    const said = JSON.stringify(body);
    const throttle = throttled.find(
      (each) =>
        each.conversation === conversation && said.includes(each.holding)
    );
    if (throttle !== undefined) {
      refused.push({ ...throttle, status: 429 });
      return tooMany();
    }
    const fails = failing.findIndex(
      (each) =>
        each.conversation === conversation && said.includes(each.holding)
    );
    if (fails !== -1) {
      const [failed] = failing.splice(fails, 1);
      if (failed !== undefined) {
        refused.push(failed);
      }
      if (failed?.status === 429) {
        return tooMany();
      }
      if (failed?.status === 400) {
        // Refused for what it says, as Teams refuses a card it can't show.
        return Response.json(
          { error: { code: "BadArgument", message: "Invalid card." } },
          { status: 400 }
        );
      }
      return Response.json(
        { error: { code: "ServiceError", message: "Try again later." } },
        { status: 502 }
      );
    }
    const id = `activity-${posted.length + 1}`;
    posted.push({ conversation, activity: body, id });
    return Response.json({ id }, { status: 201 });
  };

  /** One page of `conversation`'s whole roster, from the token `url` names. */
  const rosterPage = (conversation: string, url: URL): Response => {
    asked.push(`${conversation} *`);
    const everyone = Object.entries(members)
      .filter(([key]) => key.startsWith(`${conversation} `))
      .map(([, member]) => member);
    const from = Number(url.searchParams.get("continuationToken") ?? "0");
    const to = from + rosterPageSize;
    return Response.json({
      members: everyone.slice(from, to),
      ...(to < everyone.length ? { continuationToken: String(to) } : {}),
    });
  };

  /** Edits to refuse in each conversation, as Teams throttling does (`refuseEdits`). */
  const editsRefused = new Map<string, number>();

  /**
   * An edit in `conversation` of the activity `editOf`, unless Teams is to
   * refuse it as too many requests (`refuseEdits`).
   */
  const edit = (
    conversation: string,
    editOf: string,
    body: unknown
  ): Response => {
    const refusing = editsRefused.get(conversation) ?? 0;
    if (refusing > 0) {
      editsRefused.set(conversation, refusing - 1);
      return Response.json(
        { error: { code: "TooManyRequests" } },
        { status: 429, headers: { "retry-after": "0" } }
      );
    }
    posted.push({ conversation, activity: body, editOf });
    return Response.json({ id: editOf });
  };

  /** One member of a conversation, by `<conversation> <user id>`. */
  const memberOf = (key: string): Response => {
    asked.push(key);
    return Object.hasOwn(members, key)
      ? Response.json(members[key])
      : Response.json({ error: { code: "MemberNotFound" } }, { status: 404 });
  };

  /** A path's part, as it named it. */
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- the fake runs as its own script, from this function's source alone
  const decoded = (part: string | undefined): string =>
    decodeURIComponent(part ?? "");

  const botConnector = async (request: Request, url: URL) => {
    const bearer = (request.headers.get("authorization") ?? "").replace(
      /^Bearer /u,
      ""
    );
    if (!issued.has(bearer)) {
      return Response.json({ message: "Unauthorized" }, { status: 401 });
    }
    const member = membersPath.exec(url.pathname)?.groups;
    if (request.method === "GET" && member !== undefined) {
      return memberOf(
        `${decoded(member.conversation)} ${decoded(member.member)}`
      );
    }
    const roster = rosterPath.exec(url.pathname)?.groups;
    if (request.method === "GET" && roster !== undefined) {
      return rosterPage(decoded(roster.conversation), url);
    }
    const activity = activitiesPath.exec(url.pathname)?.groups;
    if (request.method === "POST" && activity !== undefined) {
      const body: unknown = await request.json();
      await heldBack(decoded(activity.conversation), JSON.stringify(body));
      return post(decoded(activity.conversation), body);
    }
    const edited = editPath.exec(url.pathname)?.groups;
    if (request.method === "PUT" && edited !== undefined) {
      return edit(
        decoded(edited.conversation),
        decoded(edited.activity),
        await request.json()
      );
    }
    return Response.json({ error: { code: "NotFound" } }, { status: 404 });
  };

  return {
    /**
     * What reached the Bot Connector in `conversation` alone, in order:
     * its posts and edits, its roster reads, what Teams failed there
     * (`failing`, `throttled`), and the posts it holds back now
     * (`holdOnce`), by what each holds.
     */
    reachedIn: (conversation: string) => ({
      posted: posted.filter((each) => each.conversation === conversation),
      asked: asked.filter((key) => key.startsWith(`${conversation} `)),
      refused: refused.filter((each) => each.conversation === conversation),
      held: slow
        .filter(
          (each) =>
            each.conversation === conversation && each.met && !each.letGo
        )
        .map(({ holding }) => ({ conversation, holding })),
    }),
    /** Teams holds back, until let go, the next post in `conversation` holding `holding`. */
    holdOnce: (conversation: string, holding: string) => {
      slow.push({ conversation, holding, met: false, letGo: false });
    },
    /** Teams answers the posts it holds back in `conversation`. */
    letGo: (conversation: string) => {
      for (const each of slow) {
        if (each.conversation === conversation) {
          each.letGo = true;
        }
      }
    },
    /** Teams refuses the next `count` edits in `conversation`. */
    refuseEdits: (conversation: string, count: number) => {
      editsRefused.set(conversation, count);
    },
    /** Removes the bot from `conversation`, as uninstalling its app does. */
    uninstall: (conversation: string) => {
      uninstalled.add(conversation);
    },
    /** Teams fails, once, with `status`, the next post in `conversation` holding `holding`. */
    failOnce: (conversation: string, holding: string, status = 502) => {
      failing.push({ conversation, holding, status });
    },
    /** Teams throttles every post in `conversation` holding `holding`, until `unthrottle` of the same. */
    throttle: (conversation: string, holding: string) => {
      throttled.push({ conversation, holding });
    },
    /** Teams takes the posts in `conversation` holding `holding` again (`throttle`). */
    unthrottle: (conversation: string, holding: string) => {
      const at = throttled.findIndex(
        (each) => each.conversation === conversation && each.holding === holding
      );
      if (at !== -1) {
        throttled.splice(at, 1);
      }
    },
    /** Adds to the roster, `<conversation> <user id>` to each member. */
    setMembers: (next: Record<string, unknown>) => {
      Object.assign(members, next);
    },
    /** Microsoft's answer to `request`, or undefined when it isn't the bot's. */
    answer: async (request: Request): Promise<Response | undefined> => {
      const url = new URL(request.url);
      if (
        url.hostname === loginHost &&
        request.method === "POST" &&
        url.pathname === `/${bot.tenant}/oauth2/v2.0/token`
      ) {
        return await token(request);
      }
      if (url.hostname === botConnectorHost) {
        return await botConnector(request, url);
      }
      return undefined;
    },
  };
};
