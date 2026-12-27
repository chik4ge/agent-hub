import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { normalizeEmail } from "./grants.js";

export const DASHBOARD_ACCESS_ISSUER = "https://chik4ge.cloudflareaccess.com";
export const DASHBOARD_ACCESS_AUDIENCE = "40f533b0325ab9e7ea96e79d90e326067c005f31888359c4235844a93dbffc34";
const accessKeySets = new Map<string, JWTVerifyGetKey>();

export async function verifyDashboardAccessJwt(
  token: string,
  issuer: string,
  audience: string,
  expectedEmail: string,
  keySet?: JWTVerifyGetKey,
): Promise<boolean> {
  return (await verifyDashboardAccessEmail(token, issuer, audience, [expectedEmail], keySet)) !== null;
}

export async function verifyDashboardAccessEmail(
  token: string,
  issuer: string,
  audience: string,
  allowedEmails: string[],
  keySet?: JWTVerifyGetKey,
): Promise<string | null> {
  const keys = keySet ?? accessKeySet(issuer);
  const { payload } = await jwtVerify(token, keys, { issuer, audience, algorithms: ["RS256"] });
  if (typeof payload.email !== "string") return null;
  const email = normalizeEmail(payload.email);
  return allowedEmails.some((allowed) => normalizeEmail(allowed) === email) ? email : null;
}

function accessKeySet(issuer: string): JWTVerifyGetKey {
  let keySet = accessKeySets.get(issuer);
  if (!keySet) {
    keySet = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    accessKeySets.set(issuer, keySet);
  }
  return keySet;
}
