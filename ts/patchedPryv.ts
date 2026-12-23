/**
 * CJS→ESM interop for the pryv package with plugin patching.
 *
 * Default import gives the module.exports object directly (Connection, Auth, etc.).
 * We re-export both the runtime value AND a merged type namespace so that consumers
 * can use `pryv.Connection` as both a constructor and a type annotation.
 */
import _pryv from 'pryv';
import type * as _PryvTypes from 'pryv';
import monitor from '@pryv/monitor';
import socketIo from '@pryv/socket.io';
import * as _cmc from '@pryv/cmc';
import * as _encryption from '@pryv/encryption';
import * as _delegation from '@pryv/delegation';
// @ts-expect-error CJS plugin pattern: module.exports = function(pryv) { ... }
monitor(_pryv);
// @ts-expect-error CJS plugin pattern: module.exports = function(pryv) { ... }
socketIo(_pryv);

// Declaration merging: the exported `pryv` const provides the runtime value,
// and the namespace augments it with all the types from pryv's .d.ts.
// This lets consumers write both `new pryv.Connection(...)` and `x: pryv.Connection`.

// pryv@3.5.0 ships `connectFromKey` at runtime (src/index.js + Service.js) but
// its src/index.d.ts is missing both declarations. Local augmentation until
// upstream fixes the types — track at https://github.com/pryv/lib-js issues.
type PryvAugmented = typeof _PryvTypes & {
  connectFromKey: (
    key: string,
    serviceInfoUrl?: string,
    serviceCustomizations?: unknown
  ) => Promise<_PryvTypes.Connection>;
};

export const pryv = _pryv as unknown as PryvAugmented;

/**
 * Default request timeouts, in milliseconds, for every pryv `Connection` (B-2026-12-04-4). pryv has them since 3.24.0
 * but leaves them off (0), so a core that never answers held a call for the runtime's own limit (300 s on Node, the
 * browser's in apps). Body-heavy calls get longer defaults because pryv's timeout counts the whole transfer, not idle
 * time: `upload` for the `createEventWith*` calls (a photo or PDF sent over mobile data), `stream` for
 * `getEventsStreamed`. A call's own `timeoutMs` always wins (0 turns it off for that call); a connection's own
 * `options.timeoutMs` wins for API calls. 0 here turns a default off.
 */
export const PRYV_DEFAULT_TIMEOUTS = Object.freeze({ api: 60_000, upload: 600_000, stream: 300_000 });
export type PryvTimeouts = { api: number; upload: number; stream: number };
const timeouts: PryvTimeouts = { ...PRYV_DEFAULT_TIMEOUTS };

/** Change the default timeouts (ms, 0 = none) for every connection, already created or not. */
export function setPryvDefaultTimeouts (t: Partial<PryvTimeouts>): void {
  for (const k of ['api', 'upload', 'stream'] as const) {
    const v = t[k];
    if (v == null) continue;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`setPryvDefaultTimeouts: ${k} must be a number of ms >= 0`);
    timeouts[k] = v;
  }
}

/** The default timeouts in force. */
export function getPryvDefaultTimeouts (): PryvTimeouts {
  return { ...timeouts };
}

type RequestOptions = { timeoutMs?: number | null; signal?: unknown } | undefined;
// Patched on the prototype, so connections built inside pryv (Service.login, connectFromKey) are covered too.
// `_requestOptions` and `_postEventFormData` are private in pryv: tests/pryvTimeouts.test.js fails if a pryv bump
// renames them.
const proto = (_pryv as any).Connection.prototype;
const requestOptions0 = proto._requestOptions;
proto._requestOptions = function (call: RequestOptions) {
  const merged = requestOptions0.call(this, call);
  if (call?.timeoutMs == null && !merged.timeoutMs && timeouts.api > 0) merged.timeoutMs = timeouts.api;
  return merged;
};
const postEventFormData0 = proto._postEventFormData;
proto._postEventFormData = function (formData: unknown, call: RequestOptions) {
  return postEventFormData0.call(this, formData, { ...call, timeoutMs: call?.timeoutMs ?? timeouts.upload });
};
const getEventsStreamed0 = proto.getEventsStreamed;
proto.getEventsStreamed = function (queryParams: unknown, forEachEvent: unknown, call: RequestOptions) {
  return getEventsStreamed0.call(this, queryParams, forEachEvent, { ...call, timeoutMs: call?.timeoutMs ?? timeouts.stream });
};

// eslint-disable-next-line @typescript-eslint/no-namespace -- declaration merging: value + type namespace
export namespace pryv {
  export type Connection = _PryvTypes.Connection;
  export type Service = _PryvTypes.Service;
  export type Stream = _PryvTypes.Stream;
  export type Event = _PryvTypes.Event;
  export type APICall = _PryvTypes.APICall;
  export type AccessInfo = _PryvTypes.AccessInfo;
  export type Access = _PryvTypes.Access;
  export type Permission = _PryvTypes.Permission;
  export type ServiceInfo = _PryvTypes.ServiceInfo;
  export type ServiceAssets = _PryvTypes.ServiceAssets;
  export type AuthController = _PryvTypes.AuthController;
  export type AuthSettings = _PryvTypes.AuthSettings;
  export type ItemDeletion = _PryvTypes.ItemDeletion;
  export type PryvError = _PryvTypes.PryvError;
  export type KeyValue = _PryvTypes.KeyValue;
  // pryv 3.15.0: consent invites answered inside the authorisation request (`authRequest.cmcInvites`).
  export type AuthRequestCmcInvite = _PryvTypes.AuthRequestCmcInvite;
  export type AuthCmcInvite = _PryvTypes.AuthCmcInvite;
  export type AuthCmcInviteOutcome = _PryvTypes.AuthCmcInviteOutcome;
}

export const cmc = _cmc;

// Official client-side encryption add-on (EventsCipher + Keyring, WebCrypto, zero runtime deps).
// Re-exported so consumers reach it through hds-lib and version-alignment with the embedded
// pryv ecosystem stays hds-lib's responsibility (see healthdatasafe/hds-lib-js#12).
export const encryption = _encryption;

// Account-delegation client (`delegations.*` API family), for guardian- and
// caregiver-controlled accounts. Re-exported here for the same reason as cmc
// and encryption: consumers must reach the pryv ecosystem through hds-lib, so
// that `pryv` stays a single PATCHED module instance. `Delegation.openControlled`
// builds a `Connection` and therefore needs an explicit `pryv`; callers must pass
// the one exported here (`Delegation.fromConnection(conn, { pryv })`), never a
// direct `import 'pryv'`, which would be a second unpatched instance with
// neither the monitor nor the socket.io plugin applied.
export const delegation = _delegation;
