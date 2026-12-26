import assert from "node:assert/strict";
import test from "node:test";
import { isIdentityId, normalizeEmail, parseOwnerGrants } from "../src/grants.js";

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
