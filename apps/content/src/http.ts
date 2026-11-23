import type { FastifyReply, FastifyRequest } from "fastify";
import {
  ContentDataError,
  mutationFingerprint,
  type Mutation,
} from "@arsvine/core-db";

const MAX_REVISION = 2_147_483_646;

export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function mutationFor(
  request: FastifyRequest,
  options: { revision?: boolean; key?: boolean; body?: unknown } = {},
): Mutation {
  const actor = request.contentActor;
  if (!actor)
    throw new RequestError(
      401,
      "AUTH_REQUIRED",
      "Content authorization is required.",
    );
  const key = request.headers["idempotency-key"];
  if (
    (key === undefined && options.key) ||
    (key !== undefined &&
      (typeof key !== "string" || !/^[!-~]{1,160}$/.test(key)))
  ) {
    throw new RequestError(
      400,
      "IDEMPOTENCY_KEY_REQUIRED",
      "Send a valid Idempotency-Key.",
    );
  }

  let expectedRevision: number | undefined;
  if (options.revision) {
    const header = request.headers["if-match"];
    if (!header) {
      throw new RequestError(
        428,
        "PRECONDITION_REQUIRED",
        "Send the current revision in If-Match.",
      );
    }
    const value = /^"([1-9][0-9]*)"$/.exec(header);
    expectedRevision = value ? Number(value[1]) : undefined;
    if (!expectedRevision || expectedRevision > MAX_REVISION) {
      throw new RequestError(
        400,
        "VALIDATION_FAILED",
        "If-Match must contain a strong revision ETag.",
      );
    }
  }

  return {
    actor: actor.id,
    key: typeof key === "string" ? key : undefined,
    expectedRevision,
    fingerprint: key
      ? mutationFingerprint([
          request.method,
          request.routeOptions.url,
          request.params,
          expectedRevision,
          options.body ?? request.body,
        ])
      : "",
  };
}

export function withRevision(
  reply: FastifyReply,
  current: { revision: number },
) {
  reply.header("ETag", `"${current.revision}"`);
}

export function notFound(): never {
  throw new ContentDataError("NOT_FOUND", "Content was not found.");
}

export function protectedGroup(request: FastifyRequest) {
  const group = request.headers["x-content-access-group"];
  if (typeof group !== "string" || !group || group.length > 160) {
    throw new RequestError(
      400,
      "VALIDATION_FAILED",
      "Provide the verified content access group.",
    );
  }
  return group;
}
