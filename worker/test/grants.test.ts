import assert from "node:assert/strict";
import test from "node:test";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { isIdentityId, normalizeEmail, parseOwnerGrants } from "../src/grants.js";
import { verifyDashboardAccessJwt } from "../src/dashboard-auth.js";
import { dashboardCss, dashboardJs, dashboardHtml } from "../src/dashboard-page.js";

const rawGrants = JSON.stringify({
  "owner@example.com": {
    ownerId: "home",
    agents: {
      owner: { allowedAgents: ["owner", "meme", "mozuku", "pi"], scopes: ["tasks:read", "tasks:submit", "tasks:claim", "tasks:complete"] },
      meme: { allowedAgents: ["meme", "mozuku"], scopes: ["tasks:read", "tasks:claim", "tasks:complete"] },
      mozuku: { allowedAgents: ["mozuku", "meme"], scopes: ["tasks:read", "tasks:claim", "tasks:complete"] },
      pi: { allowedAgents: ["pi"], scopes: ["tasks:read", "tasks:claim", "tasks:complete"] },
    },
  },
});

test("owner grant lookup normalizes email and keeps agent grants distinct", () => {
  const grants = parseOwnerGrants(rawGrants);
  assert.equal(grants[normalizeEmail(" Owner@Example.com ")]?.ownerId, "home");
  assert.deepEqual(grants["owner@example.com"]?.agents.meme?.allowedAgents, ["meme", "mozuku"]);
  assert.equal(grants["owner@example.com"]?.agents.meme?.scopes.includes("tasks:submit"), false);
});

test("owner grants reject malformed, empty, unsupported and unbounded identities", () => {
  assert.throws(() => parseOwnerGrants("{"));
  assert.throws(() => parseOwnerGrants("{}"));
  assert.throws(() => parseOwnerGrants(JSON.stringify({ "owner@example.com": { ownerId: "home", agents: { meme: { allowedAgents: ["meme"], scopes: ["admin"] } } } })));
  assert.throws(() => parseOwnerGrants(JSON.stringify({ "owner@example.com": { ownerId: "home", agents: { meme: { allowedAgents: ["pi"], scopes: ["tasks:read"] } } } })));
  assert.equal(isIdentityId("../owner"), false);
  assert.equal(isIdentityId("owner-1"), true);
});

test("dashboard Access JWT requires the expected issuer, audience, and exact owner email", async () => {
  const issuer = "https://test.cloudflareaccess.com";
  const audience = "dashboard-audience";
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = await exportJWK(publicKey);
  jwk.kid = "dashboard-test-key";
  jwk.alg = "RS256";
  jwk.use = "sig";
  const keySet = createLocalJWKSet({ keys: [jwk] });
  const token = await new SignJWT({ email: "owner@example.com" })
    .setProtectedHeader({ alg: "RS256", kid: "dashboard-test-key" })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(privateKey);

  assert.equal(await verifyDashboardAccessJwt(token, issuer, audience, "Owner@Example.com", keySet), true);
  assert.equal(await verifyDashboardAccessJwt(token, issuer, audience, "other@example.com", keySet), false);
  await assert.rejects(verifyDashboardAccessJwt(token, "https://wrong.cloudflareaccess.com", audience, "owner@example.com", keySet));
  await assert.rejects(verifyDashboardAccessJwt(token, issuer, "wrong-audience", "owner@example.com", keySet));
  const pieces = token.split(".");
  pieces[2] = `${pieces[2]?.[0] === "A" ? "B" : "A"}${pieces[2]?.slice(1) ?? ""}`;
  await assert.rejects(verifyDashboardAccessJwt(pieces.join("."), issuer, audience, "owner@example.com", keySet));
});

test("dashboard page renders user data only through safe text nodes and uses no inline script", () => {
  assert.match(dashboardHtml, /lang="ja"/);
  assert.match(dashboardHtml, /\/dashboard\/app\.js/);
  assert.match(dashboardHtml, /details id="filter-panel"/);
  assert.match(dashboardHtml, /もっと過去を見る/);
  assert.match(dashboardJs, /textContent/);
  assert.doesNotMatch(dashboardJs, /\.innerHTML\s*=/);
  assert.doesNotMatch(dashboardHtml, /<script>(?!\s*<\/script>)/);
});

test("dashboard chat maps request and response to their real agents and timestamps", () => {
  assert.match(dashboardJs, /actor: item\.origin/);
  assert.match(dashboardJs, /actor: item\.assignee/);
  assert.match(dashboardJs, /item\.responseAt \|\| item\.updatedAt/);
  assert.match(dashboardJs, /timeZone: "Asia\/Tokyo"/);
  assert.match(dashboardJs, /タスク情報/);
  assert.match(dashboardCss, /@media\(max-width:620px\)/);
  assert.match(dashboardCss, /data-theme="dark"/);
});
