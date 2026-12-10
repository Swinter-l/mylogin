const express = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const config = require('./config');
const { pool, initDatabase, checkConnection } = require('./db');

const app = express();
const PUBLIC_DIR = path.join(__dirname, 'public');
const COOKIE_NAME = 'auth_token';

app.disable('x-powered-by');
// 信任代理时才按 TRUST_PROXY 设置，供 req.ip / Secure Cookie 判断使用
if (config.trustProxy) {
  app.set('trust proxy', config.trustProxy);
}
app.use(express.json({ limit: '16kb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
      "font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; " +
      "form-action 'self'; frame-ancestors 'none'"
  );
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=()'
  );
  // HSTS 只在生产环境下开启，避免本地开发被浏览器强制 HTTPS
  if (config.isProduction) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
});

/* ---------------- 工具函数 ---------------- */

const asyncHandler = (fn) => (req, res, next) =>
  Promise.resolve(fn(req, res, next)).catch(next);

function send(res, status, payload) {
  return res.status(status).json(payload);
}

function parseCookies(header = '') {
  const result = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    result[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return result;
}

function signToken(userId) {
  const now = Date.now();
  const payload = Buffer.from(
    JSON.stringify({ uid: userId, iat: now, exp: now + config.tokenMaxAge })
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', config.sessionSecret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;
  const expected = crypto
    .createHmac('sha256', config.sessionSecret)
    .update(payload)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!Number.isFinite(data.uid) || !Number.isFinite(data.exp)) return null;
    if (Date.now() > data.exp) return null;
    return data;
  } catch {
    return null;
  }
}

function currentUser(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  return verifyToken(token);
}

// 生产环境或信任代理时才加 Secure（本地 HTTP 开发不加，否则浏览器不会保存 Cookie）
function cookieSecureFlag() {
  return config.isProduction || Boolean(config.trustProxy) ? '; Secure' : '';
}

function setAuthCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(
      config.tokenMaxAge / 1000
    )}${cookieSecureFlag()}`
  );
}

function clearAuthCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${cookieSecureFlag()}`
  );
}

function publicUser(row) {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    displayName: row.display_name || row.username,
    createdAt: row.created_at,
  };
}

// 注册成功后不再 SELECT 回填，用本地时间构造与数据库 CURRENT_TIMESTAMP 同格式的 createdAt
function formatLocalDateTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
  );
}

const USERNAME_RE = /^[\w\u4e00-\u9fa5]{2,30}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 用户不存在时也做一次 bcrypt.compare 用的固定 dummy hash，避免用时序泄露账号是否存在
const DUMMY_PASSWORD_HASH =
  '$2a$12$rIFh5x63XFM76vHg7VsXweib8kjRCpkCnZ1L4aCs/.Kmrs8g0jGFG';

/* ---------------- 限流：滑动窗口 ---------------- */

const LOGIN_WINDOW_MS = 15 * 60 * 1000; // 15 分钟
const LOGIN_MAX_FAILS = 8;
const REGISTER_WINDOW_MS = 60 * 60 * 1000; // 1 小时
const REGISTER_MAX_ATTEMPTS = 10;

const loginAttempts = new Map(); // ip -> [失败时间戳]
const registerAttempts = new Map(); // ip -> [尝试时间戳]

function pruneAttempts(map, ip, windowMs, now = Date.now()) {
  const list = map.get(ip);
  if (!list) return [];
  const kept = list.filter((t) => now - t < windowMs);
  if (kept.length) map.set(ip, kept);
  else map.delete(ip);
  return kept;
}

function isLocked(ip) {
  return pruneAttempts(loginAttempts, ip, LOGIN_WINDOW_MS).length >= LOGIN_MAX_FAILS;
}

function recordLoginFail(ip) {
  const list = pruneAttempts(loginAttempts, ip, LOGIN_WINDOW_MS);
  list.push(Date.now());
  loginAttempts.set(ip, list);
}

function clearLoginFails(ip) {
  loginAttempts.delete(ip);
}

function isRegisterLimited(ip) {
  return (
    pruneAttempts(registerAttempts, ip, REGISTER_WINDOW_MS).length >=
    REGISTER_MAX_ATTEMPTS
  );
}

function recordRegisterAttempt(ip) {
  const list = pruneAttempts(registerAttempts, ip, REGISTER_WINDOW_MS);
  list.push(Date.now());
  registerAttempts.set(ip, list);
}

// 定期清理过期条目，避免 Map 无限增长；unref 让它不阻止进程退出
const cleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [ip] of loginAttempts) pruneAttempts(loginAttempts, ip, LOGIN_WINDOW_MS, now);
  for (const [ip] of registerAttempts)
    pruneAttempts(registerAttempts, ip, REGISTER_WINDOW_MS, now);
}, 5 * 60 * 1000);
if (typeof cleanupTimer.unref === 'function') cleanupTimer.unref();

/* ---------------- API 路由 ---------------- */

app.get('/api/health', asyncHandler(async (req, res) => {
  const dbOk = await checkConnection();
  send(res, 200, { ok: true, database: dbOk });
}));

app.post('/api/register', asyncHandler(async (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (isRegisterLimited(ip)) {
    return send(res, 429, { error: '注册尝试次数过多，请 1 小时后再试' });
  }
  recordRegisterAttempt(ip);

  const { username, email, password, displayName } = req.body || {};

  if (typeof username !== 'string' || !USERNAME_RE.test(username.trim())) {
    return send(res, 400, { error: '用户名需为 2-30 位的字母、数字、下划线或中文' });
  }
  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim()) || email.length > 255) {
    return send(res, 400, { error: '请输入有效的邮箱地址' });
  }
  if (typeof password !== 'string' || password.length < 8 || Buffer.byteLength(password) > 72) {
    return send(res, 400, { error: '密码长度需在 8-72 位之间' });
  }

  const cleanUsername = username.trim();
  const cleanEmail = email.trim().toLowerCase();
  const cleanDisplayName =
    typeof displayName === 'string' && displayName.trim()
      ? displayName.trim().slice(0, 100)
      : cleanUsername;

  const [existing] = await pool.query(
    'SELECT id FROM users WHERE username = ? OR email = ? LIMIT 1',
    [cleanUsername, cleanEmail]
  );
  if (existing.length) {
    return send(res, 409, { error: '该用户名或邮箱已被注册' });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  let insertId;
  try {
    const [result] = await pool.query(
      'INSERT INTO users (username, email, password_hash, display_name) VALUES (?, ?, ?, ?)',
      [cleanUsername, cleanEmail, passwordHash, cleanDisplayName]
    );
    insertId = result.insertId;
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') {
      return send(res, 409, { error: '该用户名或邮箱已被注册' });
    }
    throw err;
  }

  // 不再 SELECT 回填，直接用 insertId 和已清洗的字段构造返回对象，省一次数据库往返
  const user = {
    id: insertId,
    username: cleanUsername,
    email: cleanEmail,
    displayName: cleanDisplayName,
    createdAt: formatLocalDateTime(new Date()),
  };
  setAuthCookie(res, signToken(user.id)); // 注册后自动登录
  return send(res, 201, { user, message: '注册成功，账号已保存到数据库' });
}));

app.post('/api/login', asyncHandler(async (req, res) => {
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  if (isLocked(ip)) {
    return send(res, 429, { error: '尝试次数过多，请 15 分钟后再试' });
  }

  const { account, password } = req.body || {};
  if (typeof account !== 'string' || !account.trim() || typeof password !== 'string' || !password) {
    return send(res, 400, { error: '请输入账号和密码' });
  }

  const [rows] = await pool.query(
    'SELECT id, username, email, password_hash, display_name, status, created_at FROM users WHERE username = ? OR email = ? LIMIT 1',
    [account.trim(), account.trim().toLowerCase()]
  );
  const userRow = rows[0];

  // 用户不存在：也做一次 bcrypt.compare（dummy hash），再返回通用错误，避免时序泄露
  if (!userRow) {
    await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
    recordLoginFail(ip);
    return send(res, 401, { error: '账号或密码错误' });
  }
  // 账号状态检查前置：禁用账号直接返回通用 401，不验证密码、不泄露密码是否正确
  if (!userRow.status) {
    return send(res, 401, { error: '账号或密码错误' });
  }

  const isValid = await bcrypt.compare(password, userRow.password_hash);
  if (!isValid) {
    recordLoginFail(ip);
    return send(res, 401, { error: '账号或密码错误' });
  }

  clearLoginFails(ip);
  await pool.query('UPDATE users SET last_login_at = NOW() WHERE id = ?', [userRow.id]);
  setAuthCookie(res, signToken(userRow.id));
  return send(res, 200, {
    user: publicUser(userRow),
    message: '登录成功',
  });
}));

app.get('/api/me', asyncHandler(async (req, res) => {
  const session = currentUser(req);
  if (!session) return send(res, 401, { error: '未登录或会话已过期' });

  const [rows] = await pool.query(
    'SELECT id, username, email, display_name, status, created_at FROM users WHERE id = ? LIMIT 1',
    [session.uid]
  );
  const row = rows[0];
  if (!row || !row.status) return send(res, 401, { error: '账号不可用，请重新登录' });
  return send(res, 200, { user: publicUser(row) });
}));

app.post('/api/logout', (req, res) => {
  clearAuthCookie(res);
  return send(res, 200, { message: '已退出登录' });
});

/* ---------------- AI 聊天（DeepSeek 云端 API） ---------------- */
// 密钥只在后端 .env 里，前端永远拿不到；未登录调接口直接 401
// 聊天记录按 user_id 存 MySQL chat_messages 表，下次登录可接着看

const CHAT_WINDOW_MS = 60 * 60 * 1000; // 1 小时
const CHAT_MAX_MESSAGES = 30; // 每用户每小时最多 30 条
const CHAT_MAX_LENGTH = 2000; // 单条消息最多 2000 字符
const CHAT_CONTEXT_MESSAGES = 20; // 发给模型时最多带最近 20 条（10 轮对话）
const chatAttempts = new Map(); // userId -> [发送时间戳]

async function requireAuthUser(req) {
  const session = currentUser(req);
  if (!session) return null;
  const [rows] = await pool.query(
    'SELECT id, username, email, display_name, status, created_at FROM users WHERE id = ? LIMIT 1',
    [session.uid]
  );
  const row = rows[0];
  if (!row || !row.status) return null;
  return publicUser(row);
}

function isChatLimited(userId) {
  return pruneAttempts(chatAttempts, userId, CHAT_WINDOW_MS).length >= CHAT_MAX_MESSAGES;
}

function recordChatAttempt(userId) {
  const list = pruneAttempts(chatAttempts, userId, CHAT_WINDOW_MS);
  list.push(Date.now());
  chatAttempts.set(userId, list);
}

async function callDeepSeek(messages) {
  const { apiKey, baseUrl, model } = config.deepseek;
  if (!apiKey) {
    const err = new Error('未配置 DEEPSEEK_API_KEY');
    err.status = 503;
    throw err;
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60 * 1000);
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages,
        temperature: 0.7,
        max_tokens: 1024,
      }),
      signal: controller.signal,
    });
    let data = {};
    try {
      data = await res.json();
    } catch {
      /* 忽略非 JSON 响应 */
    }
    if (!res.ok) {
      const err = new Error(
        (data && data.error && data.error.message) || `DeepSeek 请求失败（${res.status}）`
      );
      err.status = 502;
      throw err;
    }
    const reply =
      data &&
      data.choices &&
      data.choices[0] &&
      data.choices[0].message &&
      typeof data.choices[0].message.content === 'string'
        ? data.choices[0].message.content.trim()
        : '';
    if (!reply) throw new Error('DeepSeek 未返回有效回复');
    return reply;
  } catch (err) {
    if (err && err.name === 'AbortError') {
      const timeoutErr = new Error('DeepSeek 请求超时，请稍后重试');
      timeoutErr.status = 504;
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

app.get('/api/chat/history', asyncHandler(async (req, res) => {
  const user = await requireAuthUser(req);
  if (!user) return send(res, 401, { error: '未登录或会话已过期' });
  const [rows] = await pool.query(
    'SELECT id, role, content, created_at FROM chat_messages WHERE user_id = ? ORDER BY created_at ASC, id ASC LIMIT 50',
    [user.id]
  );
  return send(res, 200, {
    messages: rows.map((row) => ({
      id: row.id,
      role: row.role,
      content: row.content,
      createdAt: row.created_at,
    })),
  });
}));

app.post('/api/chat', asyncHandler(async (req, res) => {
  const user = await requireAuthUser(req);
  if (!user) return send(res, 401, { error: '未登录或会话已过期' });
  if (!config.deepseek.apiKey) {
    return send(res, 503, { error: 'AI 聊天未配置，请在 .env 中设置 DEEPSEEK_API_KEY 后重启服务' });
  }
  const { message } = req.body || {};
  if (typeof message !== 'string' || !message.trim()) {
    return send(res, 400, { error: '请输入要发送的消息' });
  }
  if (message.trim().length > CHAT_MAX_LENGTH) {
    return send(res, 400, { error: `单条消息最多 ${CHAT_MAX_LENGTH} 个字符` });
  }
  if (isChatLimited(user.id)) {
    return send(res, 429, { error: 'AI 聊天发送过于频繁，请 1 小时后再试' });
  }

  const cleanMessage = message.trim();
  // 先存用户消息，再调模型；模型失败时用户消息仍保留，便于重试时带上上下文
  const [userResult] = await pool.query(
    'INSERT INTO chat_messages (user_id, role, content) VALUES (?, ?, ?)',
    [user.id, 'user', cleanMessage]
  );
  recordChatAttempt(user.id);

  let reply;
  try {
    const [history] = await pool.query(
      'SELECT role, content FROM chat_messages WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
      [user.id, CHAT_CONTEXT_MESSAGES]
    );
    const context = history.reverse().map((row) => ({ role: row.role, content: row.content }));
    reply = await callDeepSeek(context);
  } catch (err) {
    console.error('[CHAT] DeepSeek 请求失败：', err && err.message ? err.message : err);
    if (err && err.status === 503) return send(res, 503, { error: err.message });
    return send(res, 502, { error: 'AI 服务暂时不可用，请稍后重试' });
  }

  const [assistantResult] = await pool.query(
    'INSERT INTO chat_messages (user_id, role, content) VALUES (?, ?, ?)',
    [user.id, 'assistant', reply]
  );
  return send(res, 200, {
    reply,
    message: {
      id: assistantResult.insertId,
      role: 'assistant',
      content: reply,
      createdAt: formatLocalDateTime(new Date()),
    },
    userMessageId: userResult.insertId,
  });
}));

app.delete('/api/chat/history', asyncHandler(async (req, res) => {
  const user = await requireAuthUser(req);
  if (!user) return send(res, 401, { error: '未登录或会话已过期' });
  await pool.query('DELETE FROM chat_messages WHERE user_id = ?', [user.id]);
  return send(res, 200, { message: '聊天记录已清空' });
}));

/* ---------------- 静态页面 ---------------- */

app.use(
  express.static(PUBLIC_DIR, {
    index: false,
    maxAge: '1d',
    etag: true,
    lastModified: true,
  })
);
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return send(res, 404, { error: '接口不存在' });
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'), {
    headers: { 'Cache-Control': 'no-cache' },
  });
});

/* ---------------- 错误处理 ---------------- */

app.use((err, req, res, next) => {
  console.error('[ERROR]', err && err.message ? err.message : err);
  if (res.headersSent) return next(err);
  if (err && err.code === 'ECONNREFUSED') {
    return send(res, 503, { error: '无法连接数据库，请确认 MySQL 已启动' });
  }
  return send(res, 500, { error: '服务器内部错误，请稍后重试' });
});

/* ---------------- 启动与优雅关闭 ---------------- */

let server = null;
let shuttingDown = false;

async function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[APP] 收到 ${signal}，正在优雅关闭……`);
  clearInterval(cleanupTimer);
  const forceExit = setTimeout(() => process.exit(1), 10 * 1000);
  if (typeof forceExit.unref === 'function') forceExit.unref();
  try {
    if (server) await new Promise((resolve) => server.close(resolve));
    await pool.end();
    console.log('[APP] HTTP 服务与数据库连接池已关闭');
    process.exit(0);
  } catch (err) {
    console.error('[APP] 优雅关闭失败：', err && err.message ? err.message : err);
    process.exit(1);
  }
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

(async () => {
  try {
    await initDatabase();
    server = app.listen(config.port, '0.0.0.0', () => {
      console.log(`[APP] 服务已启动: http://localhost:${config.port}`);
    });
  } catch (err) {
    console.error('[FATAL] 启动失败：', err && err.message ? err.message : err);
    process.exit(1);
  }
})();
