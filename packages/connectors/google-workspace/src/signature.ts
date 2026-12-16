// The sign-in reader and Home both read the token owner's send-as list.
// Home asks for no SMTP settings and takes no alias's signature.
export const sendAsPath = "/gmail/v1/users/me/settings/sendAs";
export const signatureFields = "sendAs(sendAsEmail,isPrimary,signature)";
export const primarySignature = (
  addresses: readonly {
    isPrimary?: boolean | null | undefined;
    signature?: string | null | undefined;
  }[]
): string | null =>
  addresses.find(({ isPrimary }) => isPrimary === true)?.signature ?? null;
