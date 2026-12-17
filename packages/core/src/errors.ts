// Errors with a meaning for whoever asked: services throw these, and the API
// answers with their status (404, 409, 400) and message. Anything else is a 500.
import { z } from 'zod';

/** Something asked for doesn't exist (a run, a check, a session…). */
export class NotFoundError extends Error {
  readonly statusCode = 404;
}

/** It exists, but not in a state that allows this now (something else is running, read-only…). */
export class ConflictError extends Error {
  readonly statusCode = 409;
}

/** The request itself is wrong (missing or invalid input). */
export class BadRequestError extends Error {
  readonly statusCode = 400;
}

/** The input as the schema describes it, or a BadRequestError saying what's wrong with it. */
export function parseInput<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new BadRequestError(z.prettifyError(parsed.error));
  return parsed.data;
}
