export const TASK_SCOPES = ["tasks:read", "tasks:submit", "tasks:claim", "tasks:complete"] as const;

export interface AgentGrant {
  allowedAgents: string[];
  scopes: string[];
}

export interface OwnerGrant {
  ownerId: string;
  agents: Record<string, AgentGrant>;
}

export type OwnerGrants = Record<string, OwnerGrant>;

export function parseOwnerGrants(raw: string): OwnerGrants {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new Error("AGENT_GRANTS_JSON must be valid JSON");
  }
  if (!isRecord(value)) throw new Error("AGENT_GRANTS_JSON must be an object keyed by Access email");

  const grants: OwnerGrants = {};
  for (const [emailValue, ownerValue] of Object.entries(value)) {
    const email = normalizeEmail(emailValue);
    if (!isEmail(email) || !isRecord(ownerValue) || !isIdentityId(ownerValue.ownerId) || !isRecord(ownerValue.agents)) {
      throw new Error("Each owner grant needs a valid email, ownerId, and agents object");
    }
    const agents: Record<string, AgentGrant> = {};
    for (const [agentId, agentValue] of Object.entries(ownerValue.agents)) {
      if (!isIdentityId(agentId) || !isRecord(agentValue) || !isStringArray(agentValue.allowedAgents) || !isStringArray(agentValue.scopes)) {
        throw new Error(`Invalid agent grant for ${agentId}`);
      }
      const allowedAgents = [...new Set(agentValue.allowedAgents)];
      const scopes = [...new Set(agentValue.scopes)];
      if (!allowedAgents.includes(agentId) || allowedAgents.some((item) => !isIdentityId(item))) {
        throw new Error(`Agent ${agentId} must be allowlisted for itself and use valid agent IDs`);
      }
      if (scopes.some((scope) => !(TASK_SCOPES as readonly string[]).includes(scope))) {
        throw new Error(`Agent ${agentId} includes an unsupported scope`);
      }
      agents[agentId] = { allowedAgents, scopes };
    }
    if (Object.keys(agents).length === 0) throw new Error(`Owner ${email} must have at least one agent grant`);
    for (const grant of Object.values(agents)) {
      if (grant.allowedAgents.some((agentId) => !Object.hasOwn(agents, agentId))) {
        throw new Error(`Owner ${email} allows an agent without a separate grant`);
      }
    }
    grants[email] = { ownerId: ownerValue.ownerId, agents };
  }
  if (Object.keys(grants).length === 0) throw new Error("AGENT_GRANTS_JSON must allow at least one owner");
  return grants;
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function isIdentityId(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
}

function isEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
