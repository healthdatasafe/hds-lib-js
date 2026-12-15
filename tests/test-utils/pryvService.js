import './debug.js';
import HDSLib from '../../ts/index.ts';
import ShortUniqueId from 'short-unique-id';
import config from './config.js';
import { setServiceInfoURL } from '../../ts/settings.ts';

const { pryv, HDSService } = HDSLib;
const passwordGenerator = new ShortUniqueId({ dictionary: 'alphanum', length: 12 });

export {
  init,
  userExists,
  createUser,
  createUserAndPermissions,
  createUserPermissions,
  service,
  pryv,
  config
};

/**
 * @type {HDSService}
 */
let serviceSingleton;

/**
 * @type {ServiceInfo}
 */
let infosSingleton;

/**
 * Get current HDSService
 * @returns {HDSService}
 */
function service () {
  if (serviceSingleton == null) throw new Error('Init pryvService first');
  return serviceSingleton;
}

/**
 * Initialize HDSservice from config and creates a singleton
 * accessible via service()
 * @returns {HDSService}
 */
async function init () {
  if (infosSingleton) return infosSingleton;
  if (!config.appId) throw new Error('Cannot find appId in config');
  if (!config.serviceInfoURL) throw new Error('Cannot find serviceInfoURL in config');
  setServiceInfoURL(config.serviceInfoURL);
  serviceSingleton = new HDSService(config.serviceInfoURL);
  // a GET, safe to repeat: retry when the network blips (B-2026-11-28-16, the [HDSP] before hook failed once that way)
  for (let attempt = 0; ; attempt++) {
    try {
      infosSingleton = await serviceSingleton.info();
      return infosSingleton;
    } catch (e) {
      if (attempt >= 2) throw e;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
}

/**
 * @typedef {Object} CreateUserResult
 * @property {string} apiEndpoint - a personal ApiEnpoint
 * @property {string} username - The username
 * @property {string} password - The password
 */

/**
 * Create a user on Pryv.io
 * @param {string} userId - desireg UserId for Prvy.io
 * @param {string} password
 * @param {string} email
 * @returns {CreateUserResult}
 */
async function createUser (username, password, email) {
  // demo drops a connection now and then ("fetch failed: other side closed", B-2026-11-02-25): retry on a network
  // error only, with a new username unless one was asked for (the dropped request may have created the first one)
  for (let attempt = 0; ; attempt++) {
    try {
      return await createUserOnce(username, password, email);
    } catch (e) {
      if (attempt >= 2 || !(e.cause instanceof TypeError)) throw e;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
}

/**
 * The suite registers throwaway accounts on demo.datasafe.dev. Outside clones of this public repo ran it there by the
 * hundreds (B-2026-11-28-1), so creating an account needs an opt-in: HDS_TEST_DEMO=1, or a `.hds-test-demo` file at the
 * repo root (gitignored, created by `scripts/setup.sh`). CI sets the variable. The browser suite is run by hand.
 */
function assertDemoOptIn () {
  const proc = globalThis.process;
  if (proc?.versions?.node == null) return;
  if (proc.env.HDS_TEST_DEMO === '1') return;
  // mocha runs from the repo root; a `new URL(…, import.meta.url)` here would make webpack bundle the file
  const fs = proc.getBuiltinModule('node:fs');
  const path = proc.getBuiltinModule('node:path');
  if (fs.existsSync(proc.cwd() + '/.hds-test-demo')) return;
  const main = worktreeMainRoot(fs, path, proc.cwd());
  if (main != null && fs.existsSync(main + '/.hds-test-demo')) return;
  throw new Error('These tests create accounts on demo.datasafe.dev, the Health Data Safe test platform. ' +
    'To run them, set HDS_TEST_DEMO=1 or create an empty .hds-test-demo file at the repo root (scripts/setup.sh does).');
}

/**
 * A `git worktree add` checkout has no copy of the gitignored `.hds-test-demo`: the clone's opt-in is its main checkout's
 * (B-2026-12-14-33: every dev-API suite failed its "before all" hook in a worktree, and was taken for a flaky test).
 * Its `.git` is a file, `gitdir: <main>/.git/worktrees/<name>`; null for a main checkout or anything else.
 * @returns {string|null}
 */
export function worktreeMainRoot (fs, path, dir) {
  try {
    if (!fs.statSync(dir + '/.git').isFile()) return null;
    const gitdir = fs.readFileSync(dir + '/.git', 'utf8').match(/^gitdir: (.+)$/m)?.[1].trim();
    const m = gitdir == null ? null : path.resolve(dir, gitdir).match(/^(.+)[/\\]\.git[/\\]worktrees[/\\][^/\\]+$/);
    return m?.[1] ?? null;
  } catch {
    return null;
  }
}

async function createUserOnce (username, password, email) {
  assertDemoOptIn();
  const host = await getHost();
  password = password || passwordGenerator.rnd();
  username = username || getNewUserId('u');
  email = email || username + '@hds.bogus';
  try {
    // create user
    const res = await fetch(host + 'users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        appId: config.appId,
        username,
        password,
        email,
        invitationtoken: 'enjoy',
        languageCode: 'en',
        referer: 'none'
      })
    });
    const body = await res.json();
    if (body.apiEndpoint == null) throw new Error('Cannot find apiEndpoint in response');
    return { apiEndpoint: body.apiEndpoint, username: body.username, password };
  } catch (e) {
    throw new Error('Failed creating user ' + host + 'users', { cause: e });
  }
}

/**
 * Create userAccountAndPermission
 * @param {string} username
 * @param {Object} permissions - permission set (as per pryv api) - Add name if they might not exist
 * @param {Array<Stream creation>} initialStreams - to be created
 * @param {string} [appName] - default: from config
 * @param {string} [password] - if not provided will be 'pass{usernam}'
 * @param {string} [email] - if not provided will be '{usernam}@hds.bogus'
 * @returns {Object} username, personalApiEndpoint, appId, appApiEndpoint
 */
async function createUserAndPermissions (username, permissions, initialStreams, appName, password, email) {
  const newUser = await createUser(username, password, email);
  const result = await createUserPermissions(newUser, permissions, initialStreams, appName);
  result.appId = config.appId;
  return result;
}

async function createUserPermissions (user, permissions, initialStreams = [], appName) {
  const personalConnection = new pryv.Connection(user.apiEndpoint || user.personalApiEndpoint);
  // -- make sure requested streams exists
  const createStreams = initialStreams.map(s => ({
    method: 'streams.create',
    params: {
      id: s.id,
      name: s.name,
      parentId: s.parentId || null
    }
  }));
  // -- create access
  const accessRequest = {
    method: 'accesses.create',
    params: {
      type: 'app',
      name: appName,
      permissions: await maskExplicitGrantOnly(permissions)
    }
  };
  const apiCalls = [...createStreams, accessRequest];
  const res = await personalConnection.api(apiCalls);
  const accessRequestResult = res.pop();
  if (accessRequestResult.error) throw new Error(accessRequestResult.error.message);
  const appApiEndpoint = accessRequestResult.access?.apiEndpoint;
  const result = {
    username: user.username,
    personalApiEndpoint: user.apiEndpoint,
    appApiEndpoint
  };

  return result;
}

/**
 * A `*` grant gets a `{ <root>, none }` mask for every `explicitGrantOnly` root of the model it does not name
 * (itself or through a child), as app-web-user-account does at consent: test accesses stay as narrow as real ones.
 * A test that needs a marked root names it. No `defaultName`, so the core does not create the stream.
 * @param {Array<Object>} permissions
 * @returns {Promise<Array<Object>>}
 */
async function maskExplicitGrantOnly (permissions) {
  if (!permissions.some(p => p.streamId === '*' && p.level !== 'none')) return permissions;
  await init();
  const model = await HDSLib.initHDSModel();
  const above = (id) => [id, ...(model.streams.getParentsIds(id, false) ?? [])];
  const named = new Set(permissions.filter(p => p.streamId !== '*').flatMap(p => above(p.streamId)));
  const masks = model.streams.explicitGrantOnlyRootIds().filter(id => !named.has(id)).map(streamId => ({ streamId, level: 'none' }));
  return [...permissions, ...masks];
}

/**
 * Utility to check if a user exists on a Pryv pltafom
 * @param {string} userId
 * @returns {boolean}
 */
async function userExists (userId) {
  await init();
  const userExistsRes = await fetch(infosSingleton.register + userId + '/check_username');
  const userExistsBody = await userExistsRes.json();
  if (typeof userExistsBody.reserved === 'undefined') throw Error('Pryv invalid user exists response ' + JSON.stringify(userExistsBody));
  return userExistsBody.reserved;
}

/**
 * Not really usefull for Open-Pryv.io kept if entreprise version becoms availble
 * @returns {string} first available hosting
 */
async function getHost () {
  await init();
  // get available hosting
  const hostingsRes = await fetch(infosSingleton.register + 'hostings', {
    headers: { Accept: 'application/json' }
  });
  const hostings = await hostingsRes.json();
  let hostingCandidate = null;
  findOneHostingKey(hostings, 'N');
  function findOneHostingKey (o, parentKey) {
    for (const key of Object.keys(o)) {
      if (parentKey === 'hostings') {
        const hosting = o[key];
        if (hosting.available) {
          hostingCandidate = hosting;
        }
        return;
      }
      if (typeof o[key] !== 'string') {
        findOneHostingKey(o[key], key);
      }
    }
  }
  if (hostingCandidate == null) throw Error('Cannot find hosting in: ' + JSON.stringify(hostings));
  return hostingCandidate.availableCore;
}

const userIdGenerator = new ShortUniqueId({ dictionary: 'alphanum_lower', length: 7 });
function getNewUserId (startWith = 'x') {
  const id = startWith + userIdGenerator.rnd();
  return id;
}
