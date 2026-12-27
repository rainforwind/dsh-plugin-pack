# dsh-lan-proxy

把只监听 `127.0.0.1` 的 DSH Web GUI 按 IP 白名单开放给局域网 / Tailscale 设备的反向代理插件。

DSH 出于安全考虑只在回环地址提供 Web 服务，`dsh web --host 0.0.0.0` 被刻意拒绝。本插件不改动原有的监听与任何其他插件的组合行，而是**另开一道门**：

```
局域网/Tailscale 设备 ──▶ dsh-lan-proxy（独立 host:port + 来源 IP 白名单）
                              │  Host/Origin 重写为回环权威
                              ▼
                        127.0.0.1:<web 端口>（原有 Web 服务，行为不变）
```

- **来源白名单**：只放行 `allow` 里**显式配置**的 IP / CIDR（支持 IPv4/IPv6 单地址与网段），不预置任何默认 IP 或网段；回环来源始终放行（本机本来就能直连）。
- **协议全支持**：普通 HTTP、SSE（`/api` 的事件流）、WebSocket 升级（`/api/remote.mux`）全部转发。
- **零侵入**：只消费 `webServer` 服务与 `webserver/entry-url` 事件（`connection` 仅用于等待认证组合就绪），不读写别人的私有服务、不改写任何组合行，卸载即消失。额外注册的唯一路由是认证的 `GET /dsh-lan-proxy/urls`（`auth: 'required'`），供设置面板刷新带 token 的地址；没有未认证状态路由。
- **热配置**：配置即本插件组合行的 `config`（`cordis.patch.yml` 或 Settings 页面），保存后 dsh 重启该行、代理立刻按新配置重绑，无需重启 `dsh web`。
- **不阻塞启动**：绑不上去不是故障状态。VPN / Tailscale 没起、端口被别人占着时，插件只打印一行 `waiting to serve …` 并进入退避重试（接口类 5s→15s，端口类 5s→60s），地址一出现就自动接上并补一行 `bound …`；dsh 的启动与关闭都不受影响。
- **版本**：需要 dsh >= 0.2.2（登录地址改由 Token provider 通过 `webserver/entry-url` 签发）；已在 dsh 0.3.0-rc.1 和 0.4.0-rc.1 验证。配置段由行 id 派生、浏览器半用 `configForms`，这两条从 0.1.7 起就没有变过。

## 安装

方式一（推荐）：在 profile 目录安装并登记为 bundle：

```bash
cd ~/.dsh/profiles/web
npm install github:rainforwind/dsh-plugin-pack#subdirectory=dsh-lan-proxy
```

方式二：克隆后手动复制：

```bash
git clone https://github.com/rainforwind/dsh-plugin-pack.git
cp -r dsh-plugin-pack/dsh-lan-proxy ~/.dsh/profiles/web/node_modules/
```

然后编辑 `~/.dsh/profiles/web/package.json`：

1. `dependencies` 中加入 `"dsh-lan-proxy": "file:./node_modules/dsh-lan-proxy"`（防被 `pnpm install` 清掉）；
2. `dsh.profile.bundles` 数组中加入 `"dsh-lan-proxy"`（放在其他条目之后即可）。

> **本地开发建议用 `link:`。** `file:./node_modules/dsh-lan-proxy` 是复制快照，之后改工作区源码不会同步到该 profile；改用
> `dsh plugin --profile web add link:/绝对路径/dsh-plugin-pack/dsh-lan-proxy`
> 后，profile 的 `node_modules/dsh-lan-proxy` 只是软链，重新加载/重启即读取最新源码。

重启 `dsh web` 后插件挂载。**插件不预置任何默认 IP / 网段**：schema 默认 `enabled: false`；即使启用，`allow` 为空时也对外完全关闭（非回环监听 + 空白名单会拒绝启动并打印提示）。

## 配置

**dsh 0.1.7 起**，本插件的配置是组合里 `dsh-lan-proxy` 行的 `config`（行 id 即设置段名）。推荐直接用 Web GUI：

**Settings → Plugins → LAN Proxy** 标签页，或 Plugins 管理页里点开本插件条目。

手改配置文件则编辑 `~/.dsh/profiles/web/cordis.patch.yml`（热加载，保存即生效）：

```yaml
- id: dsh-lan-proxy
  name: 'dsh-lan-proxy'
  config:
    enabled: true
    host: "0.0.0.0"        # 监听地址；也可填本机某个网卡 IP，只对一个接口开放
    port: 3081             # 代理监听端口
    allow:                 # 来源白名单：按需填写，不预置任何默认网段；留空 = 不对外开放
      - 192.168.1.23       # 例：只允许某一台设备
      # - 10.0.0.0/8       # 例：某个网段（仅在可信网络这样做）
    targetHost: 127.0.0.1
    targetPort: 0
```

| 字段 | 默认值 | 说明 |
|------|--------|------|
| `enabled` | `false` | 为 `true` 时才启动代理 |
| `host` | `0.0.0.0` | 代理监听地址；填具体网卡 IP 可只暴露该接口（该 IP 必须真实存在于本机，否则绑定失败） |
| `port` | `3081` | 代理监听端口；`0` 表示由系统分配 |
| `allow` | `[]` | 来源 IP / CIDR 白名单，**无默认值**；监听非回环地址且该列表为空时拒绝启动 |
| `targetHost` | `127.0.0.1` | 被代理的 Web 服务地址 |
| `targetPort` | `0` | 被代理的 Web 服务端口；`0` 表示跟随组合中 `webServer` 实际绑定的端口 |

启动成功后日志会打印（前缀 `[dsh-lan-proxy]`，浏览器半的告警用同一前缀）：

```
[dsh-lan-proxy] listening on 100.64.0.1:3081 → 127.0.0.1:3080
[dsh-lan-proxy] allowed sources: 100.64.0.1, 100.64.0.4
[dsh-lan-proxy] LAN: http://100.64.0.1:3081/?token=<进程令牌>
```

把打印出来的 `LAN:` URL 在远程设备上打开即可完成认证（与本机 URL 使用同一套 `?token=` 换 cookie 机制）。token 不是本插件自己拼的：它向组合里的 Token provider 声明「我要这个 LAN 权威的入口 URL」，由 provider 签发后再原样打印，因此进程令牌始终只有认证插件持有。绑不上时不是故障状态：`waiting to serve …` 打印一行后进入退避重试，地址一出现即补一行 `bound …`。

> **升级提示**：dsh 0.1.7 取消了旧版 `~/.dsh/settings.yaml`，其内容会被自动改名归档为 `settings.yaml.imported`。旧版本写入的 `lan-proxy:` 段对应不上新的行 id，需要按上表改写到 `cordis.patch.yml`（或直接用面板重新填一次）。
>
> **dsh 0.2.2 起的登录 URL**：`connection.authenticatedUrl` 已被移除，令牌验证与 HTTP 登录交换迁入 `@deepseek-ai/dsh-host-authentication-token`。本插件 1.2.0 起改为消费 `webserver/entry-url`：Token provider 会把 `?token=` 追加到请求的基地址上并保留其权威，所以 LAN 地址、端口和路径都由本插件决定，token 仍由 provider 签名。没有挂载 Token provider 时插件正常启动，只跳过带 token 的地址并打印一行提示。

## Settings 面板（无需手改配置文件）

插件附带浏览器半（`client/client.js`），在两处提供同一个配置页面（dsh 0.2.3 起；旧的“设置 → 插件”标签页 slot 已被上游删除）：

- **Settings → “LAN Proxy”**（`settings.section` 页面·设置侧栏直接进入）；
- **Plugins 页 → 本插件 bundle 行上的 Configure 控件**（`plugins.row.config`，键为 `dsh-lan-proxy#dsh-lan-proxy`，打开即同一张表单）。

表单覆盖上表全部字段（`allow` 是每行一个 IP / CIDR 的多行文本框）：

- **本地暂存**：改动先作为草稿留在浏览器里，标题旁出现 *未保存* 标记；**保存** 落盘（写入带 revision 栅栏，若配置在别处被改过会**拒绝保存并提示冲突**，不覆盖旧值），**放弃** 丢弃草稿，**恢复默认值** 回到插件默认值（`enabled: false`、`allow: []`）。
- **保存即热生效**：dsh 重启该行 fiber，本插件按新配置重新绑定监听地址与白名单，无需重启 `dsh web`。
- **白名单校验**：逐行用与宿主一致的 IPv4 / IPv6 / CIDR 解析器校验，非法行立即标红并阻止保存；面板**不预置任何默认 IP / 网段**，名单留空仍等于对外关闭。
- **只读提示**：dsh 的设置只在本机回环页面落盘——通过代理 / 局域网 URL 打开的页面是进程内只读（表单会提示）。请在本机浏览器里修改。
- **带 token 的 LAN 地址**：页面底部列出当前绑定实际暴露的地址（`0.0.0.0` 会列出所有非内部 IPv4，具体地址只列自己），每个地址带一个**复制**按钮。URL 由 Token provider 按本插件声明的 LAN 权威签发。Web 页面从认证首页的 index 注入读取；Desktop 外壳的应用文档来自打包的静态 index、不执行 Host 注入，因此卡片同时会拉取认证的 `GET /dsh-lan-proxy/urls` 并在打开面板时自动刷新，不需要手动重载。token 属于当前 Host 进程，重启后会变化，修改监听地址或端口后刷新页面即可更新。
- **悬停看二维码**：鼠标移到地址上（键盘 `Tab` 聚焦、或点击也可以）会弹出该地址的二维码，手机相机直接扫，不用手敲 60 多个字符的 token。二维码在浏览器里**本地生成**（自带编码器，不联网、不引第三方脚本），因此手机所在网段没有外网也能扫；token 也不会被送到任何外部服务，这点和"复制按钮"一致。
- 中英文文案走 dsh 的 locale 服务（`zh` / `en`），跟随界面语言切换。

## 工作原理与安全说明

1. **Host/Origin 栅栏**：DSH 的 `/api` 要求 `Host` 是回环或受信权威，且附带的 `Origin` 必须等于 `Host`。代理把转发请求的 `Host` 重写为回环目标权威；`Origin` **仅当等于请求方原始权威（即同源流量）时**才一并重写，跨站 `Origin` 原样转发，由 DSH 自己的栅栏拒绝（测试覆盖该行为）。
2. **认证 cookie 按权威绑定**：cookie 的名字与签名都绑定服务端看到的权威。代理对所有请求统一重写为同一个回环权威，整个会话的 cookie 校验因此保持一致；访问控制的第一道闸仍然是来源 IP 白名单。
3. **扫码登录与 `SameSite`**：dsh 下发的会话 cookie 是 `SameSite=Strict`，这对回环页面是正确的——那里每次导航都是同站。但扫码这个动作恰恰不是：二维码由**另一个应用**（相机、聊天软件、DSH 客户端）打开，浏览器把这次顶层导航判定为跨站发起，于是**不发送** Strict cookie，请求到达时没有任何凭证，dsh 直接返回 401。表现为"扫码进不去、但地址栏手动粘贴或刷新就正常"——因为后两者是同站导航。
   代理因此在转发响应时把这一个 cookie 的 `SameSite` 改写为 `Lax`：Lax 允许**顶层 GET 导航**携带 cookie（正是扫码这条路径），仍然拒绝跨站子资源与 POST；它也正是 Chrome 现行的默认值，Strict 是其上加的一道严格化。**访问控制不受影响**——能不能到达代理由来源 IP 白名单决定，这个改写只决定"已经通过白名单的请求要不要带上它自己的 cookie"。直连回环地址时不经过代理，cookie 仍是 `Strict`。
   > 注意：`SameSite` 是**随 cookie 存储**的属性，所以旧 cookie 需要被新 cookie 覆盖才会变成 Lax——升级后先用带 token 的完整地址成功打开一次即可（token 兑换会重新下发 cookie）。
4. **认证覆盖范围**：DSH 对 `/api` 与首页有认证，但部分静态文件与个别插件自行注册的路由本身不带认证——它们也会经代理暴露给白名单内的设备。请把 `allow` 收窄到你控制的设备（Tailscale 场景下配合 tailnet ACL），不要对不可信网段开放。
5. **白名单之外的来源**：HTTP 返回 403，升级连接直接拒绝；白名单校验同时作用于普通请求和 WebSocket 升级。
6. 代理不会改写响应体、不会注入任何额外逻辑，DSH 侧看到的请求与"从本机直连"等价（额外附带 `X-Forwarded-For/Host/Proto` 便于审计）。

## 测试

```bash
cd dsh-lan-proxy
node test/run.mjs      # 代理核心：白名单、重写、转发、拒绝
node test/client.mjs   # 浏览器半：模块装载 + 面板状态机（草稿/保存/冲突）+ 二维码编码
```

覆盖：白名单匹配（IPv4/IPv6/CIDR/映射地址/回环）、非法配置拒绝启动、暂时性绑定失败的退避与自动恢复（端口被占 → 释放后自行接上）、Host/Origin 重写与跨站不放行、HTTP 透传、SSE 流式转发、WebSocket 升级转发与拒绝、403 拦截；客户端模块在打桩的 `window.__ModuleLoader__` 下装配，覆盖行 id 表单绑定、两个插槽的注册、暂存、revision 栅栏保存、冲突提示、Discard/Reset、白名单行校验、index 注入的 LAN URL 解析，以及二维码的版本选择、定位/校正/时序图形、version 信息块与 PNG 容器。

二维码编码器是这份代码里唯一"自己实现协议"的部分，所以它另有一层外部验证：编码结果与 Python `qrcode` 库逐模块比对过 1–213 字节的全部载荷（覆盖 version 1–10 与每种分块/纠错组合），并由 OpenCV 的 `QRCodeDetector` 真实解码回来。这两步需要额外依赖，因此**不在** `node test/client.mjs` 内，按需手动跑：

```bash
python3 -m venv /tmp/qrcheck
/tmp/qrcheck/bin/pip install pillow qrcode opencv-python-headless
/tmp/qrcheck/bin/python test/qr-decode.py   # 渲染 → 独立解码器还原，逐一比对 URL
```

（测试直接 import 插件源码，需要能解析 `@deepseek-ai/schemastery`；在 profile 内运行，或临时软链该包到本地 `node_modules/`。）

## 卸载

从 `dsh.profile.bundles` 移除 `dsh-lan-proxy` 条目、删除 `dependencies` 中的条目与 `node_modules/dsh-lan-proxy` 目录，重启 `dsh web`；`cordis.patch.yml` 中的 `dsh-lan-proxy` 行可一并删除。
