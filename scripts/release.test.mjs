import assert from 'node:assert/strict';
import test from 'node:test';
import { checkVersion, manifest } from './release.mjs';

const pkg = { version: '1.2.3' };
const lock = { ...pkg, packages: { '': pkg } };
const release = {
  repository: 'owner/PaperAlong',
  revision: 'a'.repeat(40),
  tag: 'v1.2.3',
  digest: 'sha256:' + 'b'.repeat(64),
};

test('a stable version must agree with the tag and both lockfile fields', () => {
  assert.equal(checkVersion(pkg, lock), pkg.version);
  for (const tag of ['v1.2.4', '1.2.3', 'v1.2.3-rc.1', 'v1.2.3+build', 'v1.2.3\n'])
    assert.throws(() => checkVersion(pkg, lock, tag));
  for (const version of ['01.2.3', '1.2', '1.2.3-rc.1', '1.2.3+build']) {
    const bad = { version };
    assert.throws(() => checkVersion(bad, { version, packages: { '': bad } }, 'v' + version));
  }
  assert.throws(() => checkVersion(pkg, { ...lock, version: '1.2.2' }));
  assert.throws(() => checkVersion(pkg, { ...lock, packages: { '': { version: '1.2.2' } } }));
});

test('the manifest identifies an immutable image, its source and compatible formats', () => {
  const result = manifest(release, pkg, lock);
  assert.equal(result.image.reference, 'ghcr.io/owner/paperalong@' + release.digest);
  assert.equal(result.revision, release.revision);
  assert.equal(result.version, pkg.version);
  assert.equal(result.tag, release.tag);
  assert.equal(result.compatibility.hostProtocol, 1);
  assert.equal(result.compatibility.storageSchema, 2);
  assert.deepEqual(result.compatibility.workspace, { read: [1, 2, 3, 4], write: [2, 3, 4] });
  for (const invalid of [
    { repository: 'owner/PaperAlong:latest' },
    { tag: undefined },
    { tag: 'v9.9.9' },
    { revision: 'abc1234' },
    { digest: 'latest' },
    { digest: release.digest.slice(0, -1) },
  ])
    assert.throws(() => manifest({ ...release, ...invalid }, pkg, lock));
});
