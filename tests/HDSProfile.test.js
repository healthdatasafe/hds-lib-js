import { assert } from './test-utils/deps-node.js';
import { HDSProfile, PROFILE_FIELDS, pryv } from '../ts/index.ts';
import { createUser, init as initPryvService } from './test-utils/pryvService.js';
import { resetPreferredLocales } from '../ts/localizeText.ts';

describe('[PRFL] PROFILE_FIELDS', () => {
  it('[PRFL1] has expected keys', () => {
    assert.strictEqual(PROFILE_FIELDS.displayName.eventType, 'contact/display-name');
    assert.strictEqual(PROFILE_FIELDS.displayName.streamId, 'profile-display-name');
    assert.strictEqual(PROFILE_FIELDS.avatar.eventType, 'picture/*');
    assert.strictEqual(PROFILE_FIELDS.avatar.streamId, 'profile-avatar');
    assert.strictEqual(PROFILE_FIELDS.name.eventType, 'contact/name');
    assert.strictEqual(PROFILE_FIELDS.surname.eventType, 'contact/surname');
    assert.strictEqual(PROFILE_FIELDS.dateOfBirth.eventType, 'date/iso-8601');
    assert.strictEqual(PROFILE_FIELDS.sex.eventType, 'attributes/biological-sex');
    assert.strictEqual(PROFILE_FIELDS.country.eventType, 'contact/country');
  });

  it('[PRFL2] account preferences share the profile-preferences stream and reuse settings/* types', () => {
    // Reusing HDSSettings' event types means no new data-model types are required;
    // the account-level streamId is what makes them interoperable across apps.
    assert.strictEqual(PROFILE_FIELDS.preferredLocales.eventType, 'settings/preferred-locales');
    assert.strictEqual(PROFILE_FIELDS.timezone.eventType, 'settings/timezone');
    assert.strictEqual(PROFILE_FIELDS.dateFormat.eventType, 'settings/date-format');
    assert.strictEqual(PROFILE_FIELDS.unitSystem.eventType, 'settings/unit-system');
    for (const key of ['preferredLocales', 'timezone', 'dateFormat', 'unitSystem']) {
      assert.strictEqual(PROFILE_FIELDS[key].streamId, 'profile-preferences', `${key} streamId`);
    }
  });

  it('[PRFL3] theme is NOT a profile field — it stays per-app on HDSSettings', () => {
    assert.strictEqual(PROFILE_FIELDS.theme, undefined);
  });
});

describe('[HDSP] HDSProfile (dev API)', function () {
  this.timeout(15000);

  let connection;

  before(async () => {
    await initPryvService();
    const user = await createUser();
    connection = new pryv.Connection(user.apiEndpoint);

    // Create profile stream tree
    await connection.api([
      { method: 'streams.create', params: { id: 'profile', name: 'Profile' } },
      { method: 'streams.create', params: { id: 'profile-display-name', name: 'Display name', parentId: 'profile' } },
      { method: 'streams.create', params: { id: 'profile-avatar', name: 'Avatar', parentId: 'profile' } },
      { method: 'streams.create', params: { id: 'profile-name', name: 'Name', parentId: 'profile' } },
      { method: 'streams.create', params: { id: 'profile-date-of-birth', name: 'Date of birth', parentId: 'profile' } },
      { method: 'streams.create', params: { id: 'profile-sex', name: 'Sex', parentId: 'profile' } },
      { method: 'streams.create', params: { id: 'profile-address', name: 'Address', parentId: 'profile' } },
    ]);
  });

  afterEach(() => {
    HDSProfile.unhook();
  });

  // [HDSP-S6] stores `fr` first: a hook applies it, so restore the default for the files that run next
  after(() => {
    resetPreferredLocales();
  });

  describe('[HDSP-U] unhook / defaults', () => {
    it('[HDSP-U1] isHooked is false by default', () => {
      assert.strictEqual(HDSProfile.isHooked, false);
    });

    it('[HDSP-U2] get returns null for all fields when not hooked', () => {
      assert.strictEqual(HDSProfile.get('displayName'), null);
      assert.strictEqual(HDSProfile.get('avatar'), null);
      assert.strictEqual(HDSProfile.get('name'), null);
      assert.strictEqual(HDSProfile.get('surname'), null);
      assert.strictEqual(HDSProfile.get('dateOfBirth'), null);
      assert.strictEqual(HDSProfile.get('sex'), null);
      assert.strictEqual(HDSProfile.get('country'), null);
    });

    it('[HDSP-U3] getAll returns all defaults', () => {
      const all = HDSProfile.getAll();
      // Identity fields default to null; account preferences always resolve to a
      // usable value so callers never have to null-guard formatting (plan 78 §C 7.1b).
      const PREFERENCE_DEFAULTS = {
        preferredLocales: ['en'],
        timezone: 'Europe/Zurich',
        dateFormat: 'DD.MM.YYYY',
        unitSystem: 'metric',
      };
      for (const key of Object.keys(PROFILE_FIELDS)) {
        if (key in PREFERENCE_DEFAULTS) {
          assert.deepStrictEqual(all[key], PREFERENCE_DEFAULTS[key], `${key} should hold its default`);
        } else {
          assert.strictEqual(all[key], null, `${key} should be null`);
        }
      }
    });

    it('[HDSP-U4] unhook resets after hook', async () => {
      await HDSProfile.hookToConnection(connection);
      assert.strictEqual(HDSProfile.isHooked, true);
      HDSProfile.unhook();
      assert.strictEqual(HDSProfile.isHooked, false);
      assert.strictEqual(HDSProfile.get('displayName'), null);
    });
  });

  describe('[HDSP-H] hookToConnection', () => {
    it('[HDSP-H1] hooks to empty profile', async () => {
      await HDSProfile.hookToConnection(connection);
      assert.strictEqual(HDSProfile.isHooked, true);
      assert.strictEqual(HDSProfile.get('displayName'), null);
      assert.strictEqual(HDSProfile.get('name'), null);
      assert.strictEqual(HDSProfile.get('avatar'), null);
    });

    it('[HDSP-H2] ignores events outside profile streams', async () => {
      // Create a contact/display-name event in a non-profile stream
      await connection.api([
        { method: 'streams.create', params: { id: 'other-stream', name: 'Other' } },
        { method: 'events.create', params: { streamIds: ['other-stream'], type: 'contact/display-name', content: 'Wrong' } },
      ]);

      await HDSProfile.hookToConnection(connection);
      // Should not pick up the event from other-stream
      assert.strictEqual(HDSProfile.get('displayName'), null);
    });

    it('[HDSP-H3] an account with no profile stream is not read (no failed call in its audit trail), then reads once saved', async () => {
      const other = await createUser();
      const conn = new pryv.Connection(other.apiEndpoint);
      const calls = [];
      const apiOne = conn.apiOne.bind(conn);
      conn.apiOne = (method, params, ...rest) => { calls.push({ method, params }); return apiOne(method, params, ...rest); };
      await HDSProfile.hookToConnection(conn);
      assert.strictEqual(HDSProfile.isHooked, true);
      assert.strictEqual(HDSProfile.get('displayName'), null);
      assert.deepStrictEqual(calls.filter((c) => c.method === 'events.get'), [], 'no events.get on a missing profile');
      await HDSProfile.reload();
      assert.deepStrictEqual(calls.filter((c) => c.method === 'events.get'), [], 'nor on a reload');
      await HDSProfile.set('displayName', 'Bea');
      HDSProfile.unhook();
      await HDSProfile.hookToConnection(conn);
      assert.strictEqual(HDSProfile.get('displayName'), 'Bea');
    });
  });

  describe('[HDSP-S] set profile fields', () => {
    it('[HDSP-S1] throws when not hooked', async () => {
      await assert.rejects(
        () => HDSProfile.set('displayName', 'Alice'),
        /hookToConnection/
      );
    });

    it('[HDSP-S2] set displayName creates and persists', async () => {
      await HDSProfile.hookToConnection(connection);

      await HDSProfile.set('displayName', 'Dr. Smith');
      assert.strictEqual(HDSProfile.get('displayName'), 'Dr. Smith');

      // Verify persistence
      await HDSProfile.reload();
      assert.strictEqual(HDSProfile.get('displayName'), 'Dr. Smith');
    });

    it('[HDSP-S3] update displayName modifies existing', async () => {
      await HDSProfile.hookToConnection(connection);
      assert.strictEqual(HDSProfile.get('displayName'), 'Dr. Smith');

      await HDSProfile.set('displayName', 'Professor Smith');
      assert.strictEqual(HDSProfile.get('displayName'), 'Professor Smith');

      await HDSProfile.reload();
      assert.strictEqual(HDSProfile.get('displayName'), 'Professor Smith');
    });

    it('[HDSP-S4] set all profile fields', async () => {
      await HDSProfile.hookToConnection(connection);

      await HDSProfile.set('name', 'John');
      await HDSProfile.set('surname', 'Smith');
      await HDSProfile.set('dateOfBirth', '1985-03-15');
      await HDSProfile.set('sex', 'male');
      await HDSProfile.set('country', 'Switzerland');

      assert.strictEqual(HDSProfile.get('name'), 'John');
      assert.strictEqual(HDSProfile.get('surname'), 'Smith');
      assert.strictEqual(HDSProfile.get('dateOfBirth'), '1985-03-15');
      assert.strictEqual(HDSProfile.get('sex'), 'male');
      assert.strictEqual(HDSProfile.get('country'), 'Switzerland');

      // Verify all persist
      await HDSProfile.reload();
      assert.strictEqual(HDSProfile.get('name'), 'John');
      assert.strictEqual(HDSProfile.get('surname'), 'Smith');
      assert.strictEqual(HDSProfile.get('dateOfBirth'), '1985-03-15');
      assert.strictEqual(HDSProfile.get('sex'), 'male');
      assert.strictEqual(HDSProfile.get('country'), 'Switzerland');
    });

    it('[HDSP-S6] set account preferences round-trips (auto-creates profile-preferences)', async () => {
      await HDSProfile.hookToConnection(connection);

      // profile-preferences is deliberately NOT pre-created in `before` — ensureStream
      // must create it on first write.
      await HDSProfile.set('preferredLocales', ['fr', 'en']);
      await HDSProfile.set('timezone', 'America/New_York');
      await HDSProfile.set('dateFormat', 'YYYY-MM-DD');
      await HDSProfile.set('unitSystem', 'imperial');

      await HDSProfile.reload();
      assert.deepStrictEqual(HDSProfile.get('preferredLocales'), ['fr', 'en']);
      assert.strictEqual(HDSProfile.get('timezone'), 'America/New_York');
      assert.strictEqual(HDSProfile.get('dateFormat'), 'YYYY-MM-DD');
      assert.strictEqual(HDSProfile.get('unitSystem'), 'imperial');
    });

    it('[HDSP-S7] stored preferences survive a re-hook (interop across apps)', async () => {
      // The point of 7.1b: a second app hooking the same account reads what the
      // account app wrote, rather than its own per-app copy.
      HDSProfile.unhook();
      assert.deepStrictEqual(HDSProfile.get('preferredLocales'), ['en']); // back to default
      await HDSProfile.hookToConnection(connection);
      assert.strictEqual(HDSProfile.get('dateFormat'), 'YYYY-MM-DD');
      assert.strictEqual(HDSProfile.get('unitSystem'), 'imperial');
    });

    it('[HDSP-S10] a root profile-preferences (created by a grant) is moved under profile on hook and read (B-2026-11-12-3)', async () => {
      const other = await createUser();
      const conn = new pryv.Connection(other.apiEndpoint);
      await conn.api([
        { method: 'streams.create', params: { id: 'profile-preferences', name: 'Account preferences (time zone, language, units)' } },
        { method: 'events.create', params: { streamIds: ['profile-preferences'], type: 'settings/timezone', content: 'Asia/Tokyo' } }
      ]);
      await HDSProfile.hookToConnection(conn);
      const streams = await conn.apiOne('streams.get', {}, 'streams');
      assert.strictEqual(streams.find((s) => s.id === 'profile-preferences'), undefined, 'no longer a root');
      const profile = streams.find((s) => s.id === 'profile');
      assert.ok(profile?.children?.some((c) => c.id === 'profile-preferences'), 'now under profile');
      assert.strictEqual(HDSProfile.get('timezone'), 'Asia/Tokyo');
    });

    it('[HDSP-S11] profile-preferences is created under its data-model name', async () => {
      const other = await createUser();
      const conn = new pryv.Connection(other.apiEndpoint);
      await HDSProfile.hookToConnection(conn);
      await HDSProfile.set('timezone', 'Europe/Paris');
      const streams = await conn.apiOne('streams.get', {}, 'streams');
      const pref = streams.find((s) => s.id === 'profile')?.children?.find((c) => c.id === 'profile-preferences');
      assert.strictEqual(pref?.name, 'Account preferences');
    });

    it('[HDSP-S5] getAll returns all set values', async () => {
      await HDSProfile.hookToConnection(connection);
      const all = HDSProfile.getAll();
      assert.strictEqual(all.displayName, 'Professor Smith');
      assert.strictEqual(all.name, 'John');
      assert.strictEqual(all.surname, 'Smith');
      assert.strictEqual(all.dateOfBirth, '1985-03-15');
      assert.strictEqual(all.sex, 'male');
      assert.strictEqual(all.country, 'Switzerland');
    });

    it('[HDSP-S8] set(key, null) deletes the event instead of storing null content (B-2026-10-28-10)', async () => {
      await HDSProfile.hookToConnection(connection);
      assert.strictEqual(HDSProfile.isStored('country'), true);

      await HDSProfile.set('country', null);
      assert.strictEqual(HDSProfile.get('country'), null);
      assert.strictEqual(HDSProfile.isStored('country'), false);
      const left = await connection.apiOne('events.get', { streams: [PROFILE_FIELDS.country.streamId], state: 'all', types: [PROFILE_FIELDS.country.eventType] }, 'events');
      assert.strictEqual(left.length, 0, 'no live or trashed event left');

      await HDSProfile.reload();
      assert.strictEqual(HDSProfile.get('country'), null);
      assert.strictEqual(HDSProfile.isStored('country'), false);

      // An account preference falls back to the same value a load gives it
      await HDSProfile.set('timezone', null);
      const cleared = HDSProfile.get('timezone');
      assert.strictEqual(HDSProfile.isStored('timezone'), false);
      await HDSProfile.reload();
      assert.strictEqual(HDSProfile.get('timezone'), cleared);

      // Clearing a field that was never stored is a no-op
      await HDSProfile.set('country', null);
      assert.strictEqual(HDSProfile.isStored('country'), false);
    });
  });

  describe('[HDSP-A] avatar', () => {
    it('[HDSP-A1] setAvatarFromFile throws when not hooked', async () => {
      const blob = new Blob(['test'], { type: 'image/png' });
      await assert.rejects(
        () => HDSProfile.setAvatarFromFile(blob, 'test.png'),
        /hookToConnection/
      );
    });

    it('[HDSP-A2] setAvatarFromDataUrl throws when not hooked', async () => {
      await assert.rejects(
        () => HDSProfile.setAvatarFromDataUrl('data:image/png;base64,abc'),
        /hookToConnection/
      );
    });

    it('[HDSP-A3] setAvatarFromDataUrl creates and reads back', async () => {
      await HDSProfile.hookToConnection(connection);
      assert.strictEqual(HDSProfile.get('avatar'), null);

      const dataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      await HDSProfile.setAvatarFromDataUrl(dataUrl);
      assert.strictEqual(HDSProfile.get('avatar'), dataUrl);
      assert.strictEqual(HDSProfile.getAvatarUrl(), dataUrl);

      // Verify persistence
      await HDSProfile.reload();
      assert.strictEqual(HDSProfile.get('avatar'), dataUrl);
    });

    it('[HDSP-A4] setAvatarFromDataUrl replaces existing', async () => {
      await HDSProfile.hookToConnection(connection);
      assert.ok(HDSProfile.get('avatar') !== null, 'Should have avatar from previous test');

      const newDataUrl = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
      await HDSProfile.setAvatarFromDataUrl(newDataUrl);
      assert.strictEqual(HDSProfile.get('avatar'), newDataUrl);

      await HDSProfile.reload();
      assert.strictEqual(HDSProfile.get('avatar'), newDataUrl);
    });

    it('[HDSP-A5] setAvatarFromFile creates event with attachment', async () => {
      await HDSProfile.hookToConnection(connection);

      // Create a small PNG blob (1x1 red pixel)
      const pngBytes = Uint8Array.from(atob(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg=='
      ), c => c.charCodeAt(0));
      const blob = new Blob([pngBytes], { type: 'image/png' });

      await HDSProfile.setAvatarFromFile(blob, 'red-pixel.png');

      const avatarUrl = HDSProfile.getAvatarUrl();
      assert.ok(avatarUrl, 'Should have avatar URL');
      assert.ok(avatarUrl.includes('/events/'), 'Should be an attachment URL');
      assert.ok(avatarUrl.includes('readToken='), 'Should contain readToken');

      // Verify persistence
      await HDSProfile.reload();
      const reloadedUrl = HDSProfile.getAvatarUrl();
      assert.ok(reloadedUrl, 'Should still have avatar after reload');
      assert.ok(reloadedUrl.includes('/events/'), 'Should still be attachment URL');
    });

    it('[HDSP-A6] setAvatarFromFile replaces previous avatar', async () => {
      await HDSProfile.hookToConnection(connection);
      const previousUrl = HDSProfile.getAvatarUrl();
      assert.ok(previousUrl, 'Should have avatar from previous test');

      const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4E, 0x47])], { type: 'image/png' });
      await HDSProfile.setAvatarFromFile(blob, 'new-avatar.png');

      const newUrl = HDSProfile.getAvatarUrl();
      assert.ok(newUrl, 'Should have new avatar URL');
      assert.ok(newUrl.includes('readToken='), 'Should contain readToken');
      assert.notStrictEqual(newUrl, previousUrl, 'URL should differ from previous');
    });

    it('[HDSP-A7] removeAvatar removes an attached avatar, and it stays removed after reload', async () => {
      await HDSProfile.hookToConnection(connection);
      assert.ok(HDSProfile.getAvatarUrl(), 'Should have the attached avatar from previous test');

      await HDSProfile.removeAvatar();
      assert.strictEqual(HDSProfile.getAvatarUrl(), null);
      assert.strictEqual(HDSProfile.get('avatar'), null);

      await HDSProfile.reload();
      assert.strictEqual(HDSProfile.getAvatarUrl(), null, 'Avatar must not come back after reload');
      assert.strictEqual(HDSProfile.isStored('avatar'), false);
    });

    it('[HDSP-A8] set(\'avatar\', null) removes the avatar too (B-2026-09-25-3)', async () => {
      await HDSProfile.hookToConnection(connection);
      const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4E, 0x47])], { type: 'image/png' });
      await HDSProfile.setAvatarFromFile(blob, 'again.png');
      assert.ok(HDSProfile.getAvatarUrl());

      await HDSProfile.set('avatar', null);
      await HDSProfile.reload();
      assert.strictEqual(HDSProfile.getAvatarUrl(), null, 'Avatar must not come back after reload');
    });

    it('[HDSP-A9] removeAvatar without an avatar is a no-op', async () => {
      await HDSProfile.hookToConnection(connection);
      await HDSProfile.removeAvatar();
      assert.strictEqual(HDSProfile.getAvatarUrl(), null);
    });
  });

  describe('[HDSP-R] reload', () => {
    it('[HDSP-R1] reload reflects server state', async () => {
      await HDSProfile.hookToConnection(connection);
      const before = HDSProfile.get('displayName');

      // Modify directly via API (bypassing HDSProfile)
      const events = await connection.apiOne('events.get', {
        streams: ['profile-display-name'],
        types: ['contact/display-name'],
        limit: 1
      }, 'events');
      assert.ok(events.length > 0, 'Should have displayName event');
      await connection.apiOne('events.update', {
        id: events[0].id,
        update: { content: 'Changed Externally' }
      }, 'event');

      // HDSProfile still has old value
      assert.strictEqual(HDSProfile.get('displayName'), before);

      // After reload, picks up the change
      await HDSProfile.reload();
      assert.strictEqual(HDSProfile.get('displayName'), 'Changed Externally');
    });
  });

  describe('[HDSP-X] readFromConnection', () => {
    let sharedConnection;

    before(async () => {
      // Create a shared access with profile read permission
      const access = await connection.apiOne('accesses.create', {
        name: 'profile-reader',
        type: 'shared',
        permissions: [{ streamId: 'profile', level: 'read' }]
      }, 'access');
      sharedConnection = new pryv.Connection(access.apiEndpoint);
    });

    it('[HDSP-X1] reads profile via shared connection', async () => {
      const profile = await HDSProfile.readFromConnection(sharedConnection);
      assert.strictEqual(profile.displayName, 'Changed Externally');
      assert.strictEqual(profile.name, 'John');
      assert.strictEqual(profile.surname, 'Smith');
      assert.strictEqual(profile.sex, 'male');
    });

    it('[HDSP-X2] reads avatar via shared connection', async () => {
      // Own setup: the avatar tests end with it removed ([HDSP-A7] to [HDSP-A9]).
      await HDSProfile.hookToConnection(connection);
      const blob = new Blob([new Uint8Array([0x89, 0x50, 0x4E, 0x47])], { type: 'image/png' });
      await HDSProfile.setAvatarFromFile(blob, 'shared.png');
      const profile = await HDSProfile.readFromConnection(sharedConnection);
      assert.ok(profile.avatar, 'Should have avatar URL');
      assert.ok(profile.avatar.includes('/events/'), 'Avatar should be an attachment URL');
      assert.ok(profile.avatar.includes('readToken='), 'Avatar URL should contain readToken');
    });

    it('[HDSP-X3] does not affect singleton state', async () => {
      HDSProfile.unhook();
      assert.strictEqual(HDSProfile.isHooked, false);

      const profile = await HDSProfile.readFromConnection(sharedConnection);
      assert.ok(profile.displayName, 'Should read profile');
      assert.strictEqual(HDSProfile.isHooked, false, 'Singleton should remain unhooked');
      assert.strictEqual(HDSProfile.get('displayName'), null, 'Singleton values should be unchanged');
    });

    it('[HDSP-X4] returns defaults when connection has no profile access', async () => {
      // Create a restricted access without any profile permission
      await connection.api([
        { method: 'streams.create', params: { id: 'unrelated-stream', name: 'Unrelated' } },
      ]);
      const restrictedAccess = await connection.apiOne('accesses.create', {
        name: 'no-profile',
        type: 'shared',
        permissions: [{ streamId: 'unrelated-stream', level: 'read' }]
      }, 'access');
      const restrictedConn = new pryv.Connection(restrictedAccess.apiEndpoint);

      const profile = await HDSProfile.readFromConnection(restrictedConn);
      assert.strictEqual(profile.displayName, null, 'Should not see displayName');
      assert.strictEqual(profile.name, null, 'Should not see name');
      assert.strictEqual(profile.surname, null, 'Should not see surname');
      assert.strictEqual(profile.avatar, null, 'Should not see avatar');
    });
  });
});
