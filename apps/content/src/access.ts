import type { FastifyReply, FastifyRequest } from "fastify";
import {
  type AuthPrincipal,
  hasScopes,
  parseBearerToken,
  verifyAccessToken,
} from "@arsvine/authz";
import { readEnv, readEnvList } from "@arsvine/env";
import { internalServiceUrl, siteConfig } from "@arsvine/site-config";

type Collection = "posts" | "tweets" | "assets" | "ripple";
type Scope =
  | "content:read"
  | "content:write"
  | "content:publish"
  | "content:protected:read"
  | "assets:read"
  | "assets:write"
  | "assets:publish";

type Grant = { scopes: string[]; collections: string[] };
type Actor = {
  principal: AuthPrincipal;
  id: string;
  service: boolean;
  grant?: Grant;
};

declare module "fastify" {
  interface FastifyRequest {
    contentActor: Actor | null;
  }
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((item) => typeof item === "string")
  );
}

function serviceGrant(clientId: string): Grant | undefined {
  const raw = readEnv("CONTENT_CLIENT_GRANTS");
  if (!raw) return undefined;
  const clients: unknown = JSON.parse(raw);
  if (!clients || typeof clients !== "object" || Array.isArray(clients)) {
    throw new Error("Invalid Content service grants.");
  }
  const row = Object.hasOwn(clients, clientId)
    ? (clients as Record<string, unknown>)[clientId]
    : undefined;
  if (row === undefined) return undefined;
  if (
    !row ||
    typeof row !== "object" ||
    !("scopes" in row) ||
    !isStringArray(row.scopes) ||
    !("collections" in row) ||
    !isStringArray(row.collections)
  ) {
    throw new Error("Invalid Content service client grant.");
  }
  return { scopes: row.scopes, collections: row.collections };
}

function actorFor(principal: AuthPrincipal): Actor | null {
  const { client_id: clientId, principal_type: principalType } =
    principal.claims;
  if (typeof clientId !== "string" || !clientId) return null;
  if (principalType === "service") {
    const grant = serviceGrant(clientId);
    return grant
      ? {
          principal,
          service: true,
          grant,
          id: JSON.stringify(["service", clientId, principal.subject]),
        }
      : null;
  }
  if (
    principalType !== "user" ||
    !principal.role ||
    !readEnvList("CONTENT_USER_CLIENT_IDS")?.includes(clientId)
  )
    return null;
  return {
    principal,
    service: false,
    id: JSON.stringify(["user", clientId, principal.subject]),
  };
}

export function canAccess(
  actor: Actor | null,
  scope: Scope,
  collection: Collection,
) {
  if (!actor || !hasScopes(actor.principal, [scope])) return false;
  if (actor.service) {
    return (
      !!actor.grant?.scopes.includes(scope) &&
      actor.grant.collections.includes(collection)
    );
  }
  if (scope === "content:protected:read") return false;
  if (actor.principal.role === "owner") return true;
  return (
    scope === "content:read" ||
    scope === "content:write" ||
    scope === "assets:read"
  );
}

export function authenticate(verifyToken = verifyAccessToken) {
  return (scope: Scope, collection: Collection, also: readonly Scope[] = []) =>
    async (request: FastifyRequest, reply: FastifyReply) => {
      let principal: AuthPrincipal;
      try {
        const token = parseBearerToken(request.headers.authorization);
        if (!token) {
          return reply
            .header("WWW-Authenticate", "Bearer")
            .code(401)
            .send({ error: { code: "AUTH_REQUIRED" } });
        }
        principal = await verifyToken(token, {
          issuer: siteConfig.auth.issuer,
          audience: siteConfig.content.resource,
          jwksUrl: internalServiceUrl("auth", siteConfig.auth.jwksUrl),
        });
      } catch {
        return reply
          .header("WWW-Authenticate", 'Bearer error="invalid_token"')
          .code(401)
          .send({ error: { code: "AUTH_INVALID" } });
      }
      const actor = actorFor(principal);
      const required = [scope, ...also];
      if (!required.every((item) => canAccess(actor, item, collection))) {
        return reply
          .header(
            "WWW-Authenticate",
            `Bearer error="insufficient_scope", scope="${required.join(" ")}"`,
          )
          .code(403)
          .send({ error: { code: "INSUFFICIENT_SCOPE" } });
      }
      request.contentActor = actor;
    };
}
