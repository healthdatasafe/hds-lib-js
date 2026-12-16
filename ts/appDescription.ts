/**
 * App description (data-model APP-DESCRIPTION.md): how an HDS app names the app holding an access.
 *
 * Three sources, one rule: the operator's catalogue (`vouched`), an OAuth client's registration (`registered`), the
 * app's own manifest (`unvouched`), pointed to by `hdsApp.manifest` (`clientData.hdsApp` on a plain access; for a
 * CMC relationship, the invite's `requesterMeta.hdsApp`, which the person's app mirrors as `content.hdsApp` on her
 * accept event, read through `clientData.cmc.acceptEventId`). Pure but for `loadAppManifest` (one fetch per URL per
 * session, never throws), `manifestPointerOfAccess` (reads the accept event) and `mirrorAppPointerOnAcceptEvent`.
 * The words shown around a description ("not listed by Health Data Safe") are the apps'.
 *
 * Also the CMC requester's profile (plan 147): `profileEndpointOf`, `readRequesterProfile` (person-side, binding-
 * checked) and `ensureProfileShare` (requester-side).
 */

import { getAttachmentUrl } from './toolkit/getAttachmentUrl.ts';

export type LocalizedMap = Record<string, string> & { en: string };

export interface AppManifest {
  appCode: string;
  name: LocalizedMap;
  description?: LocalizedMap;
  icon?: string;
  provider?: { name: LocalizedMap; url?: string };
  open: AppOpenLinks;
  privacy?: LocalizedMap;
  support?: string;
}

export interface AppOpenLinks { web?: string; ios?: string; android?: string }

/** A catalogue entry, as `apps/list.json` `partnerApps[]` (and `apps[]` by `id`) */
export interface CatalogueEntryLike {
  id: string;
  appCode?: string;
  manifest?: string;
  counterparty?: { host: string; username?: string };
  name?: string;
  description?: Record<string, string>;
  icon?: { type: string; value: string };
  urls?: AppOpenLinks;
  provider?: string;
}

/** An OAuth client's operator-curated registration */
export interface OAuthClientLike { clientName?: string; logoUri?: string; clientUri?: string }

export type AppTrust = 'vouched' | 'registered' | 'unvouched' | 'none';

export interface AppDescription {
  trust: AppTrust;
  appCode: string;
  /** null with `none`: name it by its id */
  name: LocalizedMap | null;
  description?: LocalizedMap;
  /** never for `unvouched` */
  icon?: { type: string; value: string };
  open: AppOpenLinks;
  provider?: string | LocalizedMap;
  /** the manifest URL's full host, when the manifest supplied what is shown */
  host?: string;
}

export interface DescribeAppInput {
  /** `requestingAppId` (plain access) or `clientData.cmc.appCode` (CMC) */
  appCode: string;
  /** `clientData.cmc.counterparty`, for a CMC relationship */
  counterparty?: { username?: string; host?: string } | null;
  /** a CMC relationship (its `appCode` is the requester's claim); implied by `counterparty` */
  cmc?: boolean;
  /** the normalized `hdsApp.manifest` (`manifestPointerOf`) */
  pointer?: string | null;
  /** the manifest read from `pointer`, when one was needed (`needsManifest`) */
  manifest?: AppManifest | null;
  catalogue?: CatalogueEntryLike[];
  oauthClient?: OAuthClientLike | null;
}

const MAX_URL = 2048;
const MAX_BYTES = 64 * 1024;
const TIMEOUT_MS = 5000;

function httpsUrl (value: unknown): string | null {
  if (typeof value !== 'string' || value.length > MAX_URL) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}

const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function localized (raw: unknown, check: (v: unknown) => string | null = text): LocalizedMap | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  for (const [lang, v] of Object.entries(raw as Record<string, unknown>)) {
    const value = check(v);
    if (value) out[lang] = value;
  }
  return out.en ? out as LocalizedMap : null;
}

function openLinks (raw: unknown): AppOpenLinks {
  const out: AppOpenLinks = {};
  if (typeof raw !== 'object' || raw === null) return out;
  for (const k of ['web', 'ios', 'android'] as const) {
    const url = httpsUrl((raw as Record<string, unknown>)[k]);
    if (url) out[k] = url;
  }
  return out;
}

/** The manifest URL in an `hdsApp` holder (an access's `clientData`, an invite's `requesterMeta`), or null */
export function manifestPointerOf (holder: unknown): string | null {
  const raw = (holder as { hdsApp?: { manifest?: unknown } } | null | undefined)?.hdsApp?.manifest;
  const url = httpsUrl(raw);
  return url && !new URL(url).hash ? url : null;
}

/** An untrusted manifest body as an `AppManifest`, or null; a bad optional field is dropped, never the manifest */
export function parseAppManifest (raw: unknown): AppManifest | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const m = raw as Record<string, unknown>;
  if (m.format !== 'hds-app-manifest' || m.formatVersion !== 1) return null;
  const appCode = text(m.appCode);
  const name = localized(m.name);
  if (!appCode || !name) return null;
  const out: AppManifest = { appCode, name, open: openLinks(m.open) };
  const description = localized(m.description);
  if (description) out.description = description;
  const icon = httpsUrl(m.icon);
  if (icon) out.icon = icon;
  const p = m.provider as Record<string, unknown> | undefined;
  const providerName = localized(p?.name);
  if (providerName) {
    out.provider = { name: providerName };
    const url = httpsUrl(p?.url);
    if (url) out.provider.url = url;
  }
  const privacy = localized(m.privacy, httpsUrl);
  if (privacy) out.privacy = privacy;
  const support = httpsUrl(m.support);
  if (support) out.support = support;
  return out;
}

const loads = new Map<string, Promise<AppManifest | null>>();

/**
 * The manifest at `url`, read once per session (a failure is retried on the next call); never throws. No credentials,
 * no referrer, no redirect, a JSON content type, 64 KB, 5 s.
 */
export function loadAppManifest (url: string, fetchImpl: typeof fetch = fetch): Promise<AppManifest | null> {
  let p = loads.get(url);
  if (!p) {
    p = fetchManifest(url, fetchImpl);
    loads.set(url, p);
    p.then(m => { if (m === null && loads.get(url) === p) loads.delete(url); });
  }
  return p;
}

async function fetchManifest (url: string, fetchImpl: typeof fetch): Promise<AppManifest | null> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { credentials: 'omit', mode: 'cors', referrerPolicy: 'no-referrer', redirect: 'error', signal: abort.signal });
    if (!res.ok || !/json/i.test(res.headers.get('content-type') ?? '')) return null;
    if (Number(res.headers.get('content-length') ?? 0) > MAX_BYTES) return null;
    const body = await res.text();
    if (body.length > MAX_BYTES) return null;
    return parseAppManifest(JSON.parse(body));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Forget what was read (tests, sign-out) */
export function clearAppManifests (): void {
  loads.clear();
}

/**
 * The catalogue entry that vouches for this app: by `appCode` / `id`, and for an entry with `counterparty`, by it too.
 * A CMC relationship's app code is the requester's own claim, so only an entry with a matching `counterparty` vouches
 * for one (APP-DESCRIPTION.md § The catalogue vouches).
 */
export function vouchingEntry (input: Pick<DescribeAppInput, 'appCode' | 'counterparty' | 'catalogue' | 'cmc'>): CatalogueEntryLike | null {
  const cmc = input.cmc === true || input.counterparty != null;
  return (input.catalogue ?? []).find(e => {
    if (e.appCode !== input.appCode && e.id !== input.appCode) return false;
    if (!e.counterparty) return !cmc;
    const c = input.counterparty;
    return c?.host === e.counterparty.host && (e.counterparty.username == null || c?.username === e.counterparty.username);
  }) ?? null;
}

/** Whether `describeApp` would use a manifest: no entry supplies the words, and the app points at one */
export function needsManifest (input: Pick<DescribeAppInput, 'appCode' | 'counterparty' | 'cmc' | 'catalogue' | 'pointer' | 'oauthClient'>): boolean {
  if (!input.pointer) return false;
  const entry = vouchingEntry(input);
  if (!entry) return !input.oauthClient?.clientName;
  return sameUrl(entry.manifest, input.pointer) && !(entry.name && entry.description && entry.icon);
}

function sameUrl (a: string | undefined, b: string | null | undefined): boolean {
  return a != null && b != null && httpsUrl(a) === httpsUrl(b);
}

const hostOf = (url: string) => new URL(url).host;

/** The one rule (APP-DESCRIPTION.md § The rule): first match wins */
export function describeApp (input: DescribeAppInput): AppDescription {
  const { appCode, pointer, oauthClient } = input;
  const manifest = input.manifest && input.manifest.appCode === appCode ? input.manifest : null;
  const entry = vouchingEntry(input);
  if (entry) {
    const fill = manifest && pointer && sameUrl(entry.manifest, pointer) ? manifest : null;
    const name = entry.name ? { en: entry.name } : fill?.name ?? null;
    const description = localized(entry.description) ?? fill?.description;
    const icon = entry.icon ?? (fill?.icon ? { type: 'url', value: fill.icon } : undefined);
    const open = Object.keys(openLinks(entry.urls)).length > 0 ? openLinks(entry.urls) : fill?.open ?? {};
    const provider = entry.provider ?? fill?.provider?.name;
    return {
      trust: 'vouched',
      appCode,
      name,
      ...(description && { description }),
      ...(icon && { icon }),
      open,
      ...(provider && { provider }),
      ...(fill && pointer && { host: hostOf(pointer) })
    };
  }
  if (oauthClient?.clientName) {
    const logo = httpsUrl(oauthClient.logoUri);
    const web = httpsUrl(oauthClient.clientUri);
    return {
      trust: 'registered',
      appCode,
      name: { en: oauthClient.clientName },
      ...(logo && { icon: { type: 'url', value: logo } }),
      open: web ? { web } : {}
    };
  }
  if (manifest && pointer) {
    return {
      trust: 'unvouched',
      appCode,
      name: manifest.name,
      ...(manifest.description && { description: manifest.description }),
      open: manifest.open,
      ...(manifest.provider && { provider: manifest.provider.name }),
      host: hostOf(pointer)
    };
  }
  return { trust: 'none', appCode, name: null, open: {} };
}

interface AccessLike { name?: string; clientData?: Record<string, unknown> | null }
interface ConnectionLike { apiOne: (method: string, params: unknown, resultKey?: string) => Promise<unknown> }

/**
 * Who an access says it is: its app code (`cmc.appCode`, else the access name = `requestingAppId`), its CMC
 * counterparty, and whether it is a CMC relationship (`clientData.cmc`)
 */
export function appIdentityOfAccess (access: AccessLike): { appCode: string; counterparty: { username?: string; host?: string } | null; cmc: boolean } {
  const cmc = access.clientData?.cmc as { appCode?: unknown; counterparty?: { username?: string; host?: string } } | undefined;
  const appCode = typeof cmc?.appCode === 'string' && cmc.appCode ? cmc.appCode : access.name ?? '';
  return { appCode, counterparty: cmc?.counterparty ?? null, cmc: cmc != null };
}

/**
 * The manifest URL an access points at: `clientData.hdsApp` on a plain access; for a CMC relationship, `content.hdsApp`
 * on the person's accept event (`clientData.cmc.acceptEventId`; the offer itself is gone behind the consumed
 * capability). Never throws.
 */
export async function manifestPointerOfAccess (connection: ConnectionLike, access: AccessLike): Promise<string | null> {
  const own = manifestPointerOf(access.clientData);
  if (own) return own;
  const acceptEventId = (access.clientData?.cmc as { acceptEventId?: unknown } | undefined)?.acceptEventId;
  if (typeof acceptEventId !== 'string') return null;
  try {
    const accept = await connection.apiOne('events.getOne', { id: acceptEventId }, 'event') as { content?: unknown } | null;
    return manifestPointerOf(accept?.content);
  } catch {
    return null;
  }
}

/**
 * Person-side, at accept: mirror the invite's `requesterMeta.hdsApp` (read before consent, e.g. through
 * `cmcFormSpec.readOfferWithFormSpec(...).content.requesterMeta`) onto her `consent/accept-cmc` event as
 * `content.hdsApp`, as `mirrorFormSpecOnAcceptEvent` does for the data set. Writes nothing (and returns false) when
 * the invite carries no valid pointer. Prefer `mirrorRequesterMetaOnAcceptEvent`, which also keeps a pointerless
 * requester's own name.
 */
export async function mirrorAppPointerOnAcceptEvent (connection: ConnectionLike, acceptEventId: string, requesterMeta: unknown): Promise<boolean> {
  const manifest = manifestPointerOf(requesterMeta);
  if (!manifest) return false;
  const current = await connection.apiOne('events.getOne', { id: acceptEventId }, 'event') as { content?: Record<string, unknown> } | null;
  await connection.apiOne('events.update', { id: acceptEventId, update: { content: { ...(current?.content ?? {}), hdsApp: { manifest } } } }, 'event');
  return true;
}

const MAX_NAME = 100;

/** A self-given name, cleaned: control and format characters (bidi overrides, zero-width) become spaces, whitespace is collapsed; null when empty or over 100 code points */
function personName (raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.replace(/\p{C}/gu, ' ').replace(/\s+/g, ' ').trim();
  return name && Array.from(name).length <= MAX_NAME ? name : null;
}

/**
 * The requester's own name on her accept event (`content.requesterName`, written by `mirrorRequesterMetaOnAcceptEvent`),
 * cleaned, or null. Self-given: it names the requester behind a relationship in place of the counterparty username
 * (APP-DESCRIPTION.md § The requester behind a relationship), never an app, and never vouches for anything.
 */
export function requesterNameOfAccept (content: unknown): string | null {
  return personName((content as { requesterName?: unknown } | null | undefined)?.requesterName);
}

/**
 * Person-side, at accept: mirror what the invite's `requesterMeta` tells about the requester onto her
 * `consent/accept-cmc` event, in one read and one write. An invite with an `hdsApp` (an app) gets `content.hdsApp` when
 * the pointer is valid, and never a name (no self-asserted app name is kept); an invite without one gets
 * `content.requesterName` from `requesterMeta.displayName`, cleaned (APP-DESCRIPTION.md § The requester behind a
 * relationship). Writes nothing (and returns false) when there is nothing to keep. Supersedes
 * `mirrorAppPointerOnAcceptEvent`.
 */
export async function mirrorRequesterMetaOnAcceptEvent (
  connection: ConnectionLike,
  acceptEventId: string,
  requesterMeta: unknown,
  /** `profileBound: true` once `readRequesterProfile` read the invite's `hdsProfile` (binding passed): only then is it mirrored */
  opts?: { profileBound?: boolean }
): Promise<boolean> {
  const meta = requesterMeta as { hdsApp?: unknown; displayName?: unknown } | null | undefined;
  const add: Record<string, unknown> = {};
  if (meta?.hdsApp != null) {
    const manifest = manifestPointerOf(meta);
    if (manifest) add.hdsApp = { manifest };
  } else {
    const requesterName = personName(meta?.displayName);
    if (requesterName) add.requesterName = requesterName;
  }
  const profile = opts?.profileBound === true ? profileEndpointOf(meta) : null;
  if (profile) add.hdsProfile = { apiEndpoint: profile };
  if (Object.keys(add).length === 0) return false;
  const current = await connection.apiOne('events.getOne', { id: acceptEventId }, 'event') as { content?: Record<string, unknown> } | null;
  await connection.apiOne('events.update', { id: acceptEventId, update: { content: { ...(current?.content ?? {}), ...add } } }, 'event');
  return true;
}

// ---------------------------------------------------------------------------------------------------------------------
// The requester's profile (APP-DESCRIPTION.md § The requester's profile, plan 147): a CMC requester (a group or a user
// account) points its invites at a `shared` read access on its `profile-display-name` and `profile-avatar`, as
// `requesterMeta.hdsProfile = { apiEndpoint }`, mirrored as `content.hdsProfile` on her accept event. Opt-in.

/** The access name `ensureProfileShare` gives the requester's profile share */
export const PROFILE_SHARE_NAME = 'hds-requester-profile';
/** The two streams the share reads: never `profile` itself, which also holds the account's name, birth date and sex */
export const PROFILE_SHARE_STREAMS = ['profile-display-name', 'profile-avatar'] as const;
/** The largest picture shown, in bytes */
export const MAX_PROFILE_PICTURE_BYTES = 512 * 1024;
const RASTER = /^image\/(png|jpeg|webp)$/;
const RASTER_DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

export interface RequesterProfile {
  /** The requester's profile display name, cleaned as a self-given name; null when none */
  displayName: string | null;
  /** An address an `<img>` loads (the attachment's, token included, or a raster `data:` URL); null when none */
  pictureUrl: string | null;
}

/** The requester-profile endpoint in an `hdsProfile` holder (an invite's `requesterMeta`, an accept event's content), or null */
export function profileEndpointOf (holder: unknown): string | null {
  const raw = (holder as { hdsProfile?: { apiEndpoint?: unknown } } | null | undefined)?.hdsProfile?.apiEndpoint;
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username === '' || url.password !== '' || url.search !== '' || url.hash !== '') return null;
    return url.href;
  } catch {
    return null;
  }
}

/** Whether an endpoint's host belongs to the counterparty's host: the same host, or one under it (`<user>.<host>`) */
function hostBinds (endpoint: string, counterpartyHost: string): boolean {
  const host = new URL(endpoint).hostname.toLowerCase();
  const cp = counterpartyHost.toLowerCase();
  return host === cp || host.endsWith('.' + cp);
}

const profileReads = new Map<string, Promise<RequesterProfile | null>>();

/**
 * Person-side: read the requester's profile name and picture through its `hdsProfile` endpoint, once per endpoint per
 * session (a failed read is not retried in the session). Binding: the endpoint must belong to the counterparty the
 * platform stamped (`counterparty.host`), and its `access-info` must name `counterparty.username`; otherwise null.
 * Raster pictures only (PNG, JPEG, WebP), at most `MAX_PROFILE_PICTURE_BYTES`. Never throws: anything unreadable is null.
 */
export function readRequesterProfile (
  apiEndpoint: string,
  counterparty: { username: string; host: string },
  deps: { pryv: { Connection: new (endpoint: string) => any } }
): Promise<RequesterProfile | null> {
  const endpoint = profileEndpointOf({ hdsProfile: { apiEndpoint } });
  if (!endpoint || !counterparty?.username || !counterparty?.host) return Promise.resolve(null);
  const key = endpoint + '|' + counterparty.username.toLowerCase() + '@' + counterparty.host.toLowerCase();
  let read = profileReads.get(key);
  if (!read) {
    read = readProfileOnce(endpoint, counterparty, deps).catch(() => null);
    profileReads.set(key, read);
  }
  return read;
}

async function readProfileOnce (
  endpoint: string,
  counterparty: { username: string; host: string },
  deps: { pryv: { Connection: new (endpoint: string) => any } }
): Promise<RequesterProfile | null> {
  if (!hostBinds(endpoint, counterparty.host)) return null;
  const conn = new deps.pryv.Connection(endpoint);
  const info = await conn.accessInfo();
  if (info?.user?.username?.toLowerCase() !== counterparty.username.toLowerCase()) return null;
  if (!isProfileShare(info)) return null;
  const events = await conn.apiOne('events.get', { streams: [...PROFILE_SHARE_STREAMS], limit: 20 }, 'events') as any[];
  let displayName: string | null = null;
  let pictureUrl: string | null = null;
  for (const event of events ?? []) {
    if (displayName == null && event.type === 'contact/display-name' && event.streamIds?.includes('profile-display-name')) {
      displayName = personName(event.content);
    }
    if (pictureUrl == null && typeof event.type === 'string' && event.type.startsWith('picture/') && event.streamIds?.includes('profile-avatar')) {
      pictureUrl = pictureOf(conn, event);
    }
  }
  return displayName == null && pictureUrl == null ? null : { displayName, pictureUrl };
}

type PermissionLike = { streamId?: string; level?: string; feature?: string; streams?: unknown; setting?: string };
type AccessShape = { id?: string; type?: string; name?: string; apiEndpoint?: string; permissions?: PermissionLike[] };

/** The entries beyond the core's own (`:_system:account` at `none`, `read` on the access's own audit stream) */
function ownPermissions (access: AccessShape | null | undefined): PermissionLike[] {
  // an access updated in place is `<base>:<serial>`; its audit stream keeps the base (open-pryv.io rc.108)
  const audit = access?.id != null ? ':_audit:access-' + access.id.split(':')[0] : null;
  return (access?.permissions ?? []).filter(p => !(String(p.streamId).startsWith(':_system:') && p.level === 'none') &&
    !(p.level === 'read' && (audit != null ? p.streamId === audit : String(p.streamId).startsWith(':_audit:access-'))));
}

/**
 * A `shared` access with exactly `read` on `PROFILE_SHARE_STREAMS`: never a wider access a group member could point at.
 * Any further entry refuses it, a feature entry included (the count already does; said here on purpose): a
 * `forcedStreams` one (B-2026-12-09-3), which a share minted by an access holding forced streams inherits
 * (open-pryv.io >= 2.0.0-rc.102) and which lets it read none of the profile events, or a `forbidden` restriction an app
 * access passes on (`secretSharing`, `webhooks`, `accessCreation`).
 */
function isProfileShare (access: AccessShape | null | undefined): boolean {
  const perms = ownPermissions(access);
  return access?.type === 'shared' && perms.length === PROFILE_SHARE_STREAMS.length && !perms.some(p => p.feature != null) &&
    PROFILE_SHARE_STREAMS.every(id => perms.some(p => p.streamId === id && p.level === 'read'));
}

/** What a minting access would pass on to a share it creates: its forced streams and `forbidden` restrictions */
function inheritedByShare (permissions: PermissionLike[] | null | undefined): string[] {
  return (permissions ?? []).filter(p => p?.feature === 'forcedStreams' || (p?.feature != null && p.setting === 'forbidden'))
    .map(p => String(p.feature));
}

function pictureOf (conn: any, event: any): string | null {
  const attachment = event.attachments?.[0];
  if (attachment) {
    if (!RASTER.test(String(attachment.type ?? '')) || !(attachment.size <= MAX_PROFILE_PICTURE_BYTES)) return null;
    return getAttachmentUrl(conn, event);
  }
  if (typeof event.content === 'string' && RASTER_DATA_URL.test(event.content)) {
    const bytes = Math.floor((event.content.length - event.content.indexOf(',') - 1) * 3 / 4);
    return bytes <= MAX_PROFILE_PICTURE_BYTES ? event.content : null;
  }
  return null;
}

/** @internal tests: forget the session's profile reads */
export function _resetRequesterProfileReads (): void {
  profileReads.clear();
}

/**
 * Requester-side: the endpoint of the account's profile share, minted once (`PROFILE_SHARE_NAME`, `read` on
 * `PROFILE_SHARE_STREAMS` only) and reused by every invite. Creates the two profile streams when missing. Needs a
 * personal token, or an app token that holds `read` on both streams and passes nothing on to a share it creates: no
 * forced streams, no `forbidden` restriction (B-2026-12-09-3). Such a share carries the extra entries and every reader
 * refuses it, so this checks the minter first (`access-info`, when the connection has it), deletes a share minted anyway,
 * and throws. A same-name share every reader refuses (minted before) is deleted first: no reader ever used it, and its
 * name blocks a new one. Returns the share's `apiEndpoint`, token included.
 */
export async function ensureProfileShare (connection: ConnectionLike & { accessInfo?: () => Promise<unknown> }): Promise<string> {
  const refuse = (what: string, extra: string[]): Error => new Error(`ensureProfileShare: ${what} (${extra.join(', ')}), so every reader refuses a share it mints; mint it from a personal token or an access without forced streams or forbidden restrictions`);
  if (typeof connection.accessInfo === 'function') {
    const info = await connection.accessInfo() as AccessShape | null;
    const extra = inheritedByShare(info?.permissions);
    if (extra.length > 0) throw refuse('this access passes on its own entries', extra);
  }
  const accesses = await connection.apiOne('accesses.get', {}, 'accesses') as AccessShape[];
  const sameName = (accesses ?? []).filter(a => a.name === PROFILE_SHARE_NAME && a.type === 'shared');
  const existing = sameName.find(a => isProfileShare(a));
  if (existing?.apiEndpoint) return existing.apiEndpoint;
  for (const stale of sameName) if (stale.id) await connection.apiOne('accesses.delete', { id: stale.id });
  await connection.apiOne('streams.create', { id: 'profile', name: 'Profile' }, 'stream').catch(() => { /* exists */ });
  for (const id of PROFILE_SHARE_STREAMS) {
    await connection.apiOne('streams.create', { id, name: id, parentId: 'profile' }, 'stream').catch(() => { /* exists */ });
  }
  let created: AccessShape;
  try {
    created = await connection.apiOne('accesses.create', {
      type: 'shared',
      name: PROFILE_SHARE_NAME,
      permissions: PROFILE_SHARE_STREAMS.map(streamId => ({ streamId, level: 'read' }))
    }, 'access') as AccessShape;
  } catch (e) {
    const id = (e as { id?: string, innerObject?: { id?: string } })?.id ?? (e as { innerObject?: { id?: string } })?.innerObject?.id;
    if (id === 'item-already-exists') {
      throw new Error(`ensureProfileShare: a "${PROFILE_SHARE_NAME}" share this access cannot see (minted by another access) holds the name; delete it from the personal token`);
    }
    throw e;
  }
  if (!isProfileShare(created)) {
    const extra = ownPermissions(created).filter(p => p.feature != null).map(p => String(p.feature));
    let kept = '';
    if (created?.id) {
      try { await connection.apiOne('accesses.delete', { id: created.id }); } catch { kept = `; the share ${created.id} could not be deleted`; }
    }
    throw new Error(refuse('the share came back with entries of its own', extra.length > 0 ? extra : ['unexpected permissions']).message + kept);
  }
  if (!created?.apiEndpoint) throw new Error('ensureProfileShare: no apiEndpoint returned');
  return created.apiEndpoint;
}
