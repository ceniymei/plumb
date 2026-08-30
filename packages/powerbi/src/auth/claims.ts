/**
 * Reading a token without verifying it.
 *
 * Split out from the sign-in code so that anything wanting to know when a token
 * dies — the query path included — can ask without pulling MSAL in behind it.
 * Nothing here is a security check: the service verifies the signature, we only
 * read the claims to explain ourselves.
 */
export function decodeTokenClaims(accessToken: string): Record<string, unknown> {
  const part = accessToken.split(".")[1];
  if (!part) throw new Error("Access token is not a JWT.");
  const json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
  return JSON.parse(json) as Record<string, unknown>;
}

/**
 * When this token stopped being usable, if it has.
 *
 * Returns null when the token is still good, or when it cannot be read at all —
 * an unreadable token is a different problem, and guessing "expired" about it
 * would send the reader after the wrong thing.
 */
export function expiredAt(accessToken: string): Date | null {
  try {
    const exp = decodeTokenClaims(accessToken)["exp"];
    if (typeof exp !== "number") return null;
    const at = new Date(exp * 1000);
    return at.getTime() < Date.now() ? at : null;
  } catch {
    return null;
  }
}
