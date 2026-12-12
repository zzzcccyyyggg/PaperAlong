import { readFileSync } from 'node:fs';
import { HOST_PROTOCOL } from '../server/platform.mjs';

// Review these fields when changing the bridge, SQLite schema or .paperalong files.
export const compatibility = {
  hostProtocol: HOST_PROTOCOL,
  storageSchema: 2,
  workspace: { read: [1, 2, 3, 4], write: [2, 3, 4] },
};

export function checkVersion(pkg, lock, tag) {
  const version = pkg.version;
  if (typeof version !== 'string' || !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/u.test(version))
    throw Error('Expected a stable X.Y.Z version');
  if (lock.version !== version || lock.packages[''].version !== version)
    throw Error('Package and lockfile versions differ');
  if (tag !== undefined && tag !== 'v' + version) throw Error('Tag and package version differ');
  return version;
}

export function manifest({ repository, revision, tag, digest }, pkg, lock) {
  if (!tag || !/^[a-zA-Z\d_.-]+\/[a-zA-Z\d_.-]+$/u.test(repository))
    throw Error('Expected a tagged GitHub repository');
  if (!/^[a-f\d]{40}$/u.test(revision)) throw Error('Expected a full commit SHA');
  if (!/^sha256:[a-f\d]{64}$/u.test(digest)) throw Error('Expected an image digest');
  const name = 'ghcr.io/' + repository.toLowerCase();
  return {
    schema: 1,
    version: checkVersion(pkg, lock, tag),
    tag,
    repository,
    revision,
    image: { name, digest, reference: name + '@' + digest, platform: 'linux/amd64' },
    compatibility,
  };
}

if (import.meta.main) {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'));
  const tag = process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME : undefined;
  const [, , command, digest] = process.argv;
  if (command === '--check') console.log(checkVersion(pkg, lock, tag));
  else if (command === '--manifest') {
    const repository = process.env.GITHUB_REPOSITORY;
    const revision = process.env.GITHUB_SHA;
    console.log(JSON.stringify(manifest({ repository, revision, tag, digest }, pkg, lock), null, 2));
  } else throw Error('Usage: node scripts/release.mjs --check | --manifest sha256:…');
}
