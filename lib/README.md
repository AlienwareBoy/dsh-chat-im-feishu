# 插件实现导航

本 agent 的平台仓：[命令参数](../cli/repo-commands.mjs) · [使用说明](../docs/bot-cli.md)。[repo-platform.mjs](../plugin-src/host/bot-cli/repo-platform.mjs)：accountRepositories / run / current / checkTurn / check 核对回合、操作者、应用和选择；providerName / legacyOnly / scan / invoke / platformWorker 分流、查平台账号、调用受限进程。[platform_worker.py](../repo-reader/platform_worker.py)：sibling / execute / call 复用凭据读取、核对平台身份和发送固定 API 请求。[platform_ops.py](../repo-reader/platform_ops.py)：dispatch / Platform.project、files、branches、merge_requests 实现仓库、文件、分支、MR 操作；require / branch_name / file_path / shape / pagination / mr_info 负责输入校验和结果格式。

- 目录缓存：plugin-src/host/bot-cli/repo-catalog.mjs 的 credentialStamp、firstPage、platformRows、catalogChoices 负责凭据变化识别、首屏快照、平台行映射和跨页选择恢复。repo-detection.mjs 的 desktopRepositorySettings 管理分页、缓存复用及显式刷新。
- 选择弹层：plugin-src/client/channels/feishu/repository-popup.js 的 manager / useRepositoryPopup 保证一个窗口只开一个选择器。repository-pages.js 的 useRepositoryPages 负责已选置顶、本地翻页与搜索时按需请求后页。
- 构建：scripts/pack-channel.mjs 在独立目录编译 beta 或 stable，包内版本、设置页和 Host 使用同一清单。测试包不覆盖正式包。

工作区身份：repo-registry.mjs 的 workspaceAgent 单独读取绑定，不依赖业务项目登记文件；仓库选择的统一来源键位于 src/channels/shared/repository-key.mjs。

Desktop 仓库配置：`repo-account.mjs` 的 workspaceIdentity / primaryAccount 核对机器人与总控账号固定配置；`repo-detection.mjs` 的 detectPlatform / platformRows / desktopRepositorySettings 检测真实平台账号、按需查分支并核验保存；`repo-selection.mjs` 的 repositoryKey / repositorySelection 按 bot、app、agent、工作区共用选择，store.mjs 的 replaceRevision 防止覆盖并发变更。以上均在 plugin-src/host/bot-cli/。`repo-reader/check-access.py` 的 workspace_token / gitlab_source 安全定位工作区凭据；request_page / NoRedirect、valid_slug / inspect_provider、main 负责有界的用户、仓库、分支查询。Desktop 两栏浮层见 plugin-src/client/channels/feishu/repository-picker.js：RepositoryPicker / Search / useAnchor / keyOf 分别管理草稿、筛选、浮层定位、来源标识；repository-style.js 提供样式。

业务仓：`plugin-src/host/bot-cli/repo-registry.mjs` 的 repositoryRegistry / smallJson 读取本工作区正式登记；`repositories.mjs` 的 repositoryService / trustedSocket / requestReader 核对真实回合与签发范围，连接隔离的读仓服务。`repo-reader/reader.py` 的 load_config / private_root / serve / dispatch 读取部署策略、检查进程身份、逐请求分派；`cache.py` 的 git / sync / materialize / query / reject 有界执行 Git、验证远端权限、共享裸仓、查询不可变提交或拒绝。`plugin-src/client/channels/feishu/repositories.js` 的 RepositorySummary / RepositoryField 在展开时读取并保存本 bot 的可选仓。repo-admin.mjs 的 makeRepositoryAdmin 单独校验总控并限制跨 bot 只读；reader.py 的 check_principal/source_for 分离身份和仓凭据；cache.py 的 upstream 核验远端分支。[总控工作包与两个 CLI](../work-packages/bot-repository-access/README.md)。

| 要改什么 | 入口 |
| --- | --- |
| 收发消息、过程卡、命令、回调、沉淀、会话同步 | [Bridge 全部领域函数地图](../src/channels/feishu/bridge/README.md) |
| Codex 本机 CLI 目录、线程与 exec | [codex-engine-runtime.mjs](../src/channels/feishu/codex-engine-runtime.mjs)：resolveCodexBin / loadCodexModelCatalog / buildCodexExecArgs / askCodex / createCodexThreadStore |
| 两个飞书话题进入同一个 DSH 会话、首条消息与追问绑定 | [sessions-router 策略与函数地图](sessions-router/README.md) |
| 飞书右侧聊天记录和仓库 Markdown 的排版、样式 | [浏览器页面目录](../browser/README.md) |
| 本机工作台、会话标签、按机器人列出文件 | [app 工作台](../app/README.md) · [设计目录](../app/design/README.md) · [workbench-data.mjs](../plugin-src/host/workbench-data.mjs) · [workbench-sync.mjs](../plugin-src/host/workbench-sync.mjs) · [chat-tabs.mjs](../src/channels/feishu/chat-tabs.mjs) · [html-headers.mjs](../plugin-src/host/html-headers.mjs) |
| 侧栏访问校验、按轮读取数据 | [Host 页面控制器](../plugin-src/host/session-view.mjs) |

本目录的 index.js、client.js 是构建产物；sessions-router/ 是源码，构建时打进 Host。不要直接修改 bundle。

- 接入机器人：[接入命令与函数地图](../docs/bot-cli.md#接入机器人)。Desktop 和本机 CLI 共享 MultiBotDshFeishuController.startRegistration。

- 头像：[`verifyFeishuApp` 读取应用资料](../src/channels/feishu/feishu-app.mjs) → [avatarAddress / refreshBotAvatar 校验地址与已验证身份](../src/channels/feishu/bot-avatar.mjs) → [PluginConfigStore.updateAvatar 按机器人身份更新缓存](../src/channels/feishu/plugin-config-store.mjs) → [BotAvatar 处理加载失败和首字](../plugin-src/client/channels/feishu/bot-avatar.js)。[紧凑列表样式](../plugin-src/client/channels/feishu/bot-list-style.js)只作用于飞书机器人列表。
- 读文档、查表和幂等新增台账：[CLI 命令和函数地图](../docs/bot-cli.md)。群归档分页与按页查附件：[GroupHistoryStore.query](../src/channels/shared/group-history-store.mjs)。
