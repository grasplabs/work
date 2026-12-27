import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";

import { guestCodePath, guestSignInPath } from "../src/auth/guest-codes.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import type { mockIdp } from "./idp.ts";
import { captureMail } from "./mail-capture.ts";
import type { CapturedMail } from "./mail-capture.ts";
import { clientOrigin } from "./sign-in-config.ts";
import { routed, sessionCookieName, signedInApi, unique } from "./sign-in.ts";

// Guests as Grasp makes them: invited by an admin, and signed in with the
// code mailed to them (auth/guest-codes.ts).

type Idp = ReturnType<typeof mockIdp>;

/** An address outside the company, no other test's. */
export const outsider = (): string => `guest-${unique()}@partner.test`;

/** Captures what core mails from now on. */
export const mailbox = async (): Promise<CapturedMail> =>
  await captureMail(onboardingStore(env));

export const toOf = (message: EmailMessageBuilder): string => {
  const [to] = [message.to].flat();
  return typeof to === "string" ? to : (to?.email ?? "");
};

/** The mails sent so far to `address`. */
export const mailsTo = (
  mail: CapturedMail,
  address: string
): EmailMessageBuilder[] =>
  mail.sent.filter((message) => toOf(message) === address);

/** The code in the last mail to `address`. */
export const codeIn = (mail: CapturedMail, address: string): string => {
  const text = mailsTo(mail, address).at(-1)?.text ?? "";
  const found = /(?<code>\d{4} \d{4})/u.exec(text)?.groups?.code;
  if (found === undefined) {
    throw new Error("No code went to them");
  }
  return found.replace(" ", "");
};

/**
 * Asks for a code for `email` as the sign-in page does, and waits for
 * what core does after answering: the status and body it answered.
 */
export const askCode = async (email: string) => {
  const ctx = createExecutionContext();
  const response = await routed(
    `/api/auth${guestCodePath}`,
    {
      method: "POST",
      headers: { origin: clientOrigin, "content-type": "application/json" },
      body: JSON.stringify({ email, type: "sign-in" }),
    },
    env,
    ctx
  );
  const answer = { status: response.status, body: await response.text() };
  await waitOnExecutionContext(ctx);
  return answer;
};

/** Signs in with `otp`: the session cookie, or what refused it. */
export const codeSignIn = async (
  email: string,
  otp: string,
  coreEnv: Env = env
): Promise<{ session?: string; refused?: string }> => {
  const response = await routed(
    `/api/auth${guestSignInPath}`,
    {
      method: "POST",
      headers: { origin: clientOrigin, "content-type": "application/json" },
      body: JSON.stringify({ email, otp }),
    },
    coreEnv
  );
  const session = response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0] ?? "")
    .find(
      (pair) => pair.startsWith(`${sessionCookieName}=`) && !pair.endsWith("=")
    );
  if (session !== undefined) {
    return { session };
  }
  return { refused: `${response.status} ${await response.text()}` };
};

/** An admin, and `address` invited as a guest by them. */
export const invited = async (idp: Idp, address = outsider()) => {
  const admin = await signedInApi(idp, "admin");
  const { userId } = await admin.api.members.inviteGuest(address);
  return { admin, address, userId };
};

/** A guest invited, mailed a code and signed in with it. */
export const signedInGuest = async (idp: Idp) => {
  const mail = await mailbox();
  const guest = await invited(idp);
  await askCode(guest.address);
  const signedIn = await codeSignIn(guest.address, codeIn(mail, guest.address));
  if (signedIn.session === undefined) {
    throw new Error(`The guest wasn't signed in: ${signedIn.refused}`);
  }
  return { ...guest, mail, session: signedIn.session };
};
