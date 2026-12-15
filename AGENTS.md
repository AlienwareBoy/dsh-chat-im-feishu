# AGENTS.md — @alien/dsh-im-feishu

给在本仓工作的 Agent / 协作者用。需求变更时**必须**同步更新本文「当前需求与状态」和本机 `.cursor/rules/` 里相关规则；不要只改代码不改规则。`.cursor/` 仅本地、不进公开远程。

细则铁律见（本机）：

- `.cursor/rules/dsh-im-feishu-lessons.mdc`（诊断 / 重启 / 误判）
- `.cursor/rules/feishu-card-json-v2.mdc`（卡片 schema）
- `.cursor/rules/alien-buddy-ux.mdc`（过程卡轻、结果卡重）
- `.cursor/rules/requirement-iteration.mdc`（需求迭代时如何改本文件）

冲突优先级：**飞书官方文档 > 本仓 lessons/rules > AGENTS 当前状态 > 聊天临时说法**。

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

1. `npm run build` → `npm pack --pack-destination ~/.dsh/vendor`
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
6. 引擎切换：飞书 `/mode` 卡片（DeepSeek / Cursor；后续可加 Codex）。DeepSeek 走 harness 模型；Cursor 走本机 `@cursor/sdk`（需 `CURSOR_API_KEY`），下一条消息或 `/new` 在 Harness 仓库目录新建 Cursor 会话。
7. **补全权限**：点击后**只**用本机默认浏览器打开  
   `https://open.feishu.cn/app/{appId}/auth`（Lark 用 `open.larksuite.com`）。  
   **不要**展开设置页内嵌指引面板、不要展示裸 URL、不要加「收起」等额外内容。  
   无 `appId` 时才回退旧扫码 repair。  
   扫码**新建**机器人时，创建请求已带 `REQUIRED_TENANT_SCOPES` + 事件 `im.message.receive_v1` + 回调 `card.action.trigger`（见 `multi-bot-controller.startRegistration`）；平台侧仍可能要创建版本并发布。手动填 AppId/Secret **无法**代租户开通权限。  
   **事件订阅 / 卡片回调**不是权限 scope，勿在「开通权限」搜索框里搜。
8. 设置页 IA：飞书-only，**去掉**「飞书 / 通用设置」左侧 rail；「通用设置」按钮放在标题栏「会话记录」旁（可切换返回机器人列表）。
9. 单 bot **执行引擎**：设置卡内 DeepSeek / Cursor 下拉；选引擎后再下拉选模型。不再单独展示「模型与思考强度」或 Agent Preset。Cursor 发送走本机 `@cursor/sdk`（**不**进 DeepSeek Harness 会话，故 Desktop 左侧与 DSH 看不到思考/工具；飞书仍有轻量过程卡 + 最终答案）。密钥：未配置/过期时 input+确认并保存本机；已配置后直接模型下拉。设置卡在选 Cursor 时必须展示上述说明。
10. Bot 展开卡保留：**Harness 仓库（独立样式）/ 执行引擎 / 会话模式**；底部仅「检查连接 / 补全权限 / 移除接入」。
11. Bot「更多设置」页签仅保留：**通用（排队/插话）/ 访问设置 / 会话目录 / 群聊 / 指令面板**。已删除「投递设置」「绑定 DS Bot」「语音交互」，以及通用里的投递内容三开关与过程卡展开开关。

权限清单源码：`src/channels/feishu/permission-guide.mjs`（与 `REQUIRED_TENANT_SCOPES` 同源）。

---

## 当前需求与状态

> **每次需求更新：改本节日期与条目，并同步 `.cursor/rules/`。**

- **版本（本机 desktop 目标）**：`1.0.0`（以 `package.json` / 已装 `node_modules` 为准）。
- **分支意图**：`main` — 飞书 Alien Buddy 插件；更多设置页签已瘦身（删投递设置 / 绑定 DS Bot / 投递内容与过程卡展开开关）。
- **已完成**
 - 飞书-only 包与 Alien Buddy 结果卡
 - 过程卡硬编码 streaming；去掉上下文增强配置面
 - `/mode` 引擎卡片与回调骨架；设置页「执行引擎」内嵌 DeepSeek/Cursor 模型下拉（去掉旧「模型与思考强度」与 Agent Preset）
 - Cursor 引擎真实发送：`@cursor/sdk` Agent.create/resume/send，偏好切换后下一条消息新建会话
 - Cursor 密钥 UX：未配置/过期时 **input + 确认**，校验后写入本机 DSH 凭据库；已配置后只显示模型下拉，不再出现 input（过期才再出）
 - Harness 仓库独立卡片样式
 - 补全权限 → 点击只开系统浏览器（无 tooltip / 内嵌指引）
 - 扫码新建默认申请 `REQUIRED_TENANT_SCOPES` + 事件/回调
 - 去掉设置页「飞书 / 通用设置」侧栏；通用设置进标题栏
 - 暴露完整 `appId`（用于拼 auth URL）
 - 更多设置删「投递设置」「绑定 DS Bot」「语音交互」；通用只留排队/插话
 - 忙碌跟进：有过程卡时把「用户补充了信息…」写入当前思考面板，不再单独发「已排队 / 已提交补充」Alien Buddy 提示；**立刻并进当前任务请选「插话」**（排队仍等当前任务结束后再处理）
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
 - 「排队」≠ 并进当前思考；要「再加上江铜 / 让我再看看」进同一条过程卡，选「插话」
 - Cursor 引擎：不经过 Harness 会话 → Desktop 左侧会话区与 DSH 看不到过程属预期；看飞书过程卡/最终答案

---

## 常用命令

```bash
# 构建飞书 Host + Client
npm run build

# 单测（示例）
node --test test/channels/feishu/permission-guide.test.mjs
node --test test/engine-mode.test.mjs

# 打包到 vendor 并安装到 desktop（示意）
npm pack --pack-destination ~/.dsh/vendor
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
