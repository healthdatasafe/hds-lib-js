import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { assert } from './test-utils/deps-node.js';
import { worktreeMainRoot } from './test-utils/pryvService.js';

/**
 * B-2026-12-14-33: a `git worktree add` checkout has no copy of the gitignored `.hds-test-demo`; the dev-API suites
 * there take the opt-in of the clone's main checkout instead of failing their "before all" hook.
 */
describe('[DOPT] demo opt-in in a git worktree', () => {
  let tmp;
  before(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hds-dopt-')); });
  after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

  it('[DOPT1] a worktree resolves to its main checkout, absolute or relative gitdir', () => {
    const main = path.join(tmp, 'main');
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'wt1'), { recursive: true });
    const wt = path.join(tmp, 'wt1');
    fs.mkdirSync(wt);
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'wt1')}\n`);
    assert.strictEqual(worktreeMainRoot(fs, path, wt), main);
    fs.writeFileSync(path.join(wt, '.git'), 'gitdir: ../main/.git/worktrees/wt1\n');
    assert.strictEqual(worktreeMainRoot(fs, path, wt), main);
  });

  it('[DOPT2] a main checkout, a submodule or no git: none', () => {
    const main = path.join(tmp, 'plain');
    fs.mkdirSync(path.join(main, '.git'), { recursive: true });
    assert.strictEqual(worktreeMainRoot(fs, path, main), null);
    const sub = path.join(tmp, 'sub');
    fs.mkdirSync(sub);
    fs.writeFileSync(path.join(sub, '.git'), 'gitdir: ../plain/.git/modules/sub\n');
    assert.strictEqual(worktreeMainRoot(fs, path, sub), null);
    assert.strictEqual(worktreeMainRoot(fs, path, path.join(tmp, 'none')), null);
  });
});
