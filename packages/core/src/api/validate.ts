// Request bodies, validated: bad input gets a 400 that says what's wrong
// instead of failing somewhere inside with a 500.
import { INPUTS, RoutineInputSchema, VariantSchema, VISION_DEFICIENCIES } from '@pwt/shared';
import { z } from 'zod';
import { parseInput } from '../errors.ts';

/** A request body checked against its schema (a missing body counts as {}). */
export const parse = <S extends z.ZodType>(schema: S, value: unknown): z.output<S> => parseInput(schema, value ?? {});

const id = z.string().min(1).max(200);
const size = z.enum(['phone', 'tablet', 'desktop']);

export const Bodies = {
  activate: z.object({ branches: z.record(z.string(), z.string()).optional() }),
  createSession: z.object({ deviceId: id, url: z.string().optional(), label: z.string().max(200).optional() }),
  navigate: z.object({ url: z.string().min(1) }),
  history: z.object({ action: z.enum(['back', 'forward', 'reload']) }),
  label: z.object({ label: z.string().max(200).optional() }),
  device: z.object({ deviceId: id }),
  recorderMode: z.object({ mode: z.enum(['record', 'assert', 'paused']) }),
  checkpoint: z.object({ name: z.string().min(1).max(200) }),
  replay: z.object({ inputs: z.array(RoutineInputSchema).max(200).optional() }),
  showVariant: z.object({ variant: VariantSchema, inputs: z.array(RoutineInputSchema).max(200).optional() }),
  androidDevice: z.object({
    name: z.string().trim().min(1).max(100),
    profile: z.string().min(1).max(40),
    version: z.number().int().min(9).max(40),
    fontScale: z.number().min(0.85).max(2).default(1),
    dark: z.boolean().default(false),
    landscape: z.boolean().default(false),
  }),
  a11yScreen: z.object({ routineId: id, variantId: id.optional(), step: z.number().int().min(0).max(10_000) }),
  a11yPress: z.object({ key: z.string().regex(/^[\w+ ]{1,30}$/, 'a key, e.g. Tab, Shift+Tab, Enter') }),
  a11yWalk: z.object({ max: z.number().int().min(1).max(300).optional() }),
  a11yLocate: z.object({ locator: z.string().min(1).max(500).optional(), css: z.string().min(1).max(1000).optional() }),
  vision: z.object({
    deficiency: z.enum(VISION_DEFICIENCIES),
    textScale: z.union([z.literal(1), z.literal(1.5), z.literal(2)]),
    forcedColors: z.boolean(),
    moreContrast: z.boolean(),
    reducedMotion: z.boolean(),
  }),
  recorderAnswer: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('select'), value: z.string() }),
    z.object({
      kind: z.literal('assert'),
      assert: z.enum(['visible', 'hidden', 'text', 'value', 'count']),
      value: z.union([z.string(), z.number()]).optional(),
    }),
    z.object({ kind: z.literal('upload'), files: z.array(z.object({ name: z.string().min(1).max(255), base64: z.string() })).min(1).max(20) }),
    z.object({ kind: z.literal('type'), value: z.string().max(10_000), input: z.string().min(1).max(80).optional() }),
    z.object({ kind: z.literal('cancel') }),
  ]),
  createSecret: z.object({ hint: z.string().max(100).optional(), value: z.string() }),
  account: z.object({
    name: z.string().trim().min(1).max(100),
    username: z.string().trim().min(1).max(300),
    password: z.string().max(1000).optional(),
    totpKey: z.string().max(2000).nullable().optional(),
    /** These are this site's own values (the account's stay as they are). */
    site: id.optional(),
  }),
  app: z.object({ name: z.string().trim().min(1).max(80) }),
  site: z.object({ name: z.string().trim().min(1).max(100), url: z.string().min(1).max(2000) }),
  size: z.object({ name: z.string().trim().min(1).max(80), width: z.number().int().min(200).max(4000), height: z.number().int().min(200).max(4000), type: size }),
  setSecret: z.object({ value: z.string() }),
  createRun: z.object({
    routineId: id,
    deviceIds: z.array(id).default([]),
    overridesId: z.string().nullable().optional(),
    reset: z.boolean().optional(),
    slowMo: z.number().int().min(0).max(5000).optional(),
    input: z.enum(INPUTS).optional(),
    viewports: z
      .array(z.object({ width: z.number().int().min(200).max(4000), height: z.number().int().min(200).max(4000), type: size, name: z.string().optional() }))
      .max(10)
      .optional(),
  }),
  shareClaim: z.object({ scope: z.string().min(1).max(500), account: id, runId: id }),
  shareSave: z.object({
    scope: z.string().min(1).max(500),
    account: id,
    runId: id,
    state: z.object({ cookies: z.array(z.unknown()), origins: z.array(z.object({ origin: z.string(), localStorage: z.array(z.object({ name: z.string(), value: z.string() })) })) }),
    sessionStorage: z.object({ origin: z.string(), items: z.array(z.object({ name: z.string(), value: z.string() })) }),
    url: z.string().min(1),
    expiresAt: z.number().optional(),
  }),
  shareRefuse: z.object({ scope: z.string().min(1).max(500), account: id }),
  createCheckRun: z.object({ checkId: id.optional(), check: z.record(z.string(), z.unknown()).optional() }),
  archiveRoutine: z.object({ id }),
  archivePath: z.object({ path: z.string().min(1).max(500) }),
};
