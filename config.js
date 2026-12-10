const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

// 轻量读取 .env（环境变量优先），避免额外依赖
function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const raw of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadEnv();

const nodeEnv = process.env.NODE_ENV || 'development';
const isProduction = nodeEnv === 'production';

// TRUST_PROXY：'true' -> true；纯数字 -> 跳数；其他非空字符串（如 'loopback'）原样透传；未设置/'false' -> false
function parseTrustProxy(value) {
  if (value === undefined || value === '' || value === 'false') return false;
  if (value === 'true') return true;
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}
const trustProxy = parseTrustProxy(process.env.TRUST_PROXY);

const secretFromEnv = process.env.SESSION_SECRET;
if (!secretFromEnv) {
  console.warn(
    '[CONFIG] 警告：未设置 SESSION_SECRET，已临时生成一个随机密钥；重启后所有已登录会话都会失效，生产环境请务必在 .env 中设置一个固定且长度至少 32 个字符的 SESSION_SECRET。'
  );
}
if (isProduction && (!secretFromEnv || secretFromEnv.length < 32)) {
  const msg =
    '生产环境下必须设置 SESSION_SECRET，且长度至少 32 个字符，请在 .env 中配置后再启动。';
  console.error(`[CONFIG] ${msg}`);
  throw new Error(msg);
}
if (secretFromEnv && secretFromEnv.length < 32) {
  console.warn('[CONFIG] 警告：SESSION_SECRET 长度不足 32 个字符，建议改用更长的随机字符串。');
}
const secret = secretFromEnv || crypto.randomBytes(32).toString('hex');

module.exports = {
  port: Number(process.env.PORT || 3000),
  nodeEnv,
  isProduction,
  trustProxy,
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'usedatas',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    charset: 'utf8mb4',
    timezone: '+08:00',
    dateStrings: true, // DATETIME 原样返回，避免前端显示成 UTC 时间
  },
  sessionSecret: secret,
  tokenMaxAge: 7 * 24 * 60 * 60 * 1000, // 7 天
  // DeepSeek 云端 API（AI 聊天用）：密钥只放 .env，绝不提交、不返回给前端
  // 未配置时服务仍可启动，登录/注册正常，/api/chat 会返回 503 并提示配置
  deepseek: {
    apiKey: process.env.DEEPSEEK_API_KEY || '',
    baseUrl: (process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com').replace(/\/$/, ''),
    model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
  },
};
