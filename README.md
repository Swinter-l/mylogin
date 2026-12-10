# 账号中心 · 登录注册系统

一个带后端和 MySQL 持久化的登录注册网站。注册信息实时写入 MySQL 的 `usedatas.users` 表，密码使用 bcrypt 加盐哈希存储。

> **重要**：本项目包含 Node.js 后端并连接 MySQL 数据库，**不能**部署到 GitHub Pages（Pages 只托管静态文件，无法运行后端，也无法连接你的本地数据库）。GitHub 仓库用于**代码托管/版本管理**。要在线运行，请在本机或你自己的服务器上启动后端。

## 功能

- 登录 / 注册页面，支持"没有账号？立即注册"切换
- 注册信息实时写入 MySQL
- bcrypt 密码哈希、参数化查询、登录失败限流、签名 Cookie 会话
- 表单校验与错误提示
- 启动后自动建表（`usedatas.users`）
- 登录后 AI 聊天：调用 DeepSeek 云端 API，聊天记录按用户存 MySQL（`chat_messages`）

## v1.2 更新说明

登录后新增 AI 聊天页，向后兼容 v1.1，登录/注册 API 和字段未变：

- 前端：登录成功后的页面新增聊天区，消息列表 + 输入框 + 发送按钮；用 `textContent` 渲染消息，避免 AI 回复里的 HTML 被执行；登录后自动加载历史记录，退出后清空本地显示。
- 后端：新增 `POST /api/chat`、`GET /api/chat/history`、`DELETE /api/chat/history`，全部要求登录（未登录返回 401）。
- DeepSeek：后端用 `fetch` 调 `https://api.deepseek.com/chat/completions`（模型默认 `deepseek-chat`，60 秒超时），API Key 只在后端 `.env` 里，前端拿不到；未配置时服务仍可启动，聊天接口返回 503 并提示配置。
- 记录：每次对话的用户消息和 AI 回复都写入 `chat_messages` 表，按 `user_id` 隔离；发给模型时最多带最近 20 条（10 轮）做上下文。
- 限流：每用户每小时最多 30 条聊天，单条最多 2000 字符。
- 配置：`.env.example` 新增 `DEEPSEEK_API_KEY` / `DEEPSEEK_BASE_URL` / `DEEPSEEK_MODEL`。
- 版本升到 1.2.0。

## v1.1 更新说明

向后兼容的迭代优化，API 请求/响应字段和数据库表结构均未改变：

- 安全头：新增 Content-Security-Policy、Permissions-Policy，生产环境下开启 Strict-Transport-Security；保留原有的 X-Content-Type-Options、X-Frame-Options、Referrer-Policy。
- Cookie：生产环境（`NODE_ENV=production`）或信任代理（`TRUST_PROXY`）时加 Secure 标志；保留 HttpOnly、SameSite=Lax、Path=/、Max-Age。
- 登录时序泄露修复：用户不存在时也会做一次 bcrypt.compare（固定 dummy hash），再返回通用错误。
- 账号状态检查前置：禁用账号直接返回通用 401，不先验证密码，不再返回 403、不泄露密码是否正确。
- 限流完善：注册按 IP 限流（每小时最多 10 次）；登录限流改为滑动窗口（15 分钟内最多 8 次失败），并定期清理过期条目。
- 注册少一次数据库往返：注册成功后不再 SELECT 回填，直接用 insertId 和已清洗的字段构造返回的 user 对象。
- 配置：`SESSION_SECRET` 缺失时打印明确警告；生产环境下缺失或长度不足 32 个字符时启动失败并给出中文错误提示；新增 `NODE_ENV` / `TRUST_PROXY` 支持，`.env.example` 已补充说明。
- 优雅关闭：监听 SIGINT/SIGTERM，先关闭 HTTP 服务再关闭数据库连接池。
- 静态资源：`express.static` 增加 1 天缓存（`maxAge: '1d'`），`index` 保持 false，首页 HTML 不缓存。
- 前端：注册表单增加可选的显示名输入框并提交给后端；注册密码增加强度提示（长度、字母 + 数字）；resize 时防抖处理 tab 指示器；密码可见切换按钮同步 `aria-pressed`。
- 版本升到 1.1.0，新增 `npm test`（对改过的 JS 文件做 `node --check`）。

安全提醒：生产部署前务必在 `.env` 中设置长度至少 32 个字符的固定 `SESSION_SECRET`，并通过反向代理（如 Nginx）提供 HTTPS，再设置 `NODE_ENV=production` 和 `TRUST_PROXY=true`；不要把 `.env` 提交到仓库。

## 本地运行

1. 安装依赖：

   ```bash
   npm install
   ```

2. 配置数据库：复制 `.env.example` 为 `.env`，填入你的 MySQL 连接信息。

   ```bash
   cp .env.example .env
   ```

3. 配置 DeepSeek（AI 聊天用，可选）：
   在 `.env` 里填入 `DEEPSEEK_API_KEY=你的密钥`，不填也能启动和登录，只是聊天会提示未配置。

4. 启动服务：

   ```bash
   npm start
   ```

5. 浏览器访问 `http://localhost:3000`，登录后在页面下方用 AI 聊天。

## 数据库表结构

服务首次启动会自动在 `usedatas` 库中创建 `users` 表（若不存在）：

| 字段 | 说明 |
| --- | --- |
| `id` | 主键，自增 |
| `username` | 用户名，唯一 |
| `email` | 邮箱，唯一 |
| `password_hash` | bcrypt 哈希后的密码 |
| `display_name` | 显示名 |
| `status` | 账号状态 |
| `last_login_at` | 最后登录时间 |
| `created_at` / `updated_at` | 创建/更新时间 |

首次启动还会创建 `chat_messages` 表（AI 聊天记录，若不存在）：

| 字段 | 说明 |
| --- | --- |
| `id` | 主键，自增 |
| `user_id` | 所属用户 ID，外键关联 `users(id)`，删号级联删除 |
| `role` | `user` / `assistant` |
| `content` | 消息内容 |
| `created_at` | 创建时间 |

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| `GET` | `/api/health` | 健康检查（含数据库连接状态） |
| `POST` | `/api/register` | 注册 |
| `POST` | `/api/login` | 登录 |
| `GET` | `/api/me` | 获取当前登录用户 |
| `POST` | `/api/logout` | 退出登录 |
| `GET` | `/api/chat/history` | 获取当前用户的聊天记录（需登录） |
| `POST` | `/api/chat` | 发送一条聊天消息，返回 DeepSeek 回复（需登录） |
| `DELETE` | `/api/chat/history` | 清空当前用户的聊天记录（需登录） |

## 安全提醒

- `.env` 含数据库密码，已被 `.gitignore` 忽略，**不要提交或上传到公开仓库**。
- 不要将 MySQL 的 root 账号暴露到公网。如需远程访问数据库，请创建最小权限的专用账号并限制来源 IP。
