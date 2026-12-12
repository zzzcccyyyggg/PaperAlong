#!/usr/bin/env bash
# Run from the project root after docker build. Never mount a user's real data.
set -euo pipefail
image=${1:?Usage: bash scripts/test-image.sh IMAGE}
container=$(docker run --detach --network none --read-only --volume /data \
  --env PAPERALONG_DATA_DIR=/data --health-interval 1s "$image")
trap 'docker rm --force --volumes "$container" >/dev/null' EXIT

for _ in {1..20}; do
  status=$(docker inspect --format '{{.State.Health.Status}}' "$container")
  if [[ "$status" == healthy ]]; then break; fi
  sleep 1
done
if [[ "$status" != healthy ]]; then
  docker logs "$container"
  exit 1
fi

version=$(node scripts/release.mjs --check)
protocol=$(node --input-type=module -e "import {compatibility} from './scripts/release.mjs'; console.log(compatibility.hostProtocol)")
docker exec -i --env "VERSION=$version" --env "PROTOCOL=$protocol" "$container" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { accessSync, constants, existsSync } from 'node:fs';

assert.equal(process.getuid(), 1000);
accessSync('/data', constants.W_OK);
for (const path of ['.env', '.git', 'node_modules', 'src']) assert.ok(!existsSync(path));
const origin = 'http://127.0.0.1:4173';
const health = await fetch(origin + '/api/health').then(r => r.json());
assert.equal(health.ok, true);
assert.equal(health.mode, 'standalone');
assert.equal(health.version, process.env.VERSION);
assert.equal(health.protocol, Number(process.env.PROTOCOL));
assert.equal((await fetch(origin + '/')).status, 200);
assert.equal((await fetch(origin + '/THIRD_PARTY_NOTICES.txt')).status, 200);
JS
