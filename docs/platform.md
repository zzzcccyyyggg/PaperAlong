# 用已有平台的账号和模型登录 PaperAlong

PaperAlong 0.8.0 提供可选的托管模式，外部接口版本为 1。作者从平台点「论文写作」进入项目列表，可以在手机和电脑继续同一篇稿件。平台负责登录、模型权限和用量。PaperAlong 负责编辑、项目存储、检索和发送预览。两边用 HTTP 通信，更新工作台时可以单独替换[经过验证的镜像](releases.md)。

只想自己部署时，保留默认的 `standalone` 即可。[本地账号与同步](projects.md)、直接配置模型和离线版都可以独立使用。下面的托管协议需要平台开发一个适配服务。它采用授权码和 PKCE，接口字段按本文定义，无法直接填入任意 OAuth 或 OpenID Connect 服务的地址。

## 先跑一次完整演示测试

在源码目录使用 Node.js 24.15 以上的 24.x 版本和 Chromium。

~~~sh
npm ci
npm run build
npx playwright-core install --only-shell chromium
node --import tsx --test tests/hosted.test.ts
npm run test:hosted
~~~

[测试平台](../tests/host-fixture.mjs)会在本机临时端口模拟两名用户、授权码、会话和模型。浏览器测试实际启动生产程序，用临时目录创建项目、跨设备续写、模拟余额不足、切换账号并恢复尚未保存的草稿。测试平台没有真实的身份验证或扣费能力，仅供本机测试。部署方可以复用这些测试数据和响应格式检查适配服务。

## 配置服务

生产环境在独立域名根路径部署单个 PaperAlong 实例。以下均为示例地址。先为论文站分配单独的持久卷并设好反向代理，将共享密钥安全注入两个服务的进程环境。源码版构建完成后用 `node server/start.mjs` 启动。Vite 开发服务器不启用外部登录。

~~~dotenv
PAPERALONG_MODE=hosted
PAPERALONG_PUBLIC_ORIGIN=https://papers.example.org
PAPERALONG_AUTHORIZE_URL=https://accounts.example.org/papers/authorize
PAPERALONG_BRIDGE_URL=https://adapter.internal.example.org/papers
PAPERALONG_DATA_DIR=/data
PAPERALONG_QUOTA_MB=256

PAPERALONG_SITE_NAME=青禾写作
PAPERALONG_THEME=ocean
PAPERALONG_HOME_URL=https://campus.example.org/
PAPERALONG_WALLET_URL=https://campus.example.org/usage
~~~

- 另设 `PAPERALONG_BRIDGE_SECRET`，要求 32 至 512 个可见 ASCII 字符，不含空格。可用 `openssl rand -hex 32` 生成独立随机值。请勿放进 Git、前端变量、请求地址或构建参数。托管模式下清空 `PAPERALONG_INVITE`、`PAPERALONG_CHAT_URL`、`PAPERALONG_MODEL` 和 `PAPERALONG_API_KEY`。配置缺失或混用将拒绝启动。
- `PUBLIC_ORIGIN` 只填协议、主机及可选端口。所有地址使用 HTTPS，本机回环测试可用 HTTP。链接不要带用户信息、查询参数或片段。平台入口可直接指向论文站的 `/api/auth/start`。适配服务的 `/v1/*` 仅开放给论文服务，使用内网 TLS 或本机回环代理。不要把服务端接口代理到公共站点。
- 站点名称、主题、首页和钱包链接均可省略。主题有 `sage`、`cream`、`ocean`。名称最长 40 个 UTF-16 代码单元。可用 `PAPERALONG_LOGO_PATH` 指定只读 PNG、JPEG 或 WebP 文件，上限 256 KiB。浏览器只访问同源的 `/api/logo`。这组外观设置也适用于独立模式。
- Node 默认监听 `127.0.0.1:4173`。镜像内监听 `0.0.0.0:4173`，只在受信任的网络或回环口发布。指定公开地址时，代理必须将 `Host` 设为该地址的主机和非默认端口。应用对写入检查来源，不采用浏览器提供的转发头推断公开地址。容器回环健康检查另行允许。
- 禁止记录登录回调的查询串、Cookie、鉴权头和论文内容，包括代理、错误报告和链路追踪。限制登录频率、并发和上传大小。下面的 Nginx 示例放进已有的 HTTPS 站点，另为授权服务配置同类日志保护。实际部署时可用只记录路径的脱敏日志。

~~~nginx
location / {
    access_log off;
    client_max_body_size 30m;
    proxy_pass http://127.0.0.1:4173;
    proxy_set_header Host papers.example.org;
    proxy_set_header X-Forwarded-Host papers.example.org;
    proxy_set_header X-Forwarded-Proto https;
    proxy_read_timeout 110s;
}
~~~

## 登录、续写和退出

1. 浏览器访问 `GET /api/auth/start`。论文站以 302 跳到配置的授权地址，附上 `response_type=code`、`client_id=paperalong`、固定 `redirect_uri`、`state`、`code_challenge` 和 `code_challenge_method=S256`。发起浏览器通过 HttpOnly Cookie 与本次请求绑定。待完成登录保留 5 分钟，服务重启后需要重新发起。
2. 平台核对客户端、S256 和**完全匹配**的回调地址，例如 `https://papers.example.org/api/auth/callback`。使用现有登录流程确认用户，签发短时一次性授权码，绑定用户、客户端、回调和挑战。浏览器顶层 GET 回调只传 `code`、原样 `state`。取消时可返回 `error=access_denied` 和原样 `state`。不在 URL 中传密钥、平台会话或刷新令牌。
3. 论文站验证发起浏览器和一次性状态，再由服务端兑换授权码、核实身份，签发论文站自己的会话 Cookie，跳回本站根路径。在 HTTPS 下使用 `__Host-` 前缀、Secure、HttpOnly、SameSite=Lax、Path=/，不设 Domain。设计参考 [RFC 9700 第 2.1 节](https://www.rfc-editor.org/rfc/rfc9700.html#section-2.1)和 [MDN Cookie 范围说明](https://developer.mozilla.org/en-US/docs/Web/HTTP/Guides/Cookies#scope_of_cookies)。
4. 工作台根据 `GET /api/account` 的 `user.username` 对每次项目请求、模型请求和退出附上 `X-PaperAlong-User: encodeURIComponent(username)`。它用于发现旧标签页的账号错位，服务端仍要独立核验会话。非 GET 请求还需要 `X-PaperAlong: 1`。托管模式关闭本地注册、密码登录和匿名模型调用。
5. 平台退出、停用或换号时，平台应撤销关联会话。论文站退出只注销本次论文会话。当前标签页接到账号变化通知、重新获得焦点或在前台每分钟会复核身份。锁定时保留仍在内存中的未上传内容，原账号重新登录后恢复同步。**未同步前不要刷新或关闭标签页。** 屏幕遮蔽用于避免误操作，无法防御可以读取浏览器内存的本机用户。共用设备请使用独立浏览器配置并妥善退出。

## 平台需要实现的四个服务端接口

以下路径拼接到 `PAPERALONG_BRIDGE_URL`。全部接受 POST、`Content-Type: application/json` 和 `Authorization: Bearer <共享密钥>`，成功须返回 HTTP 200 和 JSON 对象。平台先验证服务身份，再验证相应用户会话。论文服务不跟随重定向，身份请求超时 8 秒、响应上限 8 KiB。模型生成总超时 90 秒、响应上限 96 KiB。

| 路径 | 请求 | 平台处理与响应 |
| --- | --- | --- |
| `/v1/exchange` | `code`、`client_id`、`redirect_uri`、`code_verifier` | 核对授权码绑定值和 S256，原子地消费授权码。返回 `session` 和 `expiresIn`。 |
| `/v1/session` | `session` | 检查有效期、撤销和用户状态，返回下文的身份对象。每次访问都要核验，上传后写入前会再次核验。 |
| `/v1/logout` | `session` | 注销此会话，返回 `{}`。应允许重复注销。 |
| `/v1/complete` | 下文的模型请求 | 再次验证会话、身份三元组、模型使用权、请求编号和余额。调用模型后返回 `{"answer":"文本"}`。 |

`session` 为平台专门签发给此应用的随机不透明凭证，32 至 512 个 Base64URL 字符，无补位。平台应使用独立会话和足够的随机性。`expiresIn` 为正整数秒，本地有效期最多 30 天。论文服务使用随机 Cookie 对应的密钥加密保存平台会话，数据库里只保留 Cookie 的摘要和会话密文。**论文、笔记和项目数据仍能由服务器管理员读取。** 保护数据目录和备份，向用户说明保存地点和删除流程。

身份响应示例

~~~json
{
  "issuer": "campus",
  "tenant": "default",
  "subject": "member-42",
  "displayName": "林同学",
  "model": "writing",
  "quotaMB": 256
}
~~~

- 前四项均为非空字符串，最长 256 个 UTF-16 代码单元。前三项稳定且永不重用，三者共同决定项目归属。单租户也要填固定的 `tenant`。换昵称不影响历史。无需传邮箱。已有本地账号不会自动合并，可以本人确认后导入私人工作稿。
- `model` 为一个平台允许的模型别名，最长 128 个 UTF-16 代码单元。值为 `null` 时仍可编辑和保存。可选的 `quotaMB` 为 1 至 4096 的整数，单位 MiB，省略时按服务端默认值。额度调低后可下载或删除旧项目，超额写入会被拒绝。

模型请求示例，消息为演示用简写

~~~json
{
  "session": "<opaque-session>",
  "issuer": "campus",
  "tenant": "default",
  "subject": "member-42",
  "model": "writing",
  "requestId": "b900bca2-b77f-4148-88bb-135bb8cb5d22",
  "operation": "assist",
  "stream": false,
  "messages": [
    {"role": "system", "content": "学术论文编辑"},
    {"role": "user", "content": "请检查选文的逻辑"}
  ]
}
~~~

`assist` 用于讨论和改写，`research` 用于用户主动请求 AI 生成检索词。两者分别调用模型。普通编辑、同步、导出和本地文献匹配不会请求模型。消息由 [PaperAlong 服务端](../server/assist.mjs)构造，按预览发送选文、历史和指定材料。不会把整个项目交给适配服务。结果要求非空纯文本，最多 12,000 个 UTF-16 代码单元。检索词会合并空白，最多 300 个代码单元且含字母或汉字。

浏览器可附 `X-PaperAlong-Request-ID` 小写 UUID v4，缺省由服务端生成。同一账号的同一个编号在本地保留 24 小时，期间拒绝重复转发。平台还须按身份、编号和请求内容保证幂等，限制并发、用量和消息大小。禁止自动重试结果不明的付费请求。用户再次主动发送将使用新编号。请求取消或超时后，已被模型接受的调用仍可能计费，请以平台用量记录为准。

| 平台状态 | 论文站行为 |
| --- | --- |
| 400 授权码错误 | 拒绝本次登录，重新发起 |
| 401 / 403 | 会话不可用。旧页面需重新核验账号 |
| 402 / 429 | 提示余额不足或请求过多，保留原文 |
| 409 | 提示请求已提交，先核对用量 |
| 网络故障、无效结果或其他异常 | 身份服务异常返回 503，模型异常返回 502，不向浏览器透传内部错误或切换其他模型 |

## 升级与回退

`GET /api/health` 只报告进程状态、运行版本、协议版本和模式。上线前仍需使用隔离账号测试项目读写、恢复、注销以及模型请求归属。前台登录页面检测到版本变化会提示保存后刷新，服务不会强制重载。建议代理在过渡期继续提供上版带哈希的静态文件。

0.8.0 托管模式在现有 SQLite 表外增加 `hosted_sessions` 和 `hosted_requests`。工作稿格式保持不变。旧版本没有托管鉴权能力，切勿直接将旧版独立服务接到托管入口。验证、固定摘要和数据回退见[发布与升级](releases.md)。
