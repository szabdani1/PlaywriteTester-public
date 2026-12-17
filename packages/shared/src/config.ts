// Workspace configuration schemas. Everything the user describes in YAML under
// `workspace/` is validated against these. Types are inferred from the schemas
// so core and UI always agree on the shape.
import { z } from 'zod';

/** Special branch value: use the repo folder as-is (uncommitted changes included). */
export const WORKING_COPY = '@working';

const id = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*$/, 'ids must be lowercase letters, digits, ".", "_" or "-"');

// ── Projects & services ────────────────────────────────────────────────────

export const HealthcheckSchema = z.object({
  /** HTTP URL that must answer with a non-5xx status. */
  url: z.string().optional(),
  /** Or: a TCP port on localhost that must accept connections. */
  port: z.number().int().positive().optional(),
  timeoutSec: z.number().positive().default(60),
});

export const InstallSchema = z.object({
  command: z.string(),
  /** Files whose content decides whether install must re-run (e.g. lockfiles). */
  inputs: z.array(z.string()).default([]),
});

const serviceBase = {
  id,
  name: z.string().optional(),
  /** Working directory, relative to the project checkout. */
  cwd: z.string().default('.'),
  /** Other services that must be healthy first: "serviceId" or "projectId/serviceId". */
  dependsOn: z.array(z.string()).default([]),
  healthcheck: HealthcheckSchema.optional(),
  /** URL the UI links to for this service. */
  url: z.string().optional(),
  env: z.record(z.string(), z.string()).default({}),
};

export const ProcessServiceSchema = z.object({
  ...serviceBase,
  runner: z.literal('process'),
  command: z.string(),
  install: InstallSchema.optional(),
});

export const ComposeServiceSchema = z.object({
  ...serviceBase,
  runner: z.literal('compose'),
  files: z.array(z.string()).default(['docker-compose.yml']),
  /** Subset of compose services to start. Empty = all. */
  services: z.array(z.string()).default([]),
  /** Pass --build to `docker compose up`. */
  build: z.boolean().default(false),
});

export const ServiceSchema = z.discriminatedUnion('runner', [
  ProcessServiceSchema,
  ComposeServiceSchema,
]);

export const ProjectSchema = z.object({
  id,
  name: z.string(),
  description: z.string().optional(),
  repo: z.object({
    /** Local path to the repository, relative to the workspace folder or absolute. */
    path: z.string(),
  }),
  services: z.array(ServiceSchema).min(1),
  /** Data lifecycle commands, run in the project checkout root. */
  hooks: z
    .object({
      seed: z.string().optional(),
      reset: z.string().optional(),
    })
    .default({}),
});

// ── Environments ───────────────────────────────────────────────────────────

const ProjectSelectionSchema = z
  .union([z.string(), z.object({ branch: z.string() })])
  .transform((v) => (typeof v === 'string' ? { branch: v } : v));

export const EnvironmentSchema = z.object({
  id,
  name: z.string(),
  description: z.string().optional(),
  /** projectId → branch (or "@working"). Empty for a deployed site: nothing runs locally. */
  projects: z.record(z.string(), ProjectSelectionSchema).default({}),
  /** Where the live browser starts. */
  entryUrl: z.string(),
});

// ── Devices ────────────────────────────────────────────────────────────────

/** An Android emulator (docs/plans/android-emulators.md): Chrome on Android, tapped and typed into like a person would, the real keyboard included. */
export const AndroidDeviceSchema = z.object({
  /** The hardware profile (pixel_8, small_phone, pixel_tablet…). */
  profile: z.string().default('pixel_8'),
  /** The Android version (default 15); it has to be installed (the Android tab). */
  version: z.number().int().min(9).max(40).optional(),
  /** Android's font size (1: default, 1.15, 1.3, 1.5): the display gets bigger with it. */
  fontScale: z.number().min(0.85).max(2).default(1),
  dark: z.boolean().default(false),
  landscape: z.boolean().default(false),
});

export const DeviceSchema = z
  .object({
    id,
    name: z.string(),
    /** A Playwright device descriptor name, e.g. "iPhone 15" or "Pixel 7". */
    preset: z.string().optional(),
    viewport: z.object({ width: z.number().int().positive(), height: z.number().int().positive() }).optional(),
    deviceScaleFactor: z.number().positive().optional(),
    isMobile: z.boolean().optional(),
    hasTouch: z.boolean().optional(),
    userAgent: z.string().optional(),
    category: z.enum(['desktop', 'tablet', 'phone']).optional(),
    /** An Android emulator instead of desktop Chrome pretending. */
    android: AndroidDeviceSchema.optional(),
  })
  .refine((d) => d.preset || d.viewport || d.android, { message: 'a device needs "preset", "viewport" or "android"' });

export const DevicesFileSchema = z.object({ devices: z.array(DeviceSchema) });

// ── Accounts ─────────────────────────────────────────────────────────────
//
// workspace/accounts.yaml: the accounts routines sign in as, by typing
// {<id>.username}, {<id>.password} and {<id>.code} (a fresh 2FA code). Their
// password and 2FA key are secrets (accountSecret), encrypted like every secret.

export const AccountSchema = z.object({
  id,
  name: z.string().min(1),
  username: z.string().min(1),
  /** A site's own values (its password and 2FA key are secrets "<name>@<site>"). */
  sites: z.record(z.string(), z.object({ username: z.string().min(1).optional() })).optional(),
});

/** workspace/apps/<id>/app.yaml: an app tested here (its sites, accounts, routines and test plans are in its folder). */
export const AppSchema = z.object({ name: z.string().min(1) });

export const AccountsFileSchema = z.object({ accounts: z.array(AccountSchema).default([]) });

/** The secret holding an account's password, or its 2FA setup key. */
export const accountSecret = (accountId: string, kind: 'password' | 'totp') => `account.${accountId}.${kind}`;

/** How a tester's run works the page: click (taps on touch screens), the keyboard only, or both, one after the other. */
export const RUN_INPUTS = ['click', 'keyboard', 'both'] as const;
export type RunInput = (typeof RUN_INPUTS)[number];

// ── Network: a variant's answers ─────────────────────────────────────────
//
// A variant answers some of a routine's requests otherwise: with what you wrote
// (status, headers, body) or not at all; runs and the live browser get it as
// compiled rules (CompiledOverrides).

/** "GET /api/orders/:id"; other origins keep their host: "GET api.example.com/v1/items". */
export const EndpointKeySchema = z.string().regex(/^[A-Z]+ \S+$/, 'an endpoint: "<METHOD> <path>", e.g. "GET /api/cart/:id"');

/** An answer: status, body, headers, delay. */
export const InlineResponseSchema = z.object({
  status: z.number().int().min(100).max(599).default(200),
  /** Strings are sent as they are; anything else as JSON. */
  body: z.unknown().optional(),
  contentType: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  /** Answer this much later (ms). */
  delayMs: z.number().int().min(0).max(300_000).optional(),
});

/**
 * A request answered not at all: unreachable (the connection is refused), cut
 * (it drops mid-request), timeout (it hangs, then fails), lost (the server gets
 * it and does its work, the page never hears back); or slow: the real answer, late.
 */
export const NO_ANSWERS = ['unreachable', 'cut', 'timeout', 'lost', 'slow'] as const;
export const NoAnswerSchema = z.enum(NO_ANSWERS);
export type NoAnswer = z.infer<typeof NoAnswerSchema>;

// What enforcers apply (built by variantOverrides). Runs get it as JSON; live
// browsers from the daemon.

export const ABORT_ERRORS = [
  'failed',
  'aborted',
  'timedout',
  'accessdenied',
  'connectionclosed',
  'connectionreset',
  'connectionrefused',
  'connectionaborted',
  'addressunreachable',
  'internetdisconnected',
  'namenotresolved',
  'blockedbyclient',
] as const;

export type OverrideAction =
  | { type: 'abort'; error: (typeof ABORT_ERRORS)[number] }
  | { type: 'fulfill'; status: number; body?: unknown; contentType?: string; headers?: Record<string, string>; delayMs?: number }
  | { type: 'delay'; ms: number }
  /** No answer: the request fails as timed out after `ms`. */
  | { type: 'timeout'; ms: number }
  /** 200 with a body that isn't valid JSON. */
  | { type: 'malformed' }
  /** 200 with an empty body. */
  | { type: 'empty' }
  /** The request reaches the server (which does its work); `ms` later the connection drops: the answer never arrives. */
  | { type: 'lost'; ms: number };

export interface RuleMatch {
  /** Glob against the full URL. */
  url: string;
  /** An endpoint's path, `:name` for any one segment; the query doesn't matter. */
  path?: string;
  methods?: string[];
  resourceTypes?: string[];
  /** GraphQL operationName. */
  operation?: string;
  step?: string;
}

export interface CompiledRule {
  /** How the UI and the run's findings name it, e.g. "GET /api/cart → empty". */
  label: string;
  match: RuleMatch;
  action: OverrideAction;
  calls?: { from: number; to?: number };
}

export interface CompiledOverrides {
  id: string;
  name: string;
  rules: CompiledRule[];
}

// ── Recorded flows ─────────────────────────────────────────────────────────
//
// A flow is a routine recorded in the app (or written by hand): a list of steps.
// Targets are Playwright locator code as codegen writes it, e.g.
//   getByRole('button', { name: 'Add to cart' })
//   getByRole('listitem').filter({ hasText: 'Camp Mug' }).getByRole('button')
// Locators describe *what* an element is, not where it is, so the same flow
// works on every screen size.

const target = z.string().min(1);
/** Name of a value kept in workspace/secrets.local.yaml (or PWT_SECRET_<NAME>), never in the flow. */
export const SecretNameSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]*$/, 'secret names: lowercase letters, digits, ".", "_", "-"');
/** A stored secret: a name, or "name@environment" for a value only that environment uses. */
export const StoredSecretNameSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]*(@[a-z0-9][a-z0-9_-]*)?$/, 'secret names: lowercase letters, digits, ".", "_", "-", optionally @environment');
const stepBase = {
  /** Skip this step (instead of failing) when its element doesn't show up, e.g. cookie banners. */
  optional: z.boolean().optional(),
  note: z.string().optional(),
  /** The requests this step makes ("POST /api/login"), as recorded: a variant changing one of them applies from here. */
  calls: z.array(EndpointKeySchema).optional(),
};


export const FlowStepSchema = z.discriminatedUnion('action', [
  z.object({ ...stepBase, action: z.literal('checkpoint'), name: z.string().min(1) }),
  z.object({ ...stepBase, action: z.literal('goto'), url: z.string().min(1) }),
  z.object({
    ...stepBase,
    action: z.literal('click'),
    target,
    /** Right or middle click (left when omitted). */
    button: z.enum(['right', 'middle']).optional(),
    double: z.boolean().optional(),
  }),
  /** Pointer over an element, e.g. to open a hover-only menu. */
  z.object({ ...stepBase, action: z.literal('hover'), target }),
  /** Drag `target` and drop it on `to`. */
  z.object({ ...stepBase, action: z.literal('drag'), target, to: target }),
  /** Files for a file input; paths are relative to workspace/flows (recorded ones live in flows/files/). */
  z.object({ ...stepBase, action: z.literal('upload'), target, files: z.array(z.string()) }),
  // A value (its placeholders filled in when it's typed: {anna.password}, {anna.code}…), a secret (passwords, card numbers), or one of the routine's values.
  z.object({
    ...stepBase,
    action: z.literal('fill'),
    target,
    value: z.string().optional(),
    secret: SecretNameSchema.optional(),
    /** One of the routine's values (`inputs`), by name. */
    input: z.string().min(1).optional(),
  }),
  z.object({ ...stepBase, action: z.literal('press'), target: target.optional(), key: z.string().min(1) }),
  z.object({ ...stepBase, action: z.literal('select'), target, value: z.string() }),
  z.object({ ...stepBase, action: z.literal('check'), target, checked: z.boolean() }),
  z.object({
    ...stepBase,
    action: z.literal('expect'),
    assert: z.enum(['visible', 'hidden', 'text', 'value', 'url', 'count']),
    target: target.optional(),
    value: z.union([z.string(), z.number()]).optional(),
    /** Instead of `value`: one of the routine's values, by name (has text {Subject}). */
    input: z.string().min(1).optional(),
  }),
  z.object({ ...stepBase, action: z.literal('goBack') }),
  z.object({ ...stepBase, action: z.literal('reload') }),
  /** A swipe (a finger moving that way: "up" scrolls the content down), on an element or the screen. */
  z.object({ ...stepBase, action: z.literal('swipe'), direction: z.enum(['up', 'down', 'left', 'right']), target: target.optional() }),
]);

/**
 * A value a routine types or checks, by name. In the value (and in any text a
 * step types): {run} is a code unique to the run (of the routine or the test plan:
 * shared by its routines), {date} and {time} the moment it started, and an
 * account's {<id>.username}, {<id>.password} (a secret) and {<id>.code} (a
 * fresh 2FA code, made when it's typed).
 */
export const RoutineInputSchema = z.object({ name: z.string().min(1).max(80), value: z.string() });

/** One request of a routine answered otherwise: with what you wrote, or not at all. */
export const VariantChangeSchema = z.object({
  request: EndpointKeySchema,
  respond: z.union([NoAnswerSchema, InlineResponseSchema]),
  /** slow: late by; timeout: fails after; lost: dropped after (ms). */
  ms: z.number().int().positive().max(300_000).optional(),
});

/**
 * The routine with some of its requests answered otherwise ("Server
 * unreachable" on the sign-in), and what the screen must show then. It runs the
 * steps up to the first that makes one of its requests, that step, then its own
 * checks instead of the rest.
 */
export const VariantSchema = z.object({
  id,
  name: z.string().min(1),
  changes: z.array(VariantChangeSchema).min(1),
  expect: z.array(FlowStepSchema).default([]),
});

export const FlowSchema = z.object({
  id,
  name: z.string().min(1),
  description: z.string().optional(),
  /** The sizes (device ids) it runs on, and its input, when run on its own (a test plan picks its own). */
  sizes: z.array(z.string()).optional(),
  input: z.enum(RUN_INPUTS).optional(),
  /** The values it types and checks, by name. */
  inputs: z.array(RoutineInputSchema).optional(),
  /** The routine with some requests answered otherwise, each with its own checks; the routine is done when all have run. */
  variants: z.array(VariantSchema).optional(),
  steps: z.array(FlowStepSchema),
});

// ── Checks ────────────────────────────────────────────────────────────────
//
// workspace/plans/*.yaml: one test plan per file, its routines run in order.

export const InvariantLevelSchema = z.enum(['fail', 'warn', 'off']);

export const InvariantsSchema = z.object({
  /** Uncaught errors in the page. */
  pageErrors: InvariantLevelSchema.default('fail'),
  /** console.error from the page. */
  consoleErrors: InvariantLevelSchema.default('fail'),
  /** 5xx responses and requests that failed (connection refused, timeouts, …). */
  failedRequests: InvariantLevelSchema.default('fail'),
  /** 4xx responses. */
  clientErrors: InvariantLevelSchema.default('warn'),
  /** Touch runs: what touch users can't do (a step that needs hover). */
  touch: InvariantLevelSchema.default('warn'),
  /** Console messages (regexes) and request URLs (globs) that are never findings. */
  ignoreConsole: z.array(z.string()).default([]),
  ignoreRequests: z.array(z.string()).default([]),
});

/** Resetting the environment's data: never, once before the first routine, or before every routine. */
export const DataResetSchema = z.enum(['none', 'once', 'before-each']);

/** One entry of a test plan's routines: a routine id, or one routine with its own reset. */
export const CheckRoutineSchema = z.union([
  z.string().min(1),
  z.object({
    /** Routine id as listed on the Routines page, e.g. "shop/checkout" or "flow/menu-sign-in". */
    routine: z.string().min(1),
    /** Reset the data right before it (true) or never (false), whatever the check's reset says. */
    reset: z.boolean().optional(),
  }),
]);

/**
 * How a run works the page: the mouse (as recorded), the keyboard only (Tab to
 * each element, Enter or Space), or touch (taps; no hover).
 */
export const INPUTS = ['mouse', 'keyboard', 'touch'] as const;
export type InputMode = (typeof INPUTS)[number];

export const CheckSchema = z.object({
  id,
  name: z.string().min(1),
  description: z.string().optional(),
  /** In order; a routine picked twice runs once (where it's first picked). */
  routines: z.array(CheckRoutineSchema).min(1),
  /** The sizes (device ids) every routine runs on. */
  devices: z.array(z.string()).min(1),
  /** Pause (ms) around each mouse and keyboard event, to follow the run live. */
  slowMo: z.number().int().min(0).max(2000).optional(),
  reset: DataResetSchema.default('none'),
  /** Skip the remaining routines after the first failure. */
  stopOnFailure: z.boolean().default(false),
  /** Other levels for what the page does unasked (default: notes, see TESTER_INVARIANTS). */
  invariants: InvariantsSchema.partial().optional(),
  /** Values its routines share, by name (instead of each routine's own value); {run} is the same for all of them. */
  inputs: z.array(RoutineInputSchema).optional(),
  /** Each routine also runs its variants (on by default: a routine is done when all its variants have run). */
  variants: z.boolean().default(true),
  /** How it works the page: click (taps on touch screens), keyboard only, or both. */
  by: z.enum(RUN_INPUTS).default('click'),
  /**
   * What its runs keep. compact: the page snapshots (every step opens in the
   * path, drawn exactly) without the screen recording, and a 1× final picture;
   * full: the screen recording too, and the final picture at the device's
   * sharpness (what a routine run on its own keeps).
   */
  detail: z.enum(['compact', 'full']).default('compact'),
  /** Check every screen of its recorded routines for accessibility (notes on the Accessibility tab, never failures). */
  accessibility: z.boolean().default(true),
});

/** What the page does unasked, in test runs: notes, not failures. */
export const TESTER_INVARIANTS: InvariantsConfig = {
  pageErrors: 'warn',
  consoleErrors: 'warn',
  failedRequests: 'warn',
  clientErrors: 'off',
  touch: 'warn',
  ignoreConsole: [],
  ignoreRequests: [],
};

// ── Inferred types ─────────────────────────────────────────────────────────

export type ProjectConfig = z.output<typeof ProjectSchema>;
export type ServiceConfig = z.output<typeof ServiceSchema>;
export type ProcessServiceConfig = z.output<typeof ProcessServiceSchema>;
export type ComposeServiceConfig = z.output<typeof ComposeServiceSchema>;
export type EnvironmentConfig = z.output<typeof EnvironmentSchema>;
export type DeviceConfig = z.output<typeof DeviceSchema>;
export type AndroidDeviceConfig = z.output<typeof AndroidDeviceSchema>;
export type AccountConfig = z.output<typeof AccountSchema>;
export type InlineResponse = z.output<typeof InlineResponseSchema>;
export type FlowStep = z.output<typeof FlowStepSchema>;
export type FlowConfig = z.output<typeof FlowSchema>;
export type RoutineInput = z.output<typeof RoutineInputSchema>;
export type Variant = z.output<typeof VariantSchema>;
export type VariantChange = z.output<typeof VariantChangeSchema>;
export type DataReset = z.output<typeof DataResetSchema>;
export type InvariantsConfig = z.output<typeof InvariantsSchema>;
export type CheckConfig = z.output<typeof CheckSchema>;
export type CheckInput = z.input<typeof CheckSchema>;
