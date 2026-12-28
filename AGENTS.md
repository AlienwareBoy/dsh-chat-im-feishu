# AGENTS.md — @alien/dsh-im-feishu

给在本仓工作的 Agent / 协作者用。需求变更时**必须**同步更新本文「当前需求与状态」和本机 `.cursor/rules/` 里相关规则；不要只改代码不改规则。`.cursor/` 仅本地、不进公开远程。

细则铁律见（本机）：

- `.cursor/rules/dsh-im-feishu-lessons.mdc`（诊断 / 重启 / 误判）
- `.cursor/rules/feishu-card-json-v2.mdc`（卡片 schema）
- `.cursor/rules/alien-buddy-ux.mdc`（过程卡轻、结果卡重；本机工作台与 Desktop 设置页分开）
- `.cursor/rules/requirement-iteration.mdc`（需求迭代时如何改本文件）

冲突优先级：**飞书官方文档 > 本仓 lessons/rules > AGENTS 当前状态 > 聊天临时说法**。

## 写代码前后必须做的事

1. **先回读，再写代码。** 每次编码先读本文件，再列出本机 `.cursor/rules/*.mdc`，读完所有 `alwaysApply: true` 和本次改动涉及的规则；不能凭上次聊天记忆代替。收尾对照这些规则逐项回查。规则仅本地保存，缺文件不能当作已读；换机器时本节仍然生效。
2. **从导航找职责。** 先从 [lib/README.md](lib/README.md) 找到模块 README 和函数地图，再决定在哪里修改。新增、移动、重命名函数须同步模块 README，写明函数、所在文件、用途；新增模块须从总导航可达。
3. **按职责拆函数。** 一项决策只有一个入口。并列分支抽成命名策略，写清匹配顺序和兜底；I/O、状态持久化和页面渲染不要混进路由策略。设计模式必须解决实际问题，不为凑模式一函数建一文件。
4. **手写脚本不超过 500 行。** 新脚本适用；已有超限文件只允许必要接线或修复，新增独立职责必须拆出。不得靠压成一行规避限制。生成的 bundle 不计入。会话路由目录（含子目录）已有自动行数检查；其他模块不能因此宣称已有全仓自动门禁。
5. **提交前验证。** 对照函数地图检查真实入口，运行受影响测试；改会话绑定必须验证同话题复用、不同话题隔离。改侧栏 UI 必须提供可打开的预览，注明是否验证过飞书客户端。

---

## 这是什么仓库

- 包名：`@alien/dsh-im-feishu`（飞书专用 DSH 插件）。
- 公开仓：`https://github.com/AlienwareBoy/dsh-chat-im-feishu.git`（默认分支 `master`）。**对外文档与 README 不要写其它托管地址。**
- 本地工作副本常见路径：`~/Desktop/dsh-im-feishu`（以本机实际为准）。
- 只保留飞书渠道；其他 IM 渠道不在本包构建范围。


---

## DSH 运行环境（本机 Desktop）

| 项 | 值 |
| --- | --- |
| 宿主 | DeepSeek Harness Desktop（Electron），**不是**飞书 App，也不是 trocks Docker |
| Profile | `desktop` → `~/.dsh/profiles/desktop` |
| 插件安装位置 | `~/.dsh/profiles/desktop/node_modules/@alien/dsh-im-feishu` |
| Vendor tgz | `~/.dsh/vendor/alien-dsh-im-feishu-<version>.tgz` |
| 飞书集成数据 | `~/.dsh/integrations/dsh-feishu/`（凭据、bot 状态、debug） |
| 过程卡 debug | `~/.dsh/integrations/dsh-feishu/step-card-debug.ndjson` |
| CLI | `dsh`（`~/.local/bin/dsh`） |

### 生效方式（铁律）

1. 本机试用用 `npm run pack:beta`；正式发布才按验收结论调整版本并用 `npm run pack:stable`。脚本隔离构建，已存在的包不覆盖。
2. 把 desktop `package.json` 依赖指到新 tgz，再在 profile 目录 `pnpm install`
3. **完全退出再打开 DeepSeek Harness**（插件已 `require`，不会热更新）
4. 核对已装版本：`node_modules/@alien/dsh-im-feishu/package.json` 的 `version`

Docker / 容器部署「重启容器即生效」**不能**套用到桌面 Electron。

---

## 产品形态（已定案，勿再摇摆）

1. **过程卡轻量 + 结果卡 Alien Buddy**（双消息）。过程卡不要紫头品牌壳；不要把过程卡 morph 成结果卡。
2. 话题内回复必须 `reply_in_thread: true`。
3. Card JSON **2.0**：禁止臆造字段 / 非法枚举；先读 ErrMsg 再改。
4. 实时过程展示：**硬编码** `streaming_card`；设置页不再提供「任务过程展示」四模式切换。
5. 「当前工作区」文案 → **Harness 仓库**。
6. 引擎切换：飞书 `/mode` 卡片（DeepSeek / Cursor / Codex）。DeepSeek 走 harness 模型；Cursor 走本机 `@cursor/sdk`（需 `CURSOR_API_KEY`）；Codex 走本机已登录 CLI，可选模型来自 `codex debug models`。下一条消息或 `/new` 在 Harness 仓库目录新建对应会话。
7. **补全权限**：点击后**只**用本机默认浏览器打开  
   `https://open.feishu.cn/app/{appId}/auth`（Lark 用 `open.larksuite.com`）。  
   **不要**展开设置页内嵌指引面板、不要展示裸 URL、不要加「收起」等额外内容。  
   无 `appId` 时才回退旧扫码 repair。  
   **新建**机器人时直接打开当次飞书确认页，创建请求预填权限、消息事件与卡片回调；平台侧仍可能要审批、创建版本并发布。手动填 AppId/Secret **无法**代租户开通权限。
   **事件订阅 / 卡片回调**不是权限 scope，勿在「开通权限」搜索框里搜。
8. 设置页 IA：飞书-only，**去掉**「飞书 / 通用设置」左侧 rail；「通用设置」按钮放在标题栏「会话记录」旁（可切换返回机器人列表）。
9. 单 bot **执行引擎**：设置卡内 DeepSeek / Cursor / Codex 下拉；选引擎后再下拉选模型。不再单独展示「模型与思考强度」或 Agent Preset。Cursor 发送走本机 `@cursor/sdk`（**不**进 DeepSeek Harness 会话，故 Desktop 左侧与 DSH 看不到思考/工具；飞书仍有轻量过程卡 + 最终答案）。密钥：未配置/过期时 input+确认并保存本机；已配置后直接模型下拉。设置卡在选 Cursor 时必须展示上述说明。Codex 使用本机已登录 CLI 与所选模型，只读访问 Harness 仓库，独立于 Harness 会话；设置卡在选 Codex 时必须展示上述说明。
10. Bot 展开卡保留：**Harness 仓库（独立样式）/ 执行引擎 / 会话模式**；底部仅「检查连接 / 补全权限 / 移除接入」。
11. Bot「更多设置」页签仅保留：**通用（排队/插话）/ 访问设置 / 会话目录 / 群聊 / 指令面板**。已删除「投递设置」「绑定 DS Bot」「语音交互」，以及通用里的投递内容三开关与过程卡展开开关。

权限清单源码：`src/channels/feishu/permission-guide.mjs`（与 `REQUIRED_TENANT_SCOPES` 同源）。

---

## 当前需求与状态

- 2026-12-28：工作台设计目录在 `app/design/`。本机统一界面按清单计 11 页；Desktop 设置 12 页、飞书卡片 2 张另计，合计已设计界面 25。后续改工作台样式只动 `app/`，并回写这份清单。
- 2026-12-27：本机工作台与飞书标签。每个已接入机器人的私聊默认挂「工作台」；已加入的群按机器人分开挂「工作台·机器人名」，避免多个机器人互相覆盖同一个标签。地址是稳定本机端口 `/alien-buddy?bot=<机器人编号>`。私聊编号记在本机，宿主重启后仍按这份记录补挂。标签在飞书里内嵌打开。桌面端会话页来源是 `native-resource:`，页面不能再写 `frame-ancestors` 限制；只放行飞书网站域名或客户端内部来源，都会变成 `ERR_BLOCKED_BY_RESPONSE`。本机统一界面在 `app/`，栏目是概览、会话、群聊、文件、技能、工作流、文档，每个机器人只读自己的工作区。Desktop 插件设置页继续单独存在，不和这套界面混用。会话详情仍走飞书登录。手机打不开 `127.0.0.1`，本机飞书桌面端可以打开。已有应用要补 `im:chat`、`im:chat.tabs:read`、`im:chat.tabs:write_only` 并重新发布后，标签才能挂上；缺权限或群只允许管理员改标签时跳过该会话，不影响收发消息。还没有和主人产生过私聊的机器人，要等这次私聊出现后才能挂标签。
- 2026-12-27：忙碌跟进默认插话。未单独选择时，各机器人按插话处理；只有明确选排队才写入 `queue`。话题内后续消息带着的 parent/root 不算用户引用，当前任务还在跑时并进这一轮，不另开一张启动过程卡。人看结果卡即可，完成时的额外 @ 文本只发给机器人。设置页「产品首页」打开稳定本机地址，由该端口直接返回首页。
- 2026-12-27：飞书执行引擎增加 Codex，与 DeepSeek / Cursor 并列。模型目录从本机 Codex CLI `debug models` 读取，只展示 `visibility=list` 的项，并始终提供「跟随 CLI 默认」。具体模型通过 `--model` 传给 CLI；选 auto 时不传该参数。切换引擎或 Cursor/Codex 模型后，下一条消息新建 Codex 线程。不改 1.2.14 的话题隔离、Alien Buddy CLI、仓库绑定和加急投递。
- 2026-12-25：仓库选择沿用执行引擎的设置卡样式；同一窗口仅一个选择弹层。重开置顶已选仓并回显各分支；首屏和后续仓库按页取，账号清单按绑定和凭据状态缓存 30 分钟，手动刷新立即重检。实际读仓授权独立核验。
- 2026-12-25：日常修改不升正式号。交付试用用独立 beta 包，源码与现有正式包保持原版本；验收且明确发正式版时才更新正式号。两类包不能互相覆盖。

- 2026-12-25：Desktop「代码仓库」标题旁仅一次显示平台核实的当前 agent 账号。下拉搜索、多选该账号的仓库，每仓选一个分支，可清空；检测、保存不刷新页面。配置选择不依赖读仓服务，也不等于授权，不重复展示登记/权限标签。
- 2026-12-25：本 agent 的平台仓操作跟随其绑定账号，不设全局只读。仓库/文件增删改查、分支和 MR/PR 由平台按令牌、仓库角色和分支保护裁定。只接受受信任私聊操作者，本 bot/app/agent/工作区选择，不能换身份；多选需指明目标。总控跨 bot 查阅仍只读。

- 2026-12-25：旧版隔离读仓缓存和跨 bot 查询继续使用项目登记、签发范围和独立读凭据；这不是 agent 自己在代码平台的权限模型。平台操作与缓存分离。

- 2026-12-25：Desktop 主操作仅「接入机器人」。官方页可新建或选择有管理权的已有应用，进入前提示原事件回调可能受影响；手动凭据仅作接入过程中的备用。CLI `bot-connect` 与兼容名 `bot-create` 共用同一流程。相同 App ID 复用本机 botId、工作区、会话和访问设置；保留文档、表格、IM 和回调的默认申请，不把申请当成已授权。
- 2026-12-25：已接入机器人列表使用紧凑行和各应用的真实头像；图片不可用时显示名称首字。沿用原有详情和操作。飞书回合可按机器人身份读文档、批量查表与幂等新增台账。群历史按页批量加载附件，保留原有分页及字节上限。妙搭是可选的台账入口，机器人运行不依赖妙搭。

- 2026-12-24：浏览器首页、会话和文档共用星图导航。会话定位到 #current 时仍可点「产品首页」；两类子页进入首页都保留原轮次。

- 2026-12-24：Alien Buddy 本机站点以产品首页为根，会话和 Markdown 是子页；Desktop 机器人设置、通用设置、会话目录和正文共用品牌视觉，完整标识按需展开，原有权限与操作保留。

- **2026-12-24 Bridge 全量拆分**：`src/channels/feishu/bridge.mjs` 是兼容门面；内部逻辑按职责进入同级 `bridge/`，函数显式接收每实例上下文，方法间用 ES 模块显式导入。总入口从 lib/README.md 查找，门面和各手写模块均受 500 行限制。

- **2026-12-24 编码规范**：以上五条为全项目编码约束，本机同步规则为 `.cursor/rules/project-engineering.mdc`。

- 2026-12-24：话题模式下私聊普通提问无需 @；新话题从首条消息独立绑定，同根追问保持原绑定。旧混合会话不自动迁移。路由策略和索引见 lib/sessions-router/；侧栏 UI 源码单独放 browser/。

- 2026-12-24：沉淀先发同话题总结草稿，仅原发起人确认当前版本才写记忆；回复草稿可修订。结果回答引用的工作区 docs/ Markdown 文档在已验证的本机会话侧栏预览。

- **2026-12-24：机器人 CLI**。包提供 唯一命令 `alien-bot-cli`，按命令域维护策略和 hooks；宿主校验真实会话来源，平台专属命令必须区分已接入与不可用。入口与函数索引见 [CLI 指南](docs/bot-cli.md)。

> **每次需求更新：改本节日期与条目，并同步 `.cursor/rules/`。**

- **结果卡存储**：详情沿用原轮次；沉淀默认使用回答机器人工作区已有的月度记忆。显式配置的外部适配器优先，失败不改投其他目标。旧版插件 SQLite 回执不能证明已写入机器人记忆。
- **2026-12-24 结果卡展示**：左下角不显示裸 Open ID；用户缺姓名时用原生人员组件。耗时独占标题行最右，默认正文色，无标签底色；秒、整分、小时和剩余分钟。
- **2026-12-24 会话与记忆**：网页链接默认飞书侧栏，系统设置和授权入口不变。详情按真实结果定位、用户左机器人右；沉淀追加到回答机器人的仓库月度记忆，不回退插件数据库。发起人缺姓名按原消息及身份回查。
- **结果详情身份与正文**：使用当前应用的飞书 OAuth 身份，已验证的查看者直接进入；未登录时官方登录并回到原轮次。无人工配对。结果展示原回答，长文分段投递，不用“完整内容见详情”替代正文。
- **2026-12-24 应用补配**：每个新旧机器人接入时用自身应用身份增量登记固定 OAuth 回调；仅修改该 URL，不替换既有配置。已生效跳过，失败不阻塞 IM；`alien-bot-cli app-config-ensure` 可显式重试。
- **版本**：正式基线 `1.2.14`，本机 Desktop 试用 `1.2.15-beta.8`。源码清单保留正式号，已装 node_modules 反映当前渠道。
  - 修复中文括号前的飞书文档链接嵌套，以及宿主重启后结果卡端口失效。
- **2026-12-24 结果卡耗时**：统一用英文单位，如 2s、2m、2h、1h59m；满一分钟不显示秒。
- **分支意图**：`main` — 飞书 Alien Buddy 插件；更多设置页签已瘦身（删投递设置 / 绑定 DS Bot / 投递内容与过程卡展开开关）。
- **已完成**
 - 飞书-only 包与 Alien Buddy 结果卡
 - 过程卡硬编码 streaming；去掉上下文增强配置面
 - `/mode` 引擎卡片与回调骨架；设置页「执行引擎」内嵌 DeepSeek/Cursor/Codex 模型下拉（去掉旧「模型与思考强度」与 Agent Preset）
 - Cursor 引擎真实发送：`@cursor/sdk` Agent.create/resume/send，偏好切换后下一条消息新建会话
 - Cursor 密钥 UX：未配置/过期时 **input + 确认**，校验后写入本机 DSH 凭据库；已配置后只显示模型下拉，不再出现 input（过期才再出）
 - Harness 仓库独立卡片样式
 - 补全权限 → 点击只开系统浏览器（无 tooltip / 内嵌指引）
 - 官方确认页新建默认申请 `REQUIRED_TENANT_SCOPES` + 事件/回调
 - 去掉设置页「飞书 / 通用设置」侧栏；通用设置进标题栏
 - 暴露完整 `appId`（用于拼 auth URL）
 - 更多设置删「投递设置」「绑定 DS Bot」「语音交互」；通用只留排队/插话
 - 忙碌跟进默认插话：有过程卡时把「用户补充了信息…」写入当前思考面板，不再单独发「已排队 / 已提交补充」提示。只有明确改成排队，才等当前任务结束后再处理
 - Cursor 密钥凭据名改为合法 `DSH_FEISHU_CURSOR_API_KEY`（修复非法 `/` 导致的 Desktop 启动崩溃）
 - 全链路去冗余（2026-12-15，分支 `feat/full-chain-cache-and-feishu-capabilities`，记录见 `docs/方案/全链路去冗余与飞书加急能力落地记录.md`）：状态文件写盘合并（同一时刻只有一次在途写，期间的变化共用一次尾写）；`hasSeen` 改 Set；过程卡内容未变不再 PATCH、纯文本降级按需构建、限流码先等一个间隔重试一次；`/urgent on|off` 长任务完成加急 + 提问卡 3 分钟未读加急；群成员校验结果缓存 5 分钟；机器人名称验签缓存 5 分钟
- **进行中 / 待办**
 - Cursor 引擎流式过程卡 / 工具审批与 DeepSeek 对齐（现已能新建会话并回最终答案）
 - `/repair` 文案与「一键开浏览器」对齐（避免仍导向扫码为主）
 - 应用内加急需要飞书应用具备加急权限；未开通时只在 Host 日志提示一次，不阻断答案与提问
- **已知注意**
 - 过程卡 debug 日志超过 2 MB 轮转到 `step-card-debug.ndjson.1`（只留一份）；设置环境变量 `DSH_FEISHU_STEP_CARD_DEBUG=0` 可关闭
 - Cursor 密钥：设置页 input 确认后落本机凭据库（不因 Cursor.me 对 `grok_` 密钥报 Invalid Service Token 而拦保存）；也可预先有 `CURSOR_API_KEY` / `~/.cursor/sdk/auth.json`。过期才再出 input。控制台：Cursor Dashboard → API Keys / Integrations
 - 昊昊执行官一类重度授权应用：tenant 往往已很全；相对最低清单常见缺口多为 `im:message.group_msg.include_bot:read`、tenant 侧 `im:message:recall`
 - `im.message.receive_v1` / `card.action.trigger` 不在「开通权限」里；去「事件与回调」
 - 改卡片前先读 `step-card-debug.ndjson`，禁止盲删字段
 - 默认插话会把忙碌跟进写进当前过程卡。若设置里改成了排队，跟进要等本轮结束才会处理
 - Cursor 引擎：不经过 Harness 会话 → Desktop 左侧会话区与 DSH 看不到过程属预期；看飞书过程卡/最终答案
 - Codex 引擎：走本机已登录 CLI，只读仓库；模型列表以 CLI 目录为准，目录失败时至少保留「跟随 CLI 默认」

---

## 常用命令

```bash
# 构建飞书 Host + Client
npm run build

# 单测（示例）
node --test test/channels/feishu/permission-guide.test.mjs
node --test test/engine-mode.test.mjs

# 打包到 vendor 并安装到 desktop（示意）
npm run pack:beta
# 更新 ~/.dsh/profiles/desktop/package.json 依赖后：
# cd ~/.dsh/profiles/desktop && pnpm install
```

不要把 `*.tgz`、凭据、`.env`、聊天数据提交进 git。

---

## 给 Agent 的行为约束

1. 改飞书卡片 / 过程推送 / 安装验证前，先读 lessons 与 debug 证据。
2. 需求或产品决策变化时：先更新「当前需求与状态」和对应 rule，再写大段代码。
3. 桌面验证必须提示用户**完全退出 Harness 再开**；不要说「刷新页面即可」。
4. 权限相关 UI：给链接 + 控制台格式 JSON；不要假装能动态改租户权限。
5. 不要恢复已删除的多渠道代码，除非需求明确「重新引入某渠道」。
