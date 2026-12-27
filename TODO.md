# dsh-doc-review 多项目适配 TODO

状态：v1 已完成 · 2026-12-26

这份 TODO 同时是 DSH「文档 Review」的试验文档：在 DSH 侧栏 **文档 Review → 项目
dsh-plugin-pack → 文档「dsh-doc-review 多项目适配 TODO」** 里选中文字，添加批注。
它由 `tools/build_todo_review.py` 排版为
`docs/architecture/review/todo-review.html`；notes 在 `docs/reviews/todo.json`。
review server 由 zyagent 的 `tools/doc_review/server.py --root
/Users/zhou/workspace/dsh-plugin-pack` 启动（本机端口 12628）。

## 交互目标

- 全局「文档 Review」入口不变；点进去有**项目上下文**，不再把全部项目的文档扁平成一颗下拉。
- 入口默认：有上次状态就恢复「上次项目 + 上次文档」；没有就打开项目列表（Review Center）。
- Review Center：项目卡片显示名称、文档数、未解决 note 数；点项目进入该项目的文档。
- 顶栏始终能看出来：`所有项目 / 项目 / 文档 / 通知目标`，并且能随时切项目或切文档。
- 切项目优先恢复**该项目的上次文档**；没有记录则先显示该项目的文档列表/第一选择。
- 切文档或切项目要清掉旧 selection、compose、notes 列表状态，避免 A 的 note 写进 B。
- 某个项目的 review server 挂了只在项目卡片报错，不阻塞其它项目。
- 保存 note 仍唤醒当前主视图会话；通知 chip 显示会话，项目上下文在顶栏可见。
- 390px 下：侧栏 drawer 后仍能走 project → document；底部 note sheet 不回归。

## 本轮实现清单

### review server / CLI

- [x] `server.py` 支持 `--root`，同一份代码可服务 dsh-plugin-pack 的 TODO review
- [x] `cli.py` 支持 `--root`，agent 可从 dsh-plugin-pack 读 notes / set / delete
- [x] 在 12628 起 dsh-plugin-pack 的 review server；zyagent 12627 保持运行
- [x] `docs/reviews/todo.json` 与 `docs/architecture/review/todo-review.html` 能被 discover

### Host plugin

- [x] config 支持 `projects: [{id,label,reviewServerUrl,repoRoot}]`，旧 `reviewServerUrl/repoRoot` 仍可用
- [x] `GET /projects` 返回每个 project 的 docs + counts；server 不可用时不整体 500
- [x] 新路由 `/projects/<id>/docs/<slug>...`；旧 `/docs/...` 作为第一个项目兼容
- [x] note 的 followup 文本带 project label 与 repoRoot；旧 `slug` 通知链不回归
- [x] 拒绝非法 project id / 未知 project

### Client

- [x] Review Center 项目列表（名称、文档数、未解决数、错误态）
- [x] 顶部`所有项目 / 项目 select / 文档 select`；点击「所有项目」回中心
- [x] slug 状态按 project 分开存 localStorage；每个项目记自己的上次文档
- [x] 切换后旧 review/doc/selection/compose 不串；doc selector 只含当前项目
- [x] 通知目标可从顶栏选择：Auto（当前主视图会话）/ 不通知（仅保存）/ 其它会话；其它会话按项目（cwd）分组且默认收起，展开 6 条分页（组内更新时间倒序）；按 project 记 localStorage；项目上下文在标题/breadcrumb 可见
- [x] 390px 精确视口不回归

### 测试 / 交底

- [x] host 测试覆盖 /projects、按 project 路由、未知 project、legacy 路径
- [x] model 测试覆盖项目 followup 文本与 projects 归一化
- [x] 真实 UI 验证：项目切换、文档切换、note save/resolve/delete（测后清理）
- [x] README / 设计说明 / plan（zyagent）记录；两个仓库都提交

## 非目标（先不做）

- 跨项目聚合 inbox / 搜索
- 每项目独立 session 绑定或权限隔离
- 项目自动发现（先手写 projects config）

## 追加：任务树双 view（2026-12-26）

- [x] 决定：一个插件、两个内部 view；共享 project/auth 壳，不共享 notes 模型
- [x] Host：`/projects/<pid>/plan/tree`、`/plan/node/<nodeId>`（只读、source path 防越界）
- [x] Client：Documents / Task tree 切换、搜索、kind filter、展开折叠、节点详情、证据链接、子节点
- [x] 跨 view：node 的 review html link → Open in Document review → ui-data-foundation
- [x] 20 项 node 测试；live 1454 + 390×844；dsh-plugin-pack 无树空态

## 追加：agent 可发现 + 无 shell notes 工具（2026-12-26）

- [x] Host tools：`doc_review_list`、`doc_review_get`、`doc_review_set_status`
- [x] runtime skill `doc-review`（工具说明/工作流）
- [x] followup 文案切换到工具，不再要求 CLI/shell
- [x] 23 项 tests；live list/get/set_status 通过

## 追加：agent 自主 create / delete / read（2026-12-26）

- [x] `doc_review_read_document`：article text map / path / paging
- [x] `doc_review_create`：quote → Host 算 start/end/prefix/suffix → open note；重复需 occurrence
- [x] `doc_review_delete`：定位后 DELETE；正常处理用 set_status resolved
- [x] 27 项 tests；live create → get → UI Jump → delete + 时间戳恢复
- [x] 2026-12-26：UI 添加 review 文档（Add document + preflight）

## 追加：Add document 对话框（手机 / Tailscale，2026-12-26）

- [x] Documents 顶栏 Add document；file input / 粘贴 HTML / slug 自动 / Check / Add
- [x] Host `_preflight` + `_add`：reviewable、2MiB、slug 冲突、wx 不覆盖、path guard、script warning
- [x] 保存后 `/projects` 刷新并自动选中新文档
- [x] 29 tests；1454 + 390×844 via Tailscale 通过：File.text → preflight → add → 选区 → 批注 → 删除
- [x] 测试临时 HTML/notes JSON 清理，UI 回 4 docs / ui-data-foundation
- [x] 2026-12-27：文档重命名 / 替换 HTML / 删除（server lock + Manage 弹层）；30 Node + 3 Python tests；1454 + 390/Tailscale live

## 追加：文档管理（2026-12-27）

- [x] server.py：rename_document（HTML+notes JSON 迁移，doc 字段更新）、replace_document（原子替换，notes 保留）、delete_document（同删 notes）
- [x] Host：`_rename` / `_replace` / DELETE 路由 + replace preflight 模式
- [x] Client：Manage document 弹层（Rename、Check replacement、Delete 二次确认），手机 bottom sheet
- [x] 30 Node tests + 3 Python tests；1454 与 390×844 via Tailscale rename→replace→delete 通过
- [ ] 后续：实体手机真机；undo/审计；旧 slug 外链重写

## 追加：Android 真机四问题修复（2026-12-27）

- [x] Document 下拉换成自定义 in-page picker（不再用 Android 原生大列表）
- [x] compose 保存按钮裁切：mobile sheet data-compose 90% + overflow hidden + safe padding
- [x] Add document「项目文档（电脑上）」：`_project-files` / `_project-file`，主机 docs/**.html 候选 + 路径框
- [x] compose 可见「不通知 — 仅保存」checkbox（与 Notify 状态一致）
- [x] 31 Node tests；390×844/Tailscale 复测；临时文件清理回 4 docs
- [ ] 用户手机再做一次修复后真机确认（软键盘/触摸/safe area）

## 追加：手机紧凑页头（2026-12-27）

- [x] ≤700px 隐藏 kicker/subtitle；title + 文档/任务树 tabs 同行；gap/padding 压缩
- [x] Refresh 移到 Document 同行（390 三行控件；桌面顺序也更合理）
- [x] 390×844 实测 header 159px / body 637px / sw=390；桌面不变

## 追加：DSH 0.4 升级后 Review 不可用（2026-12-27）

- [x] Host 声明 `inject = ['webServer','tools','skills']`，避免 0.4 早 apply 时 early return 跳过 tools/skill/路由
- [x] 新增 inject 回归断言；32 Node tests + 3 Python tests
- [x] 重启两个 standalone review server（12627/12628）；UI 恢复 4 docs、notes 可读
- [ ] 完整退出/冷启动 DSH 后再确认一次

## 追加：Review 服务器进程管理（2026-12-27）

- [x] Host `lib/servers.js`：状态探测（`/api/reviews`，1.5s）、detached 启动、PID/日志、SIGTERM→SIGKILL、外部进程 `lsof`/`ss` 发现与命令行校验
- [x] 路由 `GET /servers`、`GET /projects/<pid>/server`、`POST .../server/start|stop`；配置 `projects[].server {script, python, args}` 与 `serverStateDir`
- [x] Client 页头「服务 n/m」状态点 + 服务器弹层（URL/PID/状态/启停）；390 下按钮与 tabs 同行，header 仍 159px
- [x] 34 Node tests；桌面 + 390 实测；两个服务器已由插件启动（PID 32389/32200，12627 4 docs、12628 todo）
- [ ] 完整重启 DSH 后确认 detached server 继续运行

## 追加：任务树手机端主从布局（2026-12-27）

- [x] ≤700px：列表模式（搜索+计数、横向滚动筛选、树占满）与详情模式（隐藏工具条/树，40px「← 任务树」返回条，详情占满）
- [x] 点节点自动进入详情；返回条、已激活「任务树」tab、切视图/项目都会回列表
- [x] 390×844 实测：list header 83/toolbar 81/tree 632；detail 673px（y171→844）；`innerWidth=clientWidth=scrollWidth=390`
- [x] 桌面面板 999px 回归：搜索、树、详情同时显示，无返回条；34 Node + 3 Python tests
- [ ] 手机横屏（>700px 宽）仍为原堆叠布局，如需可再开短屏断点

## 追加：任务树只读 agent surface（2026-12-27）

- [x] 澄清：Task tree 原本只有 UI 只读 view，未注册 agent tool/skill 属于 v1 边界，不是注入缺失
- [x] 新增 `plan_tree_list`（project/kind/query；节点摘要、父子、source；无树 `available:false`）与 `plan_tree_get`（nodeId → 元数据 + 完整 Markdown）
- [x] 新增 runtime skill `plan-tree`；apply 注册 8 个 tools + 2 个 skills
- [x] 只读：只调用 `readPlanTree`/`readPlanNode`，不写 plan、不运行 gen.py；36 Node tests
- [x] live：本会话出现两个工具与 `plan-tree` skill；zyagent query P3.4.8 命中 1/40；get 返回完整 Markdown；dsh-plugin-pack `available:false`
- [x] 2026-12-27 后续：节点 feedback notes、结构化写回与显式 gen.py 触发已实现（见下）；任务正文编辑与 doc→task 反向关联仍不做

## 追加：任务节点 feedback notes（2026-12-27）

- [x] 独立存储 `plan/feedback/<nodeId>.json`，由 `tools/doc_review/server.py` 单写者加锁原子写；节点存在校验、text ≤8000、删除最后一条清理空文件；不进入 tree.json、不改任务状态
- [x] Host 路由：GET project/node feedback、POST note（server notify:false + 当前会话 followup）、status、DELETE
- [x] Agent tools：`plan_feedback_list/get/create/set_status/delete`（agent 创建不通知）；`plan-tree` skill 更新
- [x] Client 节点详情 Feedback 面板（Open/Resolved/All、Resolve/Reopen/Delete、不通知 checkbox、通知提示、计数/toast）
- [x] 38 Node tests + 5 Python doc_review tests；真实 HTTP/工具/headless UI（1454 与 390）验证；测试 note 清理

## 追加：结构化节点写回 + 安全再生成（2026-12-27）

- [x] `tools/plan-tree/write.py`：仅 state/status/cleanup/reviewed；etag 冲突 409；fcntl 锁 + 原子写；gen.py + --check；四产物快照与失败回滚；显式 regenerate
- [x] Host GET `/plan/node` 增 frontmatter/etag；POST `/plan/node/<id>`、POST `/plan/regenerate`；工具 `plan_tree_update` / `plan_tree_regenerate`；skill 更新
- [x] Client Edit node 弹层（四字段预填）+ Regenerate 按钮；保存 toast 与刷新；390 编辑 sheet 390×461、反馈面板 353×396、宽 390
- [x] 真实修改 P3.4.8/P0 状态 → gen 生成 → 冲突/还原 → 数据 diff 空、`gen.py --check` 40 nodes/715 logs；4 个 writer 测试
- [x] 修复手机点已选中节点卡 Loading（同 id 保留已加载节点）
- [ ] 仍不做：节点正文/id/parent 编辑、自动提交 git、读取时隐式生成、live 通知（UI 用不通知路径；followup 分支有单测）

## 追加：批注/反馈保存快捷键（2026-12-27）

- [x] 文档批注 compose：Command+Enter（Windows/Linux 为 Ctrl+Enter）提交 Save note；普通 Enter 换行；IME 组合中不触发
- [x] 节点 feedback compose 复用同一快捷键；桌面显示 `⌘/Ctrl + Enter` 提示，coarse pointer 隐藏；Save 按钮带 title 与 `aria-keyshortcuts`
- [x] headless live：Meta+Enter 保存文档批注（Notes 12→13，随后删除并还原 notes JSON）；Ctrl+Enter 保存节点反馈（随后删除）
- [x] 38 Node tests 通过（Client-only 改动，无新增测试数）

## 追加：任务树状态配色（2026-12-28）

- [x] 左侧目录按七类状态显示彩色圆点 + 3px 左侧色条 + kind tooltip；默认 done 绿/active 蓝/confirmed 青/partial 紫/open 黄/paused 灰/other 橙，未知归 other
- [x] Task tree 工具栏新增 Colors 按钮：弹层逐项 color picker + hex 显示 + Reset defaults；即时生效
- [x] 配色保存在本浏览器 `localStorage['zyagent.docReview.planKindColors']`（JSON 七键，非法值回落默认），不改 plan 文件
- [x] headless live：默认色、Done→#ff00aa 即时生效、刷新后持久化、恢复默认；390×844 工具栏仍 81px、弹层 390×494、`innerWidth=clientWidth=scrollWidth=390`
- [x] 38 Node tests（Client-only，无新增测试数）

## 追加：状态筛选按钮颜色与文字自动对比（2026-12-28）

- [x] 筛选 chip 与左侧目录同源：按 kind 使用状态色底；`All` 保持中性；title 显示 `label · #hex`
- [x] 自动文字对比：WCAG 相对亮度 + 黑/白对比度比较，亮色→黑字、深色→白字；自定义配色即时重新计算
- [x] 选中 kind chip：加粗 + 2px inset ring（使用该 chip 的 ink 色，始终与底色高对比）；未选中不加 ring
- [x] headless 1454 实测默认色/黑字、Done 选中样式、#111827 自动白字、#fde68a 自动黑字、恢复默认；390 下 toolbar 81px、筛选行横向滚动、sw=390
- [x] 38 Node tests（Client-only，无新增测试数）
