import { sha256Hex } from "@grasp-os/shared/encoding";
import { importPKCS8, SignJWT } from "jose";
import { z } from "zod";

// Never take the audience, token endpoint or scope from a service account
// file. A replaced file must neither redirect an assertion nor inherit a
// cached bearer. Only a value (never a Response or stream) crosses requests.
const endpoint = "https://oauth2.googleapis.com/token";
const scope = "https://www.googleapis.com/auth/cloud-platform";
const accountSchema = z.object({
  type: z.literal("service_account"),
  project_id: z.string(),
  client_email: z.email(),
  private_key: z.string(),
});
const tokenSchema = z.object({
  token_type: z.literal("Bearer"),
  access_token: z.string().regex(/^[\w.~/+-]+=*$/u),
  expires_in: z.int().positive(),
});

const mint = async (secret: string, project: string, signal: AbortSignal) => {
  const account = accountSchema.parse(JSON.parse(secret));
  if (account.project_id !== project) {
    throw new Error("Unapproved service account");
  }
  const now = Math.floor(Date.now() / 1000);
  // jose uses Web Crypto for both PKCS#8 import and RS256 signing.
  const key = await importPKCS8(account.private_key, "RS256");
  const assertion = await new SignJWT({ scope })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(account.client_email)
    .setAudience(endpoint)
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(key);
  signal.throwIfAborted();
  const response = await fetch(endpoint, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    redirect: "manual",
    signal,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Token exchange failed");
  }
  const token = tokenSchema.parse(await response.json());
  return {
    value: token.access_token,
    expires: (now + Math.min(token.expires_in - 30, 300)) * 1000,
  };
};

type Token = Awaited<ReturnType<typeof mint>>;
interface Refresh {
  key: string;
  controller: AbortController;
  pending: Promise<Token>;
  readers: number;
  token?: Token;
}
let current: Refresh | undefined;

export const forgetDecisionToken = (token?: Token) => {
  if (token === undefined || current?.token === token) {
    current?.controller.abort();
    current = undefined;
  }
};

export const decisionToken = async (
  secret: string,
  project: string,
  signal: AbortSignal
): Promise<Token> => {
  const key = await sha256Hex(JSON.stringify([secret, project, scope]));
  signal.throwIfAborted();
  if (
    current?.key !== key ||
    (current.token && current.token.expires <= Date.now())
  ) {
    forgetDecisionToken();
    const controller = new AbortController();
    current = {
      key,
      controller,
      pending: mint(secret, project, controller.signal),
      readers: 0,
    };
  }
  const refresh = current;
  refresh.readers += 1;
  const cancelled = Promise.withResolvers<never>();
  const stop = () => {
    cancelled.reject(signal.reason);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const token = await Promise.race([refresh.pending, cancelled.promise]);
    if (refresh !== current || token.expires <= Date.now()) {
      throw new Error("Decision credential expired");
    }
    refresh.token = token;
    return token;
  } finally {
    signal.removeEventListener("abort", stop);
    refresh.readers -= 1;
    if (refresh === current && refresh.readers === 0 && !refresh.token) {
      forgetDecisionToken();
    }
  }
};
