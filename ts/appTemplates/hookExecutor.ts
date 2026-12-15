/**
 * Runs a catalogue connector's hook (HOOK-PROTOCOL.md v1): the `initiate` HTTP
 * step, then the `open` URL to embed or redirect to, or the best-effort
 * `disconnect` step. Shared by the HDS webapp and the account app's `/connect`.
 *
 * Pure-function discipline: no DOM, no UI, no side effects beyond the configured
 * HTTP steps. The caller decides how to act on the returned mode.
 */

import * as logger from '../logger.ts';

export type HookHttpStep = {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  url: string;
  auth?: string;
  body?: Record<string, unknown>;
  openUrlField?: string;
};

export type HookOpenStep = {
  url: string;
  embed?: boolean;
  params?: Record<string, string>;
};

export type HookResyncStep = HookOpenStep & {
  initiate?: HookHttpStep;
};

export type HookDescriptor = {
  initiate?: HookHttpStep;
  open: HookOpenStep;
  resync?: HookResyncStep;
  disconnect?: HookHttpStep;
};

export interface HookContext {
  apiEndpoint: string;
  returnUrl: string;
  mode: 'connect' | 'resync';
  embeddable: boolean;
  /** Also open an `http:` URL (a local bridge in a development build). Default: `https:` only. */
  allowHttp?: boolean;
  /**
   * `executeDisconnect` only: how long to wait for the partner, request and answer body, in ms. A finite number > 0,
   * rounded and capped at 2 minutes; anything else means `DISCONNECT_TIMEOUT_MS`.
   */
  timeoutMs?: number;
}

export interface HookResult {
  mode: 'iframe' | 'redirect';
  finalUrl: string;
  allowedOrigin: string;
}

export class UnresolvedVariableError extends Error {
  readonly variable: string;
  constructor (variable: string) {
    super(`unresolved variable: \${${variable}}`);
    this.name = 'UnresolvedVariableError';
    this.variable = variable;
  }
}

/**
 * The hook capabilities this hds-lib supports, for catalogue entries that carry
 * `requiresCapability`: an app merges them into the capabilities it checks, so an
 * entry needing a newer hook feature stays hidden from builds whose hds-lib lacks it.
 * - `hookUserApiUrl`: the `${userApiUrl}` template variable.
 */
export const HOOK_CAPABILITIES = Object.freeze({
  hookUserApiUrl: true
} as const);

/** How long `executeDisconnect` waits for the partner (request and answer body) by default, in ms. */
export const DISCONNECT_TIMEOUT_MS = 30_000;

/** A server-given error id is kept only in this shape; the server's message never is. */
const ERROR_CODE_PATTERN = /^[a-z0-9-]{1,64}$/;

/** `code` of a fetch that rejected (no answer readable: offline, DNS, or a core's own 421/5xx without CORS). */
export const HOOK_NETWORK_ERROR_CODE = 'network';

export class HookInitiateError extends Error {
  readonly reason: string;
  /**
   * The error id the server answered (`errorObject.id` from a bridge, `error.id` from
   * the core such as `wrong-core` or `api-unavailable`, or a top-level `code`), only
   * when it matches `^[a-z0-9-]{1,64}$`; `network` when the request got no answer.
   */
  readonly code?: string;
  /** HTTP status of a non-OK answer. */
  readonly status?: number;
  constructor (reason: string, options?: ErrorOptions & { code?: string; status?: number }) {
    super(`hook initiate failed: ${reason}`, options);
    this.name = 'HookInitiateError';
    this.reason = reason;
    if (options?.code != null) this.code = options.code;
    if (options?.status != null) this.status = options.status;
  }
}

/**
 * What `executeDisconnect` observed. It never throws.
 * - `ok`: the disconnect step answered 2xx (also `true` when the hook has no disconnect step).
 * - `revoked`: the boolean `revoked` of the answer's body, when it has one.
 * - `code`: the answer's error id (same rules as `HookInitiateError.code`); `network` when
 *   the request got no answer or its body could not be read (cut, or the timeout:
 *   `HookContext.timeoutMs`, default 30 s, at most 2 minutes), then `ok` is false even after
 *   a 2xx status; `unresolved-variable` when the step could not be built. An empty or
 *   non-JSON body that was read is no body: `ok` follows the status.
 * - `status`: the HTTP status, when there was an answer.
 * - `unrevoked`: the answer's `unrevoked`, when it is a whole number > 0 (else absent): how
 *   many of her connections the partner forgot without her portal confirming the
 *   revocation (EHR bridge, past its 7-day cap). HDS no longer has access, but her portal
 *   may still list it: tell her she can remove it there. It can come with `revoked: false`
 *   (other connections still held).
 *
 * `revoked: false` with `code` `ehr-revocation-pending` (or `ehr-disconnect-pending`) means
 * the partner has not confirmed the revocation yet: show the connection as "disconnecting",
 * not as disconnected.
 */
export interface DisconnectResult {
  ok: boolean;
  revoked?: boolean;
  code?: string;
  status?: number;
  unrevoked?: number;
}

/**
 * The account's API base URL without its token, for `${userApiUrl}`: the apiEndpoint
 * parsed by `new URL`, user name and password cleared, query and hash dropped, the path
 * kept with a trailing slash (`https://<user>.<domain>/`, or `https://<host>/<user>/`
 * on a dnsLess platform). The path is the parser's (`..` segments resolved, default port
 * dropped, an IDN host in punycode). Throws a `TypeError` with a fixed message (never the
 * apiEndpoint, nor a part of it) when it is not an http(s) URL, or when an `@` sits
 * outside its user info: in the path (`https://tok@evil.test/x@alice.core.test/`, or a
 * `\@` read as `/@`), or anywhere when it has no user info (a URL another parser would
 * read with a different host).
 */
export function userApiUrlOf (apiEndpoint: string): string {
  let url: URL;
  try {
    url = new URL(apiEndpoint);
  } catch {
    // the parser's error carries the input, which holds the token
    throw new TypeError('userApiUrlOf: not a URL');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    // not the scheme in the message: a scheme-less `token:pw@host/` parses with the token as its scheme
    throw new TypeError('userApiUrlOf: not an http(s) URL');
  }
  if (apiEndpoint.includes('@') && url.username === '' && url.password === '') {
    throw new TypeError('userApiUrlOf: ambiguous apiEndpoint');
  }
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  if (url.pathname.includes('@')) {
    throw new TypeError('userApiUrlOf: ambiguous apiEndpoint');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.toString();
}

/** The URL to open is not `https:` (nor `http:` when allowed): never `javascript:`, `data:` or another scheme. */
export class HookOpenUrlError extends Error {
  readonly protocol: string;
  constructor (protocol: string) {
    // the URL itself is not in the message: its params may carry the apiEndpoint
    super(`hook open URL refused: scheme "${protocol}"`);
    this.name = 'HookOpenUrlError';
    this.protocol = protocol;
  }
}

const VARIABLE_PATTERN = /\$\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;

export function expand (template: string, vars: Record<string, string>): string {
  return template.replace(VARIABLE_PATTERN, (_match, name: string) => {
    // own keys only: `${constructor}` must not expand to Object's prototype member
    if (!Object.hasOwn(vars, name)) throw new UnresolvedVariableError(name);
    const val = vars[name];
    if (typeof val !== 'string') throw new UnresolvedVariableError(name);
    return val;
  });
}

/**
 * The variables of a hook template, as `executeHook` / `executeDisconnect` build them, for
 * an app that expands a hook template with its own code (`expand(template, hookVars(…))`):
 * `extra` (e.g. `returnUrl`), then `apiEndpoint` and `userApiUrl`, which `extra` cannot
 * override. `userApiUrl` is absent (unresolved when used) if the apiEndpoint gives none.
 */
export function hookVars (apiEndpoint: string, extra?: Record<string, string>): Record<string, string> {
  const vars: Record<string, string> = { ...extra, apiEndpoint };
  delete vars.userApiUrl;
  try {
    vars.userApiUrl = userApiUrlOf(apiEndpoint);
  } catch {
    // left unset: a template using it throws UnresolvedVariableError('userApiUrl')
  }
  return vars;
}

function ctxVars (ctx: HookContext): Record<string, string> {
  return hookVars(ctx.apiEndpoint, { returnUrl: ctx.returnUrl });
}

export async function executeHook (hook: HookDescriptor, ctx: HookContext): Promise<HookResult> {
  const vars = ctxVars(ctx);

  const useResync = ctx.mode === 'resync' && hook.resync != null;
  const initiateStep: HookHttpStep | undefined = useResync ? hook.resync?.initiate : hook.initiate;
  const openStep: HookOpenStep = useResync ? (hook.resync as HookOpenStep) : hook.open;

  if (initiateStep != null) {
    await runInitiate(initiateStep, vars);
  }

  const expandedUrl = expand(openStep.url, vars);
  const finalUrl = appendParams(expandedUrl, openStep.params, vars);
  let parsed: URL;
  try {
    parsed = new URL(finalUrl);
  } catch {
    // not an absolute URL; the TypeError would carry the URL itself
    throw new HookOpenUrlError('none');
  }
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ctx.allowHttp === true)) {
    throw new HookOpenUrlError(parsed.protocol);
  }
  const allowedOrigin = parsed.origin;
  const isEmbedded = openStep.embed === true && ctx.embeddable;
  return {
    mode: isEmbedded ? 'iframe' : 'redirect',
    finalUrl,
    allowedOrigin
  };
}

/**
 * Best-effort: disconnect must always succeed locally, so it never throws; errors are
 * logged. The result says what the partner answered (see `DisconnectResult`); a caller
 * that ignores it behaves as before.
 */
export async function executeDisconnect (hook: HookDescriptor, ctx: HookContext): Promise<DisconnectResult> {
  const step = hook.disconnect;
  if (step == null) return { ok: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const vars = ctxVars(ctx);
    // bounds the request and the answer's body: a stalled partner never delays the local disconnect.
    // AbortController + setTimeout, not AbortSignal.timeout (missing in older WebViews); no bound where neither exists.
    let signal: AbortSignal | undefined;
    if (typeof AbortController === 'function' && typeof setTimeout === 'function') {
      const controller = new AbortController();
      signal = controller.signal;
      timer = setTimeout(() => controller.abort(), disconnectTimeoutMs(ctx.timeoutMs));
    }
    let res: Response;
    try {
      res = await runHttpStep(step, vars, signal);
    } catch (err) {
      logger.warn('hookExecutor: disconnect error (swallowed):', err);
      return { ok: false, code: err instanceof UnresolvedVariableError ? 'unresolved-variable' : HOOK_NETWORK_ERROR_CODE };
    }
    if (!res.ok) logger.warn(`hookExecutor: disconnect HTTP ${res.status} (swallowed)`);
    // an answer whose body could not be read (cut, or the timeout) is no answer
    let text: string;
    try {
      text = await res.text();
    } catch (err) {
      logger.warn('hookExecutor: disconnect body unreadable (swallowed):', err);
      return { ok: false, status: res.status, code: HOOK_NETWORK_ERROR_CODE };
    }
    if (signal?.aborted === true) return { ok: false, status: res.status, code: HOOK_NETWORK_ERROR_CODE };
    // an empty or non-JSON body is no body (a bridge answering 200 without one)
    const body = parseJsonObject(text);
    const result: DisconnectResult = { ok: res.ok, status: res.status };
    if (typeof body?.revoked === 'boolean') result.revoked = body.revoked;
    const unrevoked = body?.unrevoked;
    if (typeof unrevoked === 'number' && Number.isSafeInteger(unrevoked) && unrevoked > 0) result.unrevoked = unrevoked;
    // the bridge's /revoke answers `{ revoked: false, error: '<id>' }` on a 200; on an error answer `error` is a message
    const code = errorCodeOf(body, res.ok);
    if (code != null) result.code = code;
    return result;
  } catch (err) {
    logger.warn('hookExecutor: disconnect error (swallowed):', err);
    return { ok: false, code: HOOK_NETWORK_ERROR_CODE };
  } finally {
    if (timer != null) clearTimeout(timer);
  }
}

/** Longest wait `executeDisconnect` accepts from `HookContext.timeoutMs`, in ms. */
const MAX_DISCONNECT_TIMEOUT_MS = 120_000;

/** `timeoutMs` when it is a finite number > 0 (rounded, at least 1, at most 2 minutes), else the default. */
function disconnectTimeoutMs (value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return DISCONNECT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(value), 1), MAX_DISCONNECT_TIMEOUT_MS);
}

function parseJsonObject (text: string): Record<string, unknown> | null {
  try {
    const json: unknown = JSON.parse(text);
    return json != null && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** The body of an answer as an object, or null (not JSON, not an object, unreadable). */
async function readJsonBody (res: Response): Promise<Record<string, unknown> | null> {
  try {
    const json: unknown = await res.json();
    return json != null && typeof json === 'object' && !Array.isArray(json) ? json as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function asCode (value: unknown): string | undefined {
  return typeof value === 'string' && ERROR_CODE_PATTERN.test(value) ? value : undefined;
}

/**
 * The error id of an answer's body: a bridge's `errorObject.id`, the core's `error.id`,
 * a top-level `code`, and (`errorString`, a 2xx disconnect answer) `error` itself when it
 * is an id. Only ids in `ERROR_CODE_PATTERN`; never a message.
 */
function errorCodeOf (body: Record<string, unknown> | null, errorString: boolean): string | undefined {
  if (body == null) return undefined;
  const errorObject = body.errorObject as Record<string, unknown> | null | undefined;
  const error = body.error as Record<string, unknown> | string | null | undefined;
  return asCode(typeof errorObject === 'object' ? errorObject?.id : undefined) ??
    asCode(typeof error === 'object' ? error?.id : undefined) ??
    asCode(body.code) ??
    (errorString ? asCode(error) : undefined);
}

async function runInitiate (step: HookHttpStep, vars: Record<string, string>): Promise<void> {
  let res: Response;
  try {
    res = await runHttpStep(step, vars);
  } catch (err) {
    if (err instanceof UnresolvedVariableError) throw err;
    throw new HookInitiateError(`network: ${err instanceof Error ? err.message : String(err)}`, { cause: err as Error, code: HOOK_NETWORK_ERROR_CODE });
  }
  if (!res.ok) {
    const code = errorCodeOf(await readJsonBody(res), false);
    throw new HookInitiateError(`HTTP ${res.status}`, { status: res.status, ...(code != null ? { code } : {}) });
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch (err) {
    throw new HookInitiateError(`invalid JSON: ${err instanceof Error ? err.message : String(err)}`, { cause: err as Error });
  }
  if (json == null || typeof json !== 'object') {
    throw new HookInitiateError('response is not an object');
  }
  const field = step.openUrlField ?? 'openUrl';
  const value = (json as Record<string, unknown>)[field];
  if (typeof value !== 'string' || value.length === 0) {
    throw new HookInitiateError(`response.${field} missing or not a string`);
  }
  vars.openUrl = value;
}

async function runHttpStep (step: HookHttpStep, vars: Record<string, string>, signal?: AbortSignal): Promise<Response> {
  const method = step.method ?? 'POST';
  const url = expand(step.url, vars);
  const headers: Record<string, string> = {};
  if (step.body != null) headers['content-type'] = 'application/json';
  if (step.auth != null) headers['Authorization'] = expand(step.auth, vars);
  const body = step.body != null ? JSON.stringify(expandBody(step.body, vars)) : undefined;
  return await fetch(url, signal != null ? { method, headers, body, signal } : { method, headers, body });
}

/** A copy of the body with every string expanded, at any depth (arrays included); other leaves unchanged. */
function expandBody (body: Record<string, unknown>, vars: Record<string, string>): Record<string, unknown> {
  return expandValue(body, vars) as Record<string, unknown>;
}

function expandValue (value: unknown, vars: Record<string, string>): unknown {
  if (typeof value === 'string') return expand(value, vars);
  if (Array.isArray(value)) return value.map((v) => expandValue(v, vars));
  if (value != null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    // fromEntries defines own keys: a `__proto__` key stays data, never the copy's prototype
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandValue(v, vars)]));
  }
  return value;
}

function appendParams (url: string, params: Record<string, string> | undefined, vars: Record<string, string>): string {
  if (params == null || Object.keys(params).length === 0) return url;
  const parsed = new URL(url);
  for (const [k, v] of Object.entries(params)) {
    parsed.searchParams.set(k, expand(v, vars));
  }
  return parsed.toString();
}
