import { pryv } from '../patchedPryv.ts';
import { getAttachmentUrl } from '../toolkit/getAttachmentUrl.ts';
import { matchLocale, setPreferredLocales } from '../localizeText.ts';
import { deleteForGood } from './HDSSettings.ts';
import type { DateFormat, UnitSystem } from './HDSSettings.ts';

type Connection = InstanceType<typeof pryv.Connection>;

/**
 * Profile field definitions — each maps to a Pryv event in the profile/ stream tree.
 * These are account-level, shared across all connections (unlike HDSSettings which is per-app).
 *
 * Two groups:
 * - **Identity** (displayName…country) — who the account holder is.
 * - **Account preferences** (preferredLocales…unitSystem) — how they want data presented,
 *   shared across every HDS app. They reuse the `settings/*` event types of the per-app
 *   HDSSettings (so no new data-model types are needed) but live on the account-level
 *   `profile-preferences` stream, which is what makes them interoperable. `theme` is
 *   deliberately NOT here — it stays per-app on HDSSettings.
 */
export const PROFILE_FIELDS = {
  displayName: { streamId: 'profile-display-name', eventType: 'contact/display-name' },
  avatar: { streamId: 'profile-avatar', eventType: 'picture/*' },
  name: { streamId: 'profile-name', eventType: 'contact/name' },
  surname: { streamId: 'profile-name', eventType: 'contact/surname' },
  dateOfBirth: { streamId: 'profile-date-of-birth', eventType: 'date/iso-8601' },
  sex: { streamId: 'profile-sex', eventType: 'attributes/biological-sex' },
  country: { streamId: 'profile-address', eventType: 'contact/country' },
  preferredLocales: { streamId: 'profile-preferences', eventType: 'settings/preferred-locales' },
  timezone: { streamId: 'profile-preferences', eventType: 'settings/timezone' },
  dateFormat: { streamId: 'profile-preferences', eventType: 'settings/date-format' },
  unitSystem: { streamId: 'profile-preferences', eventType: 'settings/unit-system' },
} as const;

export type ProfileKey = keyof typeof PROFILE_FIELDS;

export interface ProfileValues {
  displayName: string | null;
  avatar: string | null;
  name: string | null;
  surname: string | null;
  dateOfBirth: string | null;
  sex: string | null;
  country: string | null;
  /**
   * Account preferences always resolve to a usable value — never null — so callers
   * can format dates/units without null-guarding. Mirrors HDSSettings' defaults.
   */
  preferredLocales: string[];
  timezone: string;
  dateFormat: DateFormat;
  unitSystem: UnitSystem;
}

const DEFAULTS: ProfileValues = {
  displayName: null,
  avatar: null,
  name: null,
  surname: null,
  dateOfBirth: null,
  sex: null,
  country: null,
  preferredLocales: ['en'],
  timezone: 'Europe/Zurich',
  dateFormat: 'DD.MM.YYYY',
  unitSystem: 'metric',
};

/**
 * Browser-inferred defaults for the preferences that can be detected. Applied over
 * DEFAULTS but under stored values. Same inference as HDSSettings.
 */
function browserDefaults (): Partial<ProfileValues> {
  if (typeof navigator === 'undefined') return {};
  const result: Partial<ProfileValues> = {};
  try {
    const lang = matchLocale(navigator.language) ?? navigator.language?.split('-')[0];
    if (lang) result.preferredLocales = [lang];
  } catch { /* ignore */ }
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) result.timezone = tz;
  } catch { /* ignore */ }
  return result;
}

/**
 * Push the profile's locale to the localizer — but ONLY when it is genuinely **stored**.
 *
 * L1 fix (plan 78): the profile is the account-level source of truth for locale, but an
 * *unstored* profile has no opinion. Applying its default (`['en']` / browser inference)
 * unconditionally silently clobbered a legacy per-app language: `setPreferredLocales`
 * prepends, and consumers (e.g. doctor-dashboard) hook HDSProfile *after* HDSSettings, so
 * HDSProfile's default landed last and won. A user who had picked Français in the old
 * per-app selector (stored in HDSSettings; profile empty) flipped to English on next load.
 *
 * Gating on `isStored` mirrors `resolveAccountPreference` exactly: profile locale wins only
 * when the user explicitly stored an account-level value; otherwise the per-app / browser
 * value already applied by HDSSettings stands.
 */
function applyLocaleIfStored (): void {
  if (_cache.preferredLocales === undefined) return;
  try {
    setPreferredLocales(_values.preferredLocales);
  } catch { /* locale may not be supported — ignore */ }
}

/** @internal */
let _connection: Connection | null = null;
/** @internal */
let _cache: Partial<Record<ProfileKey, any>> = {};
/** @internal */
let _values: ProfileValues = { ...DEFAULTS };
/** @internal */
let _hooked = false;
/** @internal — tracks which streams have been verified/created */
let _ensuredStreams: Set<string> = new Set();

/** @internal The connection HDSProfile is hooked to, or null (used by `saveLanguage`). */
export function getHookedProfileConnection (): Connection | null {
  return _connection;
}

/**
 * Check if event type matches a field's eventType (supports `picture/*` wildcard).
 */
function typeMatches (eventType: string, fieldType: string): boolean {
  if (fieldType.endsWith('/*')) {
    return eventType.startsWith(fieldType.slice(0, -1));
  }
  return eventType === fieldType;
}

/**
 * Match an event to a profile field by eventType + streamId.
 */
function matchField (event: any): ProfileKey | null {
  for (const [key, field] of Object.entries(PROFILE_FIELDS)) {
    if (typeMatches(event.type, field.eventType) &&
        event.streamIds?.includes(field.streamId)) {
      return key as ProfileKey;
    }
  }
  return null;
}

/**
 * Resolve avatar URL from a picture event.
 * Handles: attachment (construct API URL), data URL in content, plain URL in content.
 */
function resolveAvatarUrl (event: any, conn: Connection | null = _connection): string | null {
  // Attachment — use shared getAttachmentUrl utility
  if (event.attachments?.length > 0 && conn) {
    return getAttachmentUrl(conn, event);
  }
  // Content is a string (data URL or plain URL)
  if (typeof event.content === 'string' && event.content.length > 0) {
    return event.content;
  }
  return null;
}

/**
 * Read profile from any connection (read-only, does not affect the singleton).
 * Use this to read someone else's profile via a shared connection.
 * Returns null values for fields the connection cannot access.
 */
async function readProfileFromConnection (conn: Connection): Promise<ProfileValues> {
  // No browserDefaults() here: this reads *someone else's* profile, and inferring a
  // contact's locale/timezone from the local browser would be plainly wrong.
  const values: ProfileValues = { ...DEFAULTS };
  let events: any[];
  try {
    events = await conn.apiOne(
      'events.get',
      { streams: ['profile'], limit: 100 },
      'events'
    );
  } catch {
    // Connection may not have access to profile/ streams
    return values;
  }

  // First event per field wins. Tracked with a Set rather than a `=== null` test:
  // the preference fields have non-null defaults, so a null-check would never match.
  const seen = new Set<ProfileKey>();
  for (const event of events) {
    const key = matchField(event);
    if (key && !seen.has(key)) {
      seen.add(key);
      if (key === 'avatar') {
        values.avatar = resolveAvatarUrl(event, conn);
      } else {
        (values as any)[key] = event.content;
      }
    }
  }
  return values;
}

async function trashExistingAvatar (): Promise<void> {
  const existing = _cache.avatar;
  if (existing && _connection) {
    await _connection.apiOne(
      'events.update',
      { id: existing.id, update: { trashed: true } },
      'event'
    );
    delete _cache.avatar;
    _values.avatar = null;
  }
}

/** The account preferences stream (data-model 3.50.0, child of `profile`). */
const PREFERENCES_STREAM_ID = 'profile-preferences';

/** Names `ensureStream` gives, as the data model names the streams; any other stream is named by its id. */
const STREAM_NAMES: Record<string, string> = { [PREFERENCES_STREAM_ID]: 'Account preferences' };

/**
 * B-2026-11-12-3: a grant on `profile-preferences` made before data-model 3.50.0 had the core create it at the
 * account's root (from the permission's `defaultName`), where `events.get { streams: ['profile'] }` never reads it:
 * stored preferences looked unset and were written again. Move it under `profile` (same id, so its events and the
 * grants on it are kept). Best effort: an access that cannot see or manage it leaves it where it is.
 */
async function healRootPreferencesStream (roots: StreamNode[] | null): Promise<void> {
  if (!_connection || roots == null) return;
  try {
    if (!roots.some((s) => s.id === PREFERENCES_STREAM_ID && s.parentId == null)) return;
    await _connection.apiOne('streams.create', { id: 'profile', name: 'Profile' }, 'stream').catch(() => { /* exists */ });
    await _connection.apiOne('streams.update', { id: PREFERENCES_STREAM_ID, update: { parentId: 'profile' } }, 'stream');
  } catch {
    // best effort
  }
}

type StreamNode = { id?: string; parentId?: string | null; children?: StreamNode[] };

/** The streams the hooked connection sees, as a tree; null when the call fails. */
async function fetchStreamTree (): Promise<StreamNode[] | null> {
  if (!_connection) return null;
  try {
    return await _connection.apiOne('streams.get', {}, 'streams') as StreamNode[];
  } catch {
    return null;
  }
}

function treeHas (nodes: StreamNode[] | undefined, id: string): boolean {
  return (nodes ?? []).some((s) => s.id === id || treeHas(s.children, id));
}

/**
 * Ensure a profile child stream exists, creating the parent `profile` stream and the child if needed.
 */
async function ensureStream (streamId: string): Promise<void> {
  if (_ensuredStreams.has(streamId) || !_connection) return;
  try {
    // Create parent 'profile' stream (idempotent — ignores "already exists" error)
    await _connection.apiOne(
      'streams.create',
      { id: 'profile', name: 'Profile' },
      'stream'
    ).catch(() => { /* already exists — ok */ });
    // Create child stream
    await _connection.apiOne(
      'streams.create',
      { id: streamId, name: STREAM_NAMES[streamId] ?? streamId, parentId: 'profile' },
      'stream'
    ).catch(() => { /* already exists — ok */ });
    _ensuredStreams.add(streamId);
  } catch {
    // best effort — the subsequent events.create will fail with a clear error if stream is truly missing
  }
}

/**
 * @param tree the stream tree, when the caller already holds it; fetched otherwise. When it is known and holds no
 *   `profile`, nothing is read: `events.get` on a stream that does not exist fails, and the core logs that failure in
 *   the account's audit trail, where the person sees it (an account that never saved its profile got one per load).
 */
async function load (tree?: StreamNode[] | null): Promise<void> {
  if (!_connection) return;

  let events: any[];
  try {
    const streams = tree === undefined ? await fetchStreamTree() : tree;
    events = streams != null && !treeHas(streams, 'profile')
      ? []
      : await _connection.apiOne(
        'events.get',
        { streams: ['profile'], limit: 100 },
        'events'
      );
  } catch {
    // Connection may not have access to profile/ streams (e.g. app-scoped permission), or a
    // transient fetch error. Either way, do NOT wipe already-loaded values (P1): a failed
    // *reload* must not un-store account preferences. On a first-ever load establish the
    // defaults so getters work; on a reload keep the last good values.
    if (!_hooked) {
      _values = { ...DEFAULTS, ...browserDefaults() };
      _cache = {};
    }
    // Nothing newly stored → do not assert a locale (would clobber a legacy per-app value — L1).
    _hooked = true;
    return;
  }

  // Build into locals and swap in only after a successful fetch (P1) — so a failed reload
  // never transiently drops account values to defaults. Precedence: stored > browser > DEFAULTS.
  const nextValues: ProfileValues = { ...DEFAULTS, ...browserDefaults() };
  const nextCache: Partial<Record<ProfileKey, any>> = {};

  for (const event of events) {
    const key = matchField(event);
    if (key && !nextCache[key]) {
      nextCache[key] = event;
      if (key === 'avatar') {
        (nextValues as any).avatar = resolveAvatarUrl(event);
      } else {
        (nextValues as any)[key] = event.content;
      }
    }
  }

  _values = nextValues;
  _cache = nextCache;
  applyLocaleIfStored();
  _hooked = true;
}

/**
 * HDSProfile — singleton for account-level data stored in profile/ streams.
 *
 * Unlike HDSSettings (per-app), profile data is shared across all connections. It holds
 * both **identity** (displayName, avatar, name, …) and, since plan 78 §C 7.1b, the
 * **account preferences** every HDS app should agree on:
 * `preferredLocales`, `timezone`, `dateFormat`, `unitSystem`.
 *
 * Why here and not HDSSettings: HDSSettings binds to an app's baseStream, so each app gets
 * its own private copy (hds-webapp → `applications/app-client-dr-form`, doctor-dashboard →
 * `applications/app-dr-hds`) and the values never interoperate. Account-level preferences
 * must outlive any single app, so they live on the account's own `profile-preferences`
 * stream. `theme` stays on HDSSettings — it is legitimately per-app.
 *
 * Usage:
 *   await HDSProfile.hookToConnection(connection);
 *   const name = HDSProfile.get('displayName');
 *   await HDSProfile.set('dateFormat', 'YYYY-MM-DD');
 *
 * Fallback chain for displayName:
 *   HDSSettings.get('displayName') ?? HDSProfile.get('displayName') ?? null
 */
const HDSProfile = {

  /**
   * Read profile from any connection (read-only, does not affect the singleton).
   * Use this to read a contact's profile via a shared connection.
   *
   * Example:
   *   const contactProfile = await HDSProfile.readFromConnection(invite.connection);
   *   const name = contactProfile.displayName;
   *   const avatarUrl = contactProfile.avatar; // resolved URL ready for <img src>
   */
  async readFromConnection (connection: Connection): Promise<Readonly<ProfileValues>> {
    return readProfileFromConnection(connection);
  },

  /**
   * Hook to a Pryv Connection — loads profile from profile/ streams.
   */
  async hookToConnection (connection: Connection): Promise<void> {
    _connection = connection;
    const tree = await fetchStreamTree();
    await healRootPreferencesStream(tree);
    // The heal may have created `profile`: then fetch the tree again
    const healed = tree != null && tree.some((s) => s.id === PREFERENCES_STREAM_ID && s.parentId == null);
    await load(healed ? undefined : tree);
  },

  /**
   * Get the current value for a profile field.
   */
  get<K extends ProfileKey> (key: K): ProfileValues[K] {
    return _values[key];
  },

  /**
   * Get all current profile values.
   */
  getAll (): Readonly<ProfileValues> {
    return { ..._values };
  },

  /**
   * Whether a field is actually stored on the server, as opposed to resolving to a
   * default or browser inference.
   *
   * Needed because the account preferences never read as `null`: a caller choosing
   * between an account-level value and a legacy per-app HDSSettings one must not let
   * an unset profile default mask a value the user really did set. See
   * `resolveAccountPreference`.
   */
  isStored (key: ProfileKey): boolean {
    return _cache[key] !== undefined;
  },

  /**
   * Set a profile value — persists to HDS server and updates cache.
   */
  async set<K extends ProfileKey> (key: K, value: ProfileValues[K]): Promise<void> {
    if (!_connection) {
      throw new Error('HDSProfile: call hookToConnection() first');
    }

    // Clearing the avatar trashes its event: nulling the content would keep the attachment, and the
    // URL resolves from the attachment, so the photo came back on the next load (B-2026-09-25-3).
    if (key === 'avatar' && value === null) {
      await trashExistingAvatar();
      return;
    }

    const field = PROFILE_FIELDS[key];
    const existing = _cache[key];

    // Clearing any other field deletes its event, as HDSSettings.setDynamic(key, null) does: an event with
    // `content: null` would keep the field "stored" (B-2026-10-28-10). The value falls back as on a load.
    if (value === null) {
      if (existing) await deleteForGood(_connection, existing.id);
      delete _cache[key];
      (_values as any)[key] = ({ ...DEFAULTS, ...browserDefaults() } as any)[key];
      return;
    }

    if (existing) {
      const updated = await _connection.apiOne(
        'events.update',
        { id: existing.id, update: { content: value } },
        'event'
      );
      _cache[key] = updated;
    } else {
      await ensureStream(field.streamId);
      const created = await _connection.apiOne(
        'events.create',
        { streamIds: [field.streamId], type: field.eventType, content: value },
        'event'
      );
      _cache[key] = created;
    }

    _values[key] = value;
    // _cache[key] was just set above, so this now applies (the value is stored).
    if (key === 'preferredLocales') applyLocaleIfStored();
  },

  /**
   * Get avatar URL — resolves from attachment, data URL, or plain URL.
   * Returns null if no avatar event exists.
   */
  getAvatarUrl (): string | null {
    const event = _cache.avatar;
    if (!event) return null;
    return resolveAvatarUrl(event);
  },

  /**
   * Remove the avatar: trashes its event (attachment included), so no avatar resolves on the next
   * load. Same as `set('avatar', null)`. No-op when there is no avatar.
   */
  async removeAvatar (): Promise<void> {
    if (!_connection) {
      throw new Error('HDSProfile: call hookToConnection() first');
    }
    await trashExistingAvatar();
  },

  /**
   * Set avatar from a file (Blob/Buffer) — creates a picture/attached event with attachment.
   * If an avatar event already exists, it is trashed and a new one is created.
   *
   * @param fileData - Blob (browser) or Buffer (Node.js)
   * @param filename - e.g. 'avatar.png'
   */
  async setAvatarFromFile (fileData: Blob | Buffer, filename: string): Promise<void> {
    if (!_connection) {
      throw new Error('HDSProfile: call hookToConnection() first');
    }
    await trashExistingAvatar();
    await ensureStream(PROFILE_FIELDS.avatar.streamId);
    const result = await (_connection as any).createEventWithFileFromBuffer(
      { type: 'picture/attached', streamIds: [PROFILE_FIELDS.avatar.streamId] },
      fileData,
      filename
    );
    _cache.avatar = result.event;
    _values.avatar = resolveAvatarUrl(result.event);
  },

  /**
   * Set avatar from a base64 data URL string — creates a picture/base64 event.
   * If an avatar event already exists, it is trashed and a new one is created.
   *
   * @param dataUrl - e.g. 'data:image/png;base64,iVBOR...'
   */
  async setAvatarFromDataUrl (dataUrl: string): Promise<void> {
    if (!_connection) {
      throw new Error('HDSProfile: call hookToConnection() first');
    }
    await trashExistingAvatar();
    await ensureStream(PROFILE_FIELDS.avatar.streamId);
    const created = await _connection.apiOne(
      'events.create',
      { streamIds: [PROFILE_FIELDS.avatar.streamId], type: 'picture/base64', content: dataUrl },
      'event'
    );
    _cache.avatar = created;
    _values.avatar = dataUrl;
  },

  /**
   * Whether profile has been loaded from the server.
   */
  get isHooked (): boolean {
    return _hooked;
  },

  /**
   * Reload profile from the server.
   */
  async reload (): Promise<void> {
    await load();
  },

  /**
   * @internal Test-only: mark as hooked and inject stored values without a server.
   * Values passed here read as *stored* (`isStored` true), matching a loaded event;
   * omitted fields stay at their default and read as not stored.
   */
  _testHook (stored: Partial<ProfileValues> = {}): void {
    _values = { ...DEFAULTS, ...stored };
    _cache = {};
    for (const key of Object.keys(stored) as ProfileKey[]) {
      _cache[key] = { id: `test-${key}`, content: stored[key] };
    }
    _hooked = true;
  },

  /**
   * Reset to defaults (in-memory only — does not delete server events).
   */
  unhook (): void {
    _connection = null;
    _cache = {};
    _values = { ...DEFAULTS };
    _hooked = false;
    _ensuredStreams = new Set();
  },
};

export { HDSProfile };
export default HDSProfile;
