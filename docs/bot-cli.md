# alien-bot-cli：机器人命令行

`app-config-ensure`：为当前机器人补齐详情页的固定 OAuth 重定向 URL，无参数，不能指定其他机器人或任意 URL。接入和重启会自动执行。结果区分已存在、写入并验证、写入已受理但未验证、尚未读到、未能写入。已有应用缺少 `application:application:patch` 时，按返回的当前应用授权入口处理后重新执行。

安装本插件后，机器人命令统一为 `alien-bot-cli`（旧脚本须更新命令名）。普通终端可运行 `alien-bot-cli help`、`command-map`、`runtime-status` 和 `git-context`。在 Harness 的飞书回合内，优先使用 `"$DSH_FEISHU_CLI"`：即使 profile 的 npm bin 不在 PATH，也能找到当前安装版本。使用 DeepSeek 引擎；Cursor SDK 的 Shell 不经过 Harness 的 shellEnv。

```sh
"$DSH_FEISHU_CLI" permission-context
"$DSH_FEISHU_CLI" chat-history --scope thread --limit 10
"$DSH_FEISHU_CLI" send-file --file ./report.pdf
"$DSH_FEISHU_CLI" timer-create --title 晨报 --prompt 整理今日计划 --cron '0 9 * * 1-5' --timezone Asia/Shanghai
"$DSH_FEISHU_CLI" context-run -- node ./scripts/check.mjs
```

默认输出一行 JSON：成功是 `{ok:true,data:...}`，失败是 `{ok:false,error:{code,message}}` 并以非零状态退出。业务命令可用 `--key value` 或 `--json '{"key":"value"}'`，字段值为字符串；`help 命令名` 列出必填项（末尾带 !）。调用方应检查退出码，发送超时不要直接重发；发送支持 `--idempotency-key`。`context-run` 转发子进程退出码，输出限制 1 MiB。

**兼容范围：** Desktop 实现下表中的命令名和本页参数，不宣称与未经核对的 Aiden 版本在参数、JSON 字段或身份协议上逐字节兼容。装有原版的环境可显式设 `FEISHU_IM_BACKEND=native`、`FEISHU_IM_AIDEN_BIN=/绝对路径/aiden-bot-cli`，原样转发参数、输出和退出码。不会从 PATH 搜同名程序形成递归，也不会在 Desktop 拒绝操作后切换身份。

| 命令入口 | 实际行为和范围 | 函数 map（相对仓库根） |
|---|---|---|
| help / command-map / runtime-status / git-context | 当前进程、当前 Git 工作树；不读密钥 | cli/main.mjs；cli/catalog.mjs → validate；cli/strategies/local.mjs → local |
| aiden-run-context / permission-context / security-policy-get | 本次回合的 bot、发起人、原消息、会话、允许的命令 | plugin-src/host/bot-cli/bindings.mjs → registerInput / matchInput；broker.mjs → claim / resolve |
| referenced-message / chat-history / download-attachment | 原消息的父消息、当前群或话题的有界历史、原消息附件；每页 1–20 条，下载新文件最多 8 MiB，不覆盖已有文件 | plugin-src/host/bot-cli/feishu.mjs → makeFeishuRoute；cli/hooks/files.mjs → saveDownload |
| send-message / send-file / send-image / send-card / patch-card / card-update / card-callback-get | 回复原消息；话题内回复不落群主线。卡片需 JSON 2.0。只改 CLI 自己发出的卡；回调是最近一次同发起人操作，Host 重启或超过最近 512 张后不保留 | feishu.mjs → execute；src/channels/feishu/bridge.mjs → onCardAction |
| document-comment / document-comment-reply / run-as-caller | 给 doc / docx 写评论、回复。默认 bot；代用户仅允许上述两项，先用同一授权查飞书 user_info，必须与当前发起人 open_id 一致 | feishu.mjs → execute；caller.mjs → callerRequest |
| timer-create / list / get / update / pause / resume / delete（均加 timer-） | 一次性 --at 或五段 --cron。复用宿主 schedule；只管理本 CLI 以当前 bot、发起人、会话创建的任务 | timers.mjs → timers / timing |
| turn-enqueue / context-run | 明确入队当前会话；运行本地子命令，继承当前回合，每秒核对绑定。回合失效会终止受管进程组。进程应保持前台，不支持自行 daemonize 的进程 | install.mjs → enqueue；cli/strategies/process.mjs → contextRun |
| session-callback-create / list / get / delete（均加 session-callback-） | 返回带过期时间的一次性 URL 和 secret。POST JSON `{"text":"…"}`，用 Authorization: Bearer 传 secret，受理后原会话入队。超时不会自动重复入队 | events.mjs → manageEvent / eventHandler |
| codebase-subscription-create / list / get / update / delete（均加 codebase-subscription-） | GitLab 兼容的 push、MR、评论。校验项目路径、事件类型、secret 和交付 UUID；七天去重。未配置代码平台时仅生成接收地址，必须到仓库登记后才会触发 | events.mjs → manageEvent / eventHandler；gitlab.mjs → gitlabHooks |
| buddy-collaboration | declare / capabilities 声明和读回能力；invite 指定 peer botId，分享邀请 id 后由对方 accept，再 send / inbox。消息存于同一 Host 的协作收件箱，不自动拉群、不唤醒另一机器人 | team.mjs → team；store.mjs → openStore / ownerOf |
| permission-admin | list / deny / allow。只收紧或恢复当前 bot、用户、会话的 CLI 权限，不能突破宿主原始命令权限或授予飞书租户 scope | team.mjs → team；broker.mjs → canUse |
| gateway-url / knowledge request | 按端口取运维已配置的预览入口，不自动公开本机端口；知识请求保存为 requested，本机可 list，不代表已经写入企业 Wiki | team.mjs → team |

上表中简写的宿主文件均在 `plugin-src/host/bot-cli/`。通用 hooks 在 `cli/hooks/`（参数 / 本地文件 / IPC）；注册表在 `cli/catalog.mjs`。新增命令时先定义参数和域，再实现策略并补 `test/bot-cli.test.mjs`。Shell 环境注册在 `install.mjs`，鉴权、取消、输出边界在 `broker.mjs`。同一回合混入第二个输入时撤销原绑定；非飞书回合、回合结束、后台续跑不会继承旧票据。

**需要外部授权的功能。** 插件配置可带 `botCli`，无需在仓库里保存任何密钥：
- `callerGrants[botId][openId]`：已获用户同意的飞书 user access token 对应的 DSH 凭据名，前缀必须为 `DSH_FEISHU_CALLER_`。token 无效时拒绝，不回退 bot。此版本不办理 OAuth 登录或刷新。
- `previewGateways`：形如 `{"4173":"https://preview.example.org/my-app/"}` 的已有网关映射。无映射不返回假链接。
- `knowledgeTeams[botId]`：`{team,reviewers:[openId]}`。同团队的 request 进入共享待审列表，指定发起人可 review / accept；其余成员只能读取自己提交的请求及已接收条目。未分组时只保存自己的请求。
- `webhookOrigin`：已部署并能转发 `/api/feishu-im/v1/events` 的入口；未配则使用宿主实际监听地址，默认回环地址不能被远端仓库访问。
- `gitlab`：`{origin, repositories, credentialRef}`；origin 是 GitLab 兼容 HTTPS 服务，repositories 是允许注册的项目列表，credentialRef 指向具备项目 Hook 管理权限的 DSH 凭据。未验证公司 Codebase 专有接口等同于 GitLab。配置后 CLI 实际调用项目 Hook 的 POST / PUT / DELETE；未配置时创建结果明确标记需手动登记。删除本地接收地址不能代替删除手动建立的远端 Hook。
- Webhook 唤醒和定时运行是新回合，不继承上一条飞书消息的临时凭据。知识请求、协作信箱、策略及事件收据存在当前 profile 的 `feishu-im-cli/cli.sqlite`；不依赖模型记忆。

**本机验收：** `node --test test/bot-cli.test.mjs` 使用临时目录、Unix socket、回环 HTTP 和测试身份；不联系飞书或线上仓库。安装到正在运行的 Desktop 后，必须完全退出 Harness 再打开，新 Host 才会加载插件。
