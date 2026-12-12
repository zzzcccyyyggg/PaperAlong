import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';

export const HOST_PROTOCOL = 1;

export class Problem extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const expired = () => new Problem(401, '请重新登录原账号后再试。');
const unavailable = () => new Problem(503, '暂时无法验证平台账号，请稍后重试。');
const repeated = () => new Problem(409, '此请求已经提交，请先核对用量。');
const invalidLogin = () => new Problem(400, '登录链接已失效，请返回工作台重新登录。');
const token = () => randomBytes(32).toString('base64url');
const hash = (value) => createHash('sha256').update(value).digest('base64url');
const label = (s, max = 256) =>
  typeof s === 'string' && s.trim() && s.length <= max && !/[\x00-\x1f\x7f]/u.test(s);

function endpoint(value, name, originOnly = false) {
  if (URL.canParse(value)) {
    const url = new URL(value);
    const loopback =
      url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (
      (url.protocol === 'https:' || loopback) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      (!originOnly || url.pathname === '/')
    )
      return url;
  }
  throw Error('请检查 ' + name + '，使用 HTTPS 或本机回环地址，不含凭据、查询参数或锚点。');
}

function readLogo(path) {
  const file = statSync(path);
  const error = () => Error('PAPERALONG_LOGO_PATH 须指向不超过 256 KiB 的 PNG、JPEG 或 WebP。');
  if (!file.isFile() || file.size > 256 * 1024) throw error();
  const bytes = readFileSync(path);
  const prefix = bytes.subarray(0, 8).toString('hex');
  const type =
    prefix === '89504e470d0a1a0a'
      ? 'image/png'
      : prefix.startsWith('ffd8ff')
        ? 'image/jpeg'
        : prefix.startsWith('52494646') && bytes.toString('latin1', 8, 12) === 'WEBP'
          ? 'image/webp'
          : null;
  if (!type) throw error();
  return { type, bytes };
}

export function platformConfig(env) {
  const mode = env.PAPERALONG_MODE?.trim() || 'standalone';
  if (!['hosted', 'standalone'].includes(mode)) throw Error('未知的 PAPERALONG_MODE。');
  const hosted = mode === 'hosted';
  const name = env.PAPERALONG_SITE_NAME?.trim() || 'PaperAlong';
  const theme = env.PAPERALONG_THEME?.trim() || 'sage';
  if (!label(name, 40) || !['sage', 'cream', 'ocean'].includes(theme))
    throw Error('请检查 PAPERALONG_SITE_NAME 或 PAPERALONG_THEME。');
  const logo = env.PAPERALONG_LOGO_PATH ? readLogo(env.PAPERALONG_LOGO_PATH) : null;
  const site = { hosted, name, theme };
  if (logo) site.logo = '/api/logo';
  if (env.PAPERALONG_HOME_URL) site.home = endpoint(env.PAPERALONG_HOME_URL, 'PAPERALONG_HOME_URL').href;
  if (env.PAPERALONG_WALLET_URL)
    site.wallet = endpoint(env.PAPERALONG_WALLET_URL, 'PAPERALONG_WALLET_URL').href;

  const origin = env.PAPERALONG_PUBLIC_ORIGIN
    ? endpoint(env.PAPERALONG_PUBLIC_ORIGIN, 'PAPERALONG_PUBLIC_ORIGIN', true).origin
    : undefined;
  const secret = env.PAPERALONG_BRIDGE_SECRET;
  if (!hosted) {
    if (secret || env.PAPERALONG_BRIDGE_URL || env.PAPERALONG_AUTHORIZE_URL)
      throw Error('外部登录配置需要 PAPERALONG_MODE=hosted。');
    const branded = name !== 'PaperAlong' || theme !== 'sage' || site.home || site.wallet || logo;
    return { mode, origin, logo, site: branded ? site : undefined };
  }
  if (!origin || !env.PAPERALONG_DATA_DIR?.trim() || !/^[!-~]{32,512}$/u.test(secret ?? ''))
    throw Error(
      '外部登录需要 PAPERALONG_PUBLIC_ORIGIN、PAPERALONG_DATA_DIR 和至少 32 字符的 PAPERALONG_BRIDGE_SECRET。',
    );
  if (env.PAPERALONG_INVITE || env.PAPERALONG_CHAT_URL || env.PAPERALONG_API_KEY || env.PAPERALONG_MODEL)
    throw Error('外部登录模式不能设置本地邀请码或独立模型。');
  const authorize = endpoint(env.PAPERALONG_AUTHORIZE_URL, 'PAPERALONG_AUTHORIZE_URL').href;
  const bridge = endpoint(env.PAPERALONG_BRIDGE_URL, 'PAPERALONG_BRIDGE_URL').href.replace(/\/$/u, '');
  return { mode, origin, site, logo, host: { secret, authorize, bridge, origin } };
}

async function call(host, path, data, signal) {
  const model = path === 'complete';
  const failure = () => (model ? new Problem(502, '平台未返回有效回答，请先核对用量。') : unavailable());
  try {
    const response = await fetch(host.bridge + '/v1/' + path, {
      method: 'POST',
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + host.secret },
      body: JSON.stringify(data),
    });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      if ([401, 403].includes(response.status)) throw expired();
      if (path === 'exchange' && response.status === 400) throw invalidLogin();
      if (model && response.status === 402)
        throw new Problem(402, '余额不足，仍可编辑、保存和导出论文。');
      if (model && response.status === 429) throw new Problem(429, '请求过于频繁，请稍后再试。');
      if (model && response.status === 409) throw repeated();
      throw failure();
    }
    let size = 0;
    const parts = [];
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > (model ? 96 : 8) * 1024) throw failure();
      parts.push(chunk);
    }
    const result = JSON.parse(Buffer.concat(parts).toString('utf8'));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw failure();
    return result;
  } catch (e) {
    if (e instanceof Problem) throw e;
    throw failure();
  }
}

async function identity(host, session) {
  const { issuer, tenant, subject, displayName, model, quotaMB } = await call(host, 'session', {
    session,
  });
  if (
    ![issuer, tenant, subject, displayName].every((s) => label(s)) ||
    (quotaMB !== undefined && (!Number.isInteger(quotaMB) || quotaMB < 1 || quotaMB > 4096)) ||
    (model !== null && !label(model, 128))
  )
    throw unavailable();
  // The colon cannot occur in a local username. Never map a name or email to an owner.
  const username = 'external:' + hash(JSON.stringify([issuer, tenant, subject]));
  return { username, displayName, model, issuer, tenant, subject, quotaMB };
}

// Each random browser cookie unlocks only its own server-side session. A database
// backup alone contains neither that cookie nor a usable platform bearer token.
function seal(key, session) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), nonce);
  return Buffer.concat([nonce, cipher.update(session), cipher.final(), cipher.getAuthTag()]);
}
function open(key, bytes) {
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(key, 'base64url'), bytes.subarray(0, 12));
  cipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString();
}

export function hostedSessions(db, host) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS hosted_sessions (
      token TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES accounts(username),
      credential BLOB NOT NULL, expires INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS hosted_expiry ON hosted_sessions(expires);
    CREATE TABLE IF NOT EXISTS hosted_requests (
      username TEXT NOT NULL REFERENCES accounts(username), id TEXT NOT NULL, expires INTEGER NOT NULL,
      PRIMARY KEY (username,id)
    );
    CREATE INDEX IF NOT EXISTS request_expiry ON hosted_requests(expires);
  `);
  const pending = new Map();
  const secure = host.origin.startsWith('https:');
  const prefix = secure ? '__Host-pa_' : 'pa_';
  const callback = host.origin + '/api/auth/callback';
  const client = { client_id: 'paperalong', redirect_uri: callback };
  function cookie(req, name) {
    const pattern = new RegExp('(?:^|;\\s*)' + prefix + name + '=([a-zA-Z0-9_-]{43})(?:;|$)', 'u');
    return pattern.exec(req.headers.cookie ?? '')?.[1];
  }
  function set(res, name, value = '', seconds = 0) {
    res.appendHeader(
      'Set-Cookie',
      prefix +
        name +
        '=' +
        value +
        '; HttpOnly; SameSite=Lax; Max-Age=' +
        seconds +
        (secure ? '; Secure; Path=/' : '; Path=/api'),
    );
  }
  function redirect(res, location) {
    res.writeHead(302, { Location: location, 'Referrer-Policy': 'no-referrer' });
    res.end();
  }
  function start(req, res) {
    if (req.headers['sec-fetch-mode'] && req.headers['sec-fetch-mode'] !== 'navigate')
      throw invalidLogin();
    const now = Date.now();
    for (const [key, item] of pending) if (item.expires <= now) pending.delete(key);
    if (pending.size >= 2048) throw new Problem(429, '登录次数较多，请稍后再试。');
    const verifier = token();
    const state = token();
    const nonce = token();
    pending.set(state, { verifier, nonce, expires: now + 300000 });
    set(res, 'login', nonce, 300);
    const dest = new URL(host.authorize);
    dest.search = new URLSearchParams({
      ...client,
      response_type: 'code',
      state,
      code_challenge: hash(verifier),
      code_challenge_method: 'S256',
    }).toString();
    redirect(res, dest.href);
  }
  function remove(key) {
    if (key) db.prepare('DELETE FROM hosted_sessions WHERE token=?').run(hash(key));
  }
  async function finish(req, res) {
    const params = new URL(req.url, host.origin).searchParams;
    const state = params.get('state');
    const code = params.get('code');
    const grant = pending.get(state);
    if (
      !grant ||
      grant.expires <= Date.now() ||
      cookie(req, 'login') !== grant.nonce ||
      params.getAll('state').length !== 1 ||
      params.getAll('code').length !== 1 ||
      !label(code, 1024) ||
      params.has('error')
    )
      throw invalidLogin();
    pending.delete(state);
    set(res, 'login');
    const { session, expiresIn } = await call(host, 'exchange', {
      ...client,
      code,
      code_verifier: grant.verifier,
    });
    if (
      typeof session !== 'string' ||
      !/^[a-zA-Z0-9_-]{32,512}$/u.test(session) ||
      !Number.isSafeInteger(expiresIn) ||
      expiresIn < 1
    )
      throw unavailable();
    const { username } = await identity(host, session);
    const seconds = Math.min(expiresIn, 30 * 86400);
    const key = token();
    db.prepare('INSERT OR IGNORE INTO accounts VALUES (?,?,?)').run(
      username,
      randomBytes(16),
      randomBytes(64),
    );
    db.prepare('DELETE FROM hosted_sessions WHERE expires <= ?').run(Date.now());
    db.prepare('INSERT INTO hosted_sessions VALUES (?,?,?,?)').run(
      hash(key),
      username,
      seal(key, session),
      Date.now() + seconds * 1000,
    );
    remove(cookie(req, 'host'));
    set(res, 'host', key, seconds);
    redirect(res, '/');
  }
  async function current(req) {
    const key = cookie(req, 'host');
    if (!key) return;
    const lookup = db.prepare(
      'SELECT username, credential FROM hosted_sessions WHERE token=? AND expires>?',
    );
    const row = lookup.get(hash(key), Date.now());
    if (!row) return;
    try {
      const session = open(key, row.credential);
      const profile = await identity(host, session);
      if (profile.username !== row.username) throw expired();
      if (!lookup.get(hash(key), Date.now())) return;
      return { ...profile, session };
    } catch (e) {
      if (e instanceof Problem && e.status === 401) {
        remove(key);
        return;
      }
      throw e;
    }
  }
  async function requireUser(req) {
    const profile = await current(req);
    if (!profile || req.headers['x-paperalong-user'] !== encodeURIComponent(profile.username))
      throw expired();
    return profile;
  }
  async function end(req, res) {
    const { session } = await requireUser(req);
    remove(cookie(req, 'host'));
    set(res, 'host');
    try {
      await call(host, 'logout', { session });
    } catch (e) {
      if (e.status !== 401) throw e;
    }
  }
  async function complete(req, operation, messages, signal) {
    const id = req.headers['x-paperalong-request-id'] ?? randomUUID();
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(id))
      throw new Problem(400, '请求标识无效。');
    const { username, session, issuer, tenant, subject, model } = await requireUser(req);
    if (!model) throw new Problem(503, '当前账号尚未开通模型，仍可编辑和保存论文。');
    signal.throwIfAborted();
    const now = Date.now();
    db.prepare('DELETE FROM hosted_requests WHERE expires<=?').run(now);
    if (
      !db
        .prepare('INSERT OR IGNORE INTO hosted_requests VALUES (?,?,?)')
        .run(username, id, now + 86400000).changes
    )
      throw repeated();
    try {
      const { answer } = await call(
        host,
        'complete',
        { session, issuer, tenant, subject, model, requestId: id, operation, messages, stream: false },
        signal,
      );
      return answer;
    } catch (e) {
      if (e instanceof Problem && e.status === 401) remove(cookie(req, 'host'));
      throw e;
    }
  }
  return { start, finish, current, requireUser, end, complete };
}
