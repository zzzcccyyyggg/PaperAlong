import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { closeSync, mkdirSync, openSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';

import { HOST_PROTOCOL, Problem, hostedSessions, platformConfig } from './platform.mjs';

const { version } = createRequire(import.meta.url)('../package.json');
const MiB = 1024 * 1024;
const maxWorkspace = 28 * MiB + 4096;
const lifetime = 30 * 24 * 3600;
const checkpointInterval = 10 * 60 * 1000;
const derive = promisify(scrypt);
const digest = (value) => createHash('sha256').update(value).digest();

function reply(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

const invalid = () => new Problem(400, '请检查请求内容。');
const missing = () => new Problem(404, '未找到项目或版本。');
const expired = () => new Problem(401, '请重新登录原账号后再试。');

function sameOrigin(req, origin) {
  const h = req.headers;
  if (h['sec-fetch-site'] && !['same-origin', 'none'].includes(h['sec-fetch-site'])) return false;
  if (req.method !== 'GET' && h['x-paperalong'] !== '1') return false;
  if (!h.origin) return true;
  if (origin) return h.origin === origin;
  const protocol = h['x-forwarded-proto'] === 'https' ? 'https' : 'http';
  return h.origin === protocol + '://' + (h['x-forwarded-host'] || h.host);
}

async function read(req, binary = false) {
  const type = binary ? 'application/octet-stream' : 'application/json';
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== type) throw invalid();
  const limit = binary ? maxWorkspace : 4096;
  const oversized = () => new Problem(413, binary ? '工作稿超过 28 MB。' : '请求内容过长。');
  if (Number(req.headers['content-length']) > limit) throw oversized();
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw oversized();
    chunks.push(chunk);
  }
  if (!size) throw invalid();
  const body = Buffer.concat(chunks, size);
  if (binary) return body;
  try {
    const obj = JSON.parse(body.toString('utf8'));
    if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
  } catch {
    // Never echo request content, including credentials, back in errors.
  }
  throw invalid();
}

function nameOf(value) {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > 100 ||
    /[\x00-\x1f\x7f]/u.test(value)
  )
    throw new Problem(400, '项目名称须为 1 到 100 个字符。');
  return value.trim();
}

// Optional display metadata only. Never use it to enforce quotas or decide
// whether the caller has access to a project, and never store the raw header.
function summaryOf(value) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length > 256 || /[^\x20-\x7e]/u.test(value)) throw invalid();
  let summary;
  try {
    summary = JSON.parse(value);
  } catch {
    throw invalid();
  }
  const counts = ['words', 'drafts', 'notes', 'references', 'pending'];
  if (
    !['docx', 'tex'].includes(summary?.format) ||
    Object.keys(summary).length !== counts.length + 1 ||
    counts.some(
      (key) => !Number.isSafeInteger(summary[key]) || summary[key] < 0 || summary[key] > 0x7fffffff,
    )
  )
    throw invalid();
  return JSON.stringify(summary);
}

function versionInfo({ summary, ...row }) {
  return summary === null ? row : { ...row, summary: JSON.parse(summary) };
}

function decode(value) {
  try {
    return decodeURIComponent(value ?? '');
  } catch {
    throw invalid();
  }
}

// A saved .paperalong is a stored ZIP with workspace.json then source.*.
// Split around the original bytes to avoid charging for an unchanged paper
// on every autosave. Never expand or interpret archive contents on the server.
// Unknown layouts are stored verbatim. Every split concatenates losslessly.
function sourceRange(body, total = body.length) {
  let offset = 0;
  for (let i = 0; i < 2; i++) {
    if (offset + 30 > body.length || body.readUInt32LE(offset) !== 0x04034b50) break;
    if (body.readUInt16LE(offset + 8) !== 0) break;
    const nameEnd = offset + 30 + body.readUInt16LE(offset + 26);
    const name = body.toString('utf8', offset + 30, nameEnd);
    if (i ? !/^source\.(docx|tex)$/u.test(name) : name !== 'workspace.json') break;
    const start = nameEnd + body.readUInt16LE(offset + 28);
    const end = start + body.readUInt32LE(offset + 18);
    if (start >= body.length || end >= total || end === start) break;
    if (i) return { start, end };
    offset = end;
  }
}

function database(directory) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const folder = realpathSync(directory);
  const app = realpathSync(new URL('..', import.meta.url));
  if (folder === app || folder.startsWith(app + sep))
    throw Error('请将 PAPERALONG_DATA_DIR 放到应用目录之外。');
  const path = join(folder, 'paperalong.sqlite');
  closeSync(openSync(path, 'a', 0o600));
  const db = new DatabaseSync(path);
  // Add a side table so existing 0.5 versions, project lists and saves keep
  // working. Old rows have no statistics until a new client saves the project.
  db.exec(`
    PRAGMA foreign_keys=ON;
    PRAGMA secure_delete=ON;
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS accounts (
      username TEXT PRIMARY KEY, salt BLOB NOT NULL, verifier BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token BLOB PRIMARY KEY, username TEXT NOT NULL REFERENCES accounts(username), expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES accounts(username), name TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS owner ON projects(username);
    CREATE TABLE IF NOT EXISTS chunks (
      project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      hash BLOB NOT NULL, bytes BLOB NOT NULL, PRIMARY KEY(project, hash)
    );
    CREATE TABLE IF NOT EXISTS versions (
      project TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, updated INTEGER NOT NULL, size INTEGER NOT NULL, pinned INTEGER NOT NULL,
      first BLOB NOT NULL, middle BLOB, last BLOB, PRIMARY KEY(project, revision)
    );
    CREATE TABLE IF NOT EXISTS summaries (
      project TEXT NOT NULL, revision INTEGER NOT NULL, summary TEXT NOT NULL,
      PRIMARY KEY(project, revision),
      FOREIGN KEY(project, revision) REFERENCES versions(project, revision) ON DELETE CASCADE
    );
    CREATE VIEW IF NOT EXISTS latest AS
      SELECT p.username, p.id, p.name, v.revision, v.updated, v.size FROM projects p
      JOIN versions v ON v.project = p.id
      WHERE v.revision = (SELECT MAX(revision) FROM versions WHERE project = p.id);
  `);
  return db;
}

function projectStore(db, quota) {
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const info = `SELECT l.id, l.name, l.revision, l.updated, l.size, s.summary FROM latest l
    LEFT JOIN summaries s ON s.project = l.id AND s.revision = l.revision WHERE l.username = ?`;
  function user(username) {
    const { used } = get(
      'SELECT COALESCE(SUM(length(bytes)), 0) used FROM chunks JOIN projects ON project = id WHERE username = ?',
      username,
    );
    return { username, used, quota };
  }
  function lookup(username, id) {
    const project = get(info + ' AND id = ?', username, id);
    if (!project) throw missing();
    return versionInfo(project);
  }
  function storeParts(id, expected, bytes, copySource) {
    function put(chunk) {
      const hash = digest(chunk);
      run('INSERT OR IGNORE INTO chunks VALUES (?,?,?)', id, hash, chunk);
      return hash;
    }
    if (copySource === undefined) {
      const range = sourceRange(bytes);
      if (!range) return [bytes.length, put(bytes), null, null];
      return [
        bytes.length,
        put(bytes.subarray(0, range.start)),
        put(bytes.subarray(range.start, range.end)),
        put(bytes.subarray(range.end)),
      ];
    }
    // A compact save can reference only the entire unchanged original file of
    // the exact revision just checked. Never trust a client-supplied chunk key.
    if (!/^\d{1,9},\d{1,9},\d{1,9}$/u.test(copySource)) throw invalid();
    const [from, length, to] = copySource.split(',').map(Number);
    const total = bytes.length + length;
    if (total > maxWorkspace) throw new Problem(413, '工作稿超过 28 MB。');
    const range = sourceRange(bytes, total);
    if (!range || to !== range.start || to >= bytes.length || to + length !== range.end) throw invalid();
    const prior = get(
      `SELECT v.middle, length(h.bytes) pos, length(m.bytes) len FROM versions v
       JOIN chunks h ON h.project = v.project AND h.hash = v.first
       JOIN chunks m ON m.project = v.project AND m.hash = v.middle
       WHERE v.project = ? AND v.revision = ?`,
      id,
      expected,
    );
    if (!prior || prior.pos !== from || prior.len !== length) throw invalid();
    return [total, put(bytes.subarray(0, to)), prior.middle, put(bytes.subarray(to))];
  }
  function mutate(username, id, expected, { name, bytes, checkpoint, remove, copySource, summary }) {
    // Check ownership, compare the revision, store data, prune versions and
    // account for quota in a single write transaction, with no async gaps.
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!id) {
        if (get('SELECT count(*) n FROM projects WHERE username = ?', username).n >= 500)
          throw new Problem(413, '每个账号最多保存 500 个项目。');
        id = randomUUID();
        run('INSERT INTO projects VALUES (?,?,?)', id, username, name);
        expected = 0;
      } else {
        const current = lookup(username, id);
        if (current.revision !== expected)
          throw new Problem(409, '项目在另一处有更新。请另存当前工作稿或打开最新版本。');
        if (remove) {
          run('DELETE FROM projects WHERE id = ?', id);
          const account = user(username);
          db.exec('COMMIT');
          return { user: account };
        }
        if (name) {
          run('UPDATE projects SET name = ? WHERE id = ?', name, id);
          if (current.summary) summary = JSON.stringify(current.summary);
        }
      }

      const now = Date.now();
      const latestPin = get(
        'SELECT MAX(updated) time FROM versions WHERE project = ? AND pinned = 1',
        id,
      ).time;
      const pinned = Number(checkpoint || !latestPin || now - latestPin >= checkpointInterval);
      if (checkpoint && expected)
        run('UPDATE versions SET pinned = 1 WHERE project = ? AND revision = ?', id, expected);
      if (bytes) {
        const [size, head, source, tail] = storeParts(id, expected, bytes, copySource);
        run(
          'INSERT INTO versions VALUES (?,?,?,?,?,?,?,?)',
          id,
          expected + 1,
          now,
          size,
          pinned,
          head,
          source,
          tail,
        );
      } else {
        // Renames also advance the revision, reusing the exact same chunks.
        run(
          `INSERT INTO versions SELECT project, revision + 1, ?, size, ?, first, middle, last
           FROM versions WHERE project = ? AND revision = ?`,
          now,
          pinned,
          id,
          expected,
        );
      }
      if (summary) run('INSERT INTO summaries VALUES (?,?,?)', id, expected + 1, summary);
      // Keep the last autosave as well as pins, with at most 20 older versions.
      run('DELETE FROM versions WHERE project = ? AND pinned = 0 AND revision < ?', id, expected);
      run(
        `DELETE FROM versions WHERE project = ? AND revision IN
          (SELECT revision FROM versions WHERE project = ? ORDER BY revision DESC LIMIT -1 OFFSET 21)`,
        id,
        id,
      );
      run(
        `DELETE FROM chunks WHERE project = ? AND NOT EXISTS
          (SELECT 1 FROM versions v WHERE v.project = chunks.project AND chunks.hash IN (v.first, v.middle, v.last))`,
        id,
      );
      const account = user(username);
      if (account.used > quota)
        throw new Problem(413, '个人空间不足。请先导出工作稿并清理不再需要的项目。');
      const project = lookup(username, id);
      db.exec('COMMIT');
      return { project, user: account };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  return {
    user,
    mutate,
    index(username) {
      return {
        projects: all(info + ' ORDER BY updated DESC, id', username).map(versionInfo),
        user: user(username),
      };
    },
    versions(username, id) {
      lookup(username, id);
      return {
        versions: all(
          `SELECT revision, updated, size, summary FROM versions LEFT JOIN summaries USING(project, revision)
           WHERE project = ? ORDER BY revision DESC`,
          id,
        ).map(versionInfo),
      };
    },
    load(username, id, revision) {
      const current = lookup(username, id);
      revision ??= current.revision;
      const row = get('SELECT * FROM versions WHERE project = ? AND revision = ?', id, revision);
      if (!row) throw missing();
      const pieces = [row.first, row.middle, row.last]
        .filter(Boolean)
        .map((hash) => get('SELECT bytes FROM chunks WHERE project = ? AND hash = ?', id, hash).bytes);
      return { revision, body: Buffer.concat(pieces) };
    },
  };
}

function sessions(db, invite, origin) {
  let hashing = 0;
  const failures = new Map();
  const period = 60_000;

  function token(req) {
    const cookie = /(?:^|;\s*)pa_session=([a-zA-Z0-9_-]{43})(?:;|$)/u.exec(req.headers.cookie ?? '');
    if (cookie) return digest(cookie[1]);
  }

  function current(req) {
    const key = token(req);
    if (!key) return;
    return db
      .prepare('SELECT username FROM sessions WHERE token = ? AND expires > ?')
      .get(key, Date.now())?.username;
  }

  function setCookie(req, res, value) {
    let cookie =
      'pa_session=' +
      value +
      '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' +
      (value ? lifetime : 0);
    if (origin ? origin.startsWith('https:') : req.headers['x-forwarded-proto'] === 'https')
      cookie += '; Secure';
    res.setHeader('Set-Cookie', cookie);
  }

  function end(req, res) {
    const key = token(req);
    if (key) db.prepare('DELETE FROM sessions WHERE token = ?').run(key);
    setCookie(req, res, '');
  }

  async function begin(req, res, register) {
    const data = await read(req);
    const username =
      typeof data.username === 'string' ? data.username.trim().toLowerCase().normalize() : '';
    const password = data.password;
    if (username.length < 2 || username.length > 40 || !/^[\p{L}\p{N}._@-]+$/u.test(username))
      throw new Problem(400, '用户名须为 2 到 40 个字符，可用中英文字母、数字和 . _ @ -。');
    if (
      typeof password !== 'string' ||
      !password.trim() ||
      password.length < 10 ||
      password.length > 128
    )
      throw new Problem(400, '密码须为 10 到 128 个字符。');

    // Bound work before queuing memory-intensive password checks. Count by
    // login instead of trusting client-supplied IP headers behind a proxy.
    const now = Date.now();
    for (const [key, item] of failures) if (item.until <= now) failures.delete(key);
    const attempt = register ? 'invite' : 'login/' + username;
    const record = failures.get(attempt) ?? { until: now + period, count: 0 };
    if (hashing >= 3 || record.count >= 10 || failures.size >= 500)
      throw new Problem(429, '尝试过于频繁，请稍后再试。');
    record.count++;
    failures.set(attempt, record);
    if (
      register &&
      (!invite ||
        typeof data.invite !== 'string' ||
        !timingSafeEqual(digest(invite), digest(data.invite)))
    )
      throw new Problem(403, '邀请码无效或暂未开放注册。');
    const existing = db.prepare('SELECT salt, verifier FROM accounts WHERE username = ?').get(username);
    const salt = existing?.salt ?? randomBytes(16);
    hashing++;
    let hash;
    try {
      hash = await derive(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * MiB });
    } finally {
      hashing--;
    }
    if (register) {
      if (!db.prepare('INSERT OR IGNORE INTO accounts VALUES (?,?,?)').run(username, salt, hash).changes)
        throw new Problem(409, '该用户名已被使用。');
    } else if (!existing || !timingSafeEqual(hash, existing.verifier)) {
      throw new Problem(401, '用户名或密码不正确。');
    }
    failures.delete(attempt);
    end(req, res);
    const secret = randomBytes(32).toString('base64url');
    db.prepare('DELETE FROM sessions WHERE expires <= ?').run(now);
    db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(
      digest(secret),
      username,
      now + lifetime * 1000,
    );
    setCookie(req, res, secret);
    return username;
  }

  function requireUser(req) {
    const name = current(req);
    const expected = req.headers['x-paperalong-user'];
    if (!name || (expected !== undefined && name !== decode(expected))) throw expired();
    return name;
  }
  return { begin, end, current, requireUser };
}

export function makeProjectApi(api, env = process.env) {
  const { mode, site, origin, logo, host } = platformConfig(env);
  const directory = env.PAPERALONG_DATA_DIR?.trim();
  const invite = env.PAPERALONG_INVITE?.trim();
  const registration = !!directory && !!invite;
  let db, projects, auth;
  if (directory) {
    const mb = Number(env.PAPERALONG_QUOTA_MB || 256);
    if (!Number.isInteger(mb) || mb < 1 || mb > 4096)
      throw Error('PAPERALONG_QUOTA_MB 须为 1 到 4096 的整数。');
    if (invite?.length > 256) throw Error('PAPERALONG_INVITE 最多 256 个字符。');
    db = database(directory);
    projects = projectStore(db, mb * MiB);
    auth = host ? hostedSessions(db, host) : sessions(db, invite, origin);
  }

  const space = (profile) => (profile?.quotaMB ? projectStore(db, profile.quotaMB * MiB) : projects);
  let uploads = 0;
  async function route(req, res) {
    const { method, url } = req;
    const account = (username, profile) => ({
      enabled: !!directory,
      user: username
        ? { ...space(profile).user(username), ...(profile && { displayName: profile.displayName }) }
        : null,
      registration,
      ...(site && { site }),
      ...(host && { version, model: profile?.model ?? null }),
    });
    res.setHeader('Cache-Control', 'no-store');
    if (method === 'GET') {
      if (url === '/api/health')
        return reply(res, 200, { ok: true, version, protocol: HOST_PROTOCOL, mode });
      if (url === '/api/logo' && logo) {
        res.writeHead(200, { 'Content-Type': logo.type, 'X-Content-Type-Options': 'nosniff' });
        return res.end(logo.bytes);
      }
      if (host && url === '/api/auth/start') return auth.start(req, res);
      if (host && url.startsWith('/api/auth/callback?')) return auth.finish(req, res);
    }
    if ((directory || origin) && !sameOrigin(req, origin))
      throw new Problem(403, '请从工作台中发送请求。');
    if (url === '/api/account' && method === 'GET') {
      const user = await auth?.current(req);
      return reply(res, 200, host ? account(user?.username, user) : account(user));
    }
    if (!directory || url === '/api/status') return api(req, res);
    if (method === 'POST') {
      if (url === '/api/register' || url === '/api/login') {
        if (host) throw missing();
        const username = await auth.begin(req, res, url === '/api/register');
        return reply(res, 200, account(username));
      }
      if (url === '/api/logout') {
        await read(req);
        if (!host && auth.current(req)) auth.requireUser(req);
        await auth.end(req, res);
        return reply(res, 200, account());
      }
    }
    if (url === '/api/assist' || url === '/api/research') {
      if (!host) auth.requireUser(req);
      return api(req, res, host ? auth.complete : undefined);
    }
    const user = await auth.requireUser(req);
    const username = host ? user.username : user;
    function present(result) {
      if (host && result.user) result.user.displayName = user.displayName;
      return result;
    }
    const path = /^\/api\/projects(?:\/([a-f0-9-]{36})(?:\/(versions)(?:\/([1-9]\d{0,14}))?)?)?$/u.exec(
      url,
    );
    if (!path) throw missing();
    const [, id, versions, revision] = path;
    if (method === 'GET') {
      if (!id) return reply(res, 200, present(space(user).index(username)));
      if (versions && !revision) return reply(res, 200, projects.versions(username, id));
      const result = projects.load(username, id, revision ? Number(revision) : undefined);
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'X-Project-Revision': String(result.revision),
      });
      return res.end(result.body);
    }
    if (versions) throw missing();
    if ((method === 'POST' && !id) || (method === 'PUT' && id)) {
      if (uploads >= 4) throw new Problem(429, '保存请求较多，请稍后再试。');
      const name = id ? undefined : nameOf(decode(req.headers['x-project-name']));
      const summary = summaryOf(req.headers['x-project-summary']);
      const expected = Number(req.headers['x-project-revision']);
      if (id && (!Number.isSafeInteger(expected) || expected < 1)) throw invalid();
      uploads++;
      try {
        const bytes = await read(req, true);
        const latest = await auth.requireUser(req);
        const result = space(latest).mutate(username, id, expected, {
          name,
          summary,
          bytes,
          checkpoint: req.headers['x-checkpoint'] === '1',
          copySource: req.headers['x-copy-source'],
        });
        return reply(res, id ? 200 : 201, present(result));
      } finally {
        uploads--;
      }
    }
    if (id && (method === 'PATCH' || method === 'DELETE')) {
      const data = await read(req);
      const latest = await auth.requireUser(req);
      if (!Number.isSafeInteger(data.revision) || data.revision < 1) throw invalid();
      return reply(
        res,
        200,
        present(
          space(latest).mutate(username, id, data.revision, {
            name: method === 'PATCH' ? nameOf(data.name) : undefined,
            remove: method === 'DELETE',
          }),
        ),
      );
    }
    throw missing();
  }
  const handler = async (req, res) => {
    try {
      await route(req, res);
    } catch (error) {
      if (res.destroyed || res.headersSent) return;
      if (error instanceof Problem) return reply(res, error.status, { error: error.message });
      reply(res, 500, { error: '服务暂时不可用。请保留本地工作稿，稍后重试。' });
    }
  };
  handler.origin = origin;
  handler.close = () => db?.close();
  return handler;
}
