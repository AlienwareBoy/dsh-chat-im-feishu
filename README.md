<p align="center">
  <img src="assets/alien-buddy-app.png" alt="Alien Buddy" width="128" height="128">
</p>

<div align="center">

# Alien Buddy · 飞书

**把本机 DeepSeek Harness / Cursor 接到飞书群与私聊**  
一个设置页管理多个飞书机器人；话题里看过程卡，结果用 Alien Buddy 卡片落地。

[English](README.en.md) · 包名 `@alien/dsh-im-feishu` · 当前版本 `1.2.14` · [alien-bot-cli 与函数索引](docs/bot-cli.md) · [实现导航](lib/README.md)

</div>

---

## 我们能做什么

不堆渠道列表。下面是真实在用的场景。

### 1. 群里多个专职机器人，各管一块活

同一飞书群 / 工作站里可以挂多个智能体：执行官审 MR、运营助手跟仓库、外贸 / 造价 / 家庭助手各绑自己的 Harness 仓库与模型。谁被 `@`，谁在独立话题里干活，互不抢会话。

![多机器人在线](docs/images/settings-bot-list.png)

每个机器人可单独配置：

- **Harness 仓库**：本机哪个目录当下工作区  
- **执行引擎**：DeepSeek（走 Harness）或 Cursor（走本机 `@cursor/sdk`）  
- **会话模式**：话题模式（`@` 开独立话题，过程与结果都回在话题里）

![单机器人：仓库 / 引擎 / 话题模式](docs/images/settings-bot-engine.png)

### 2. 代码评审与合入：在飞书里看到阻塞点，并让你点头再合

执行官在话题里跑完检查，用 Alien Buddy 卡片给出结论：分支是否同步、规则是否过、红线扫描、还差什么；最后问你「是否同意合入」。你说「合」，它再执行 merge 并回报版本。

![群聊里的评审结论与待办](docs/images/scenario-group-mr-review.png)

![Alien Buddy 复审通过卡：证据表 + 待你决定](docs/images/scenario-alien-buddy-audit.png)

适合：MR 初审 / 复审、缺 README 等规范卡点、无密钥时的安全预检、合入前的人工闸门。

### 3. 过程看得见，结果落一张卡

长任务在话题里推**轻量过程卡**（启动、工具、思考）；结束后另发 **Alien Buddy 结果卡**（结论、证据、需要你决定的项）。过程卡不会变成第二张紫头品牌壳。

忙碌时的补充消息默认立刻并进当前思考过程。只有在通用设置里改成「排队」，才会等当前任务结束后再处理。过程卡会写上补充，不再单独甩一句「已排队」刷屏。

本机工作台在 `http://127.0.0.1:38971/alien-buddy`。飞书私聊和机器人已加入的群可以挂「工作台」标签，打开这个机器人自己的会话、群聊、本地文件、技能和文档。Desktop 插件设置页仍单独管理接入。手机打不开本机地址，请用这台电脑上的飞书桌面端查看。

![更多设置：排队 / 插话](docs/images/settings-more-general.png)

### 4. DeepSeek 与 Cursor 怎么选

| | DeepSeek | Cursor |
| --- | --- | --- |
| 跑在哪 | DeepSeek Harness 会话 | 本机 `@cursor/sdk` |
| Desktop 左侧 / DSH | 能看到正常回合过程 | **看不到**思考/工具（预期如此） |
| 飞书侧 | 过程卡 + 最终答案 | 轻量过程卡 + 最终答案 |
| 密钥 | Harness / 模型侧 | Cursor API Key（本机凭据库） |

切到 Cursor 后，下一条消息或 `/new` 会在当前 Harness 仓库目录新建 Cursor 会话。

---

## 飞书话题、对话与 Session

飞书的「话题」和 Harness 的「Session」不是一回事，叠在一起用时容易混。

| 概念 | 是什么 | 谁管 |
| --- | --- | --- |
| **飞书对话 / 群** | 私聊或群主时间线（`chat_id`） | 飞书 IM |
| **飞书话题** | 围绕某条消息展开的回复串（`thread_id`，常见 `omt_`） | [飞书 · 话题概述](https://open.feishu.cn/document/im-v1/message/thread-introduction) |
| **Harness Session** | 本机 AI 上下文（历史、工具、工作区绑定） | DeepSeek Harness / 本插件 |

**话题模式（默认）怎么串：**

1. 在群或私聊主窗口 **`@` 机器人并提问** → 插件用飞书回复接口带 `reply_in_thread: true`，平台**自动开一条新话题**，过程卡 / 结果卡都落在话题里（群主时间线不被刷屏）。  
2. 该话题对应插件里一条独立的 `conversationKey`（形如 `group:<chat>:thread:<thread_id>`），并映射到 **一条独立的 Harness Session**——不同话题的上下文互不串。  
3. **在同一话题里继续说话**（不必再 `@`）→ 仍是同一飞书话题 + 同一 Session，等于同一条对话的追问。  
4. **`/new`** → 清掉当前对话绑定的 Session，下一条消息起新 Session（飞书话题可以还是同一条，但 AI 上下文是新的）。  
5. 只发一个 `@机器人` 打开菜单、或未 `@` 的群闲聊 → **不会**为此新开话题 / 新 Session（按现有寻址规则）。

官方能力依据：对非话题消息回复并设 `reply_in_thread` 会建话题；往已有话题追加只能对话题内消息再回复，不能用「发到 thread_id」硬塞。详见上面的[话题概述](https://open.feishu.cn/document/im-v1/message/thread-introduction)与[回复消息](https://open.feishu.cn/document/server-docs/im-v1/message/reply)接口说明。

---

## 补全权限（初始化必做）

「接入机器人」会打开本次官方确认页，可新建或选择已有应用，并预填文档只读、记录查询和新增等 tenant scopes + 事件 `im.message.receive_v1` + 卡片回调 `card.action.trigger`；**租户侧仍常要你点一次授权、创建版本并发布**。手动填 AppId/Secret **无法**代租户开通权限。

**推荐流程（设置页点「补全权限」）：**

1. 点击后用系统浏览器打开  
   `https://open.feishu.cn/app/{appId}/auth`  
   （国际版 Lark 为 `https://open.larksuite.com/app/{appId}/auth`）  
2. 在开放平台 **权限管理 → 批量导入**，粘贴插件给出的 scopes JSON（与控制台导出同结构）  
3. 到 **事件与回调**（不是「开通权限」搜索框）分别加上：  
   - 事件订阅：`im.message.receive_v1`  
   - 卡片回调：`card.action.trigger`  
4. **创建版本并发布**应用；回到设置页点「检查连接」

也可在私聊对机器人发 `/repair`。权限清单与源码同源：`src/channels/feishu/permission-guide.mjs`。

参考：[飞书开放平台 · 应用权限](https://open.feishu.cn/document/home/hub/manage-app-permissions) · [事件订阅](https://open.feishu.cn/document/ukTMukTMukTM/uUTNz4SN1MjL1UzM)

---

## 和 lark-cli 怎么配

本插件管的是 **DSH Desktop 里的飞书机器人运行时**（收消息、过程卡、Session）。  
[lark-cli](https://github.com/larksuite/cli)（npm `@larksuite/cli`）是另一条线：本机命令行调飞书 OpenAPI（文档、日历、审批、IM 等），给 Agent / 脚本用。

常见配合方式：

| | Alien Buddy（本插件） | lark-cli |
| --- | --- | --- |
| 用途 | 飞书里对话、派任务、看过程/结果卡 | 终端 / Agent 调 OpenAPI |
| 应用凭据 | 官方创建或手动接入写入 `DSH_HOME/integrations/dsh-feishu/` | `lark-cli config init` / `config bind` |
| 身份 | 机器人（tenant）收发 IM | `--as bot` 或 `--as user` |

建议：

```bash
# 安装
npm i -g @larksuite/cli

# 首次配置应用（浏览器完成授权；密钥勿进 argv）
lark-cli config init
# 或在已有 Agent 工作区绑定已有应用，避免再开一套 app：
# lark-cli config bind

lark-cli config show
lark-cli auth login --help
```

同一飞书应用可以既被本插件当 IM 机器人用，也被 lark-cli 调其它开放能力；**不要把 App Secret 写进仓库**。CLI 细则见 [larksuite/cli](https://github.com/larksuite/cli) 与本机 `lark-cli --help` / `lark-cli config --help`。

---

## 快速开始

```bash
# Desktop：安装本地包后完全退出再开 Harness
dsh plugin --profile desktop add -w /path/to/alien-dsh-im-feishu-1.2.14.tgz
```

1. 打开 **设置 → 飞书机器人**  
2. **接入机器人**（终端：`alien-bot-cli bot-connect`），在飞书选择新建或已有应用。原回调可能受影响，请核对后确认。无法使用官方流程时才选「改用应用凭据」。
3. 点 **补全权限**，按上一节做完发布  
4. 为每个机器人选好 **Harness 仓库**、**执行引擎**  
5. 在飞书里 `@` 机器人开话题，直接派活

飞书运行数据在本机 `DSH_HOME/integrations/dsh-feishu/`（凭据与机器人配置**不会**进 git）。

---

## 许可

MIT · 详见 [LICENSE](LICENSE)
