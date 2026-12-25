# 机器人仓库账号与旧版只读缓存

**自有业务仓默认使用绑定账号的平台权限。** 共享 CLI 已提供仓库/代码文件增删改查、创建分支、创建和处理 MR；该路径不依赖独立读仓进程。命令、身份、错误及多仓选择规则见[当前 CLI 指南](../../docs/bot-cli.md)。以下签发、登记与缓存说明只针对隔离缓存和跨 bot 的只读查询，不能据此把整个机器人判为只读。

**交付状态：插件、独立读仓程序、共享技能候选包均在此工作分支。此目录不是已发布回执。** 插件不依赖总控源码运行。总控负责核对身份、配置隔离和凭据、发布市场；子 agent 自己维护业务项目登记。发技能不授仓权。

## 先核对现有绑定

- 先核对各 bot 当前 Harness 主工作区的 `.dsh/projects.json`。上游域名和允许分支由总控和项目负责人核实后明确填写，不能从 slug 猜测。
- 有身份绑定不表示已有业务项目登记。知识库、记忆、远端地址都可以帮助定位，不能代替正式登记和平台读权限。由对应 agent 在自己的仓库登记；总控 bot 也不自动拥有全量权限。
- 使用当前 profile 的实际 botId、应用 App ID、该应用下操作者 Open ID，核对 agent 工作区与 `.dsh/binding.json`。仓库切换时按新工作区重新检查。不同账号或租户不能混用 Open ID。
- 总控的 `bin/alien-bot-cli` 只是私有控制面技能的转发器，含跨 App ID 操作；本插件同名命令依赖 Host 绑定的飞书回合，两者不是同一个执行器。普通 bot 不获得控制面的代码、凭据、菜单或任意指定身份的参数。

## 总控需要交付什么

1. **读仓运行位。** 在同一台本机/云机上准备独立非 root 系统用户；也可用隔离容器配共享 Unix socket（Host 必须看见独立、正确的 UID）。操作系统和宿主沙箱须保证 bot Shell 读不到读仓目录、其他业务工作树、其他 bot 身份和 Host 凭据库，不能执行宿主或总控管理工具。做不到就保持关闭。不要用同账号的 `chmod 700` 冒充隔离。
2. **配置与只读凭据。** 将插件包 `repo-reader/` 中两个 Python 文件放到读仓执行位。按 `reader.example.json` 配一个全局绝对缓存目录（归读仓用户，0700，不能在 bot 工作区），限定 HTTPS Git 远端和一个允许的分支。为每个 bot/仓库配最小权限 Git 用户名及访问令牌，不能借用管理员账号。每 bot 单独随机生成 32 字节身份令牌（64 位小写十六进制），只交 Host 凭据库和对应服务环境变量，切勿写到工作区。私钥、token 都不进市场包。GitLab/Gitee 用同一标准 Git HTTPS 传输，不要求 webhook。
3. **连接 Host。** 按 `host.example.json` 在插件 `botCli.repositoryReader` 配同一 botId/appId/agent/私聊操作者、凭据引用和读仓 UID。Unix socket 的父目录归读仓进程，示例权限 2750，组仅包含获准的 Host（setgid 使 socket 继承组）；从根到该目录都不可组写且归 root 或读仓用户。macOS 使用物理路径，如 `/private/var/run/…`。读仓用户不能是 Host 用户，配置文件及其父目录必须受保护，撤权编辑配置后新请求重新检查。用读仓身份运行 `python3 reader.py /绝对路径/reader.json`；有上次非正常退出遗留的 socket 时由运维确认无监听后处理。为缓存配独立磁盘配额。本文交付不创建用户、不启动进程。
4. **分发技能。** 把完整 `agent-work-tools/` 作为独立技能走已有市场发布并加入「共享默认」；保留可执行位。市场从独立市场仓签发，总控 `bin/skill-market` 不复制给 agent。由部署层提供绝对路径 `DSH_SHARED_MARKET_CLI` 指向已安装的市场运行时；市场数据只读，普通账号无市场写凭据、无更新安装插件或发版的宿主权限。子 agent 通过市场已有 package install/update 将技能下载到自己的 `skills/`，再 package verify；按真实 agent 名单逐个回读版本和可执行性。不要覆盖总控原有 `alien-bot-cli`。需要首次安装的是普通客户端，不是再次下发总控规则镜像。
5. **预加载与验收。** 签发后由读仓身份显式执行 `python3 reader.py reader.json --preload BOT_ID group/repo`，只预热该授权仓、输出 commit；也可在获准私聊回合先用 `repo-sync`。新查询会用本 bot 的令牌检查当前远端分支，commit 不变时不再 fetch；无权限或离线不返回旧代码。配置撤权、远端拒绝、跨 bot、群聊、没有回合票据、未登记项目均不应读到内容。先让网站运营助手查一个已知文件和字符串，再让外贸助手查同一仓确认拒绝。回执应区分：已登记 / 已授权 / 已预热 / 已实测，不报告未测试的项。

## 总控只读与普通机器人

普通 bot 在自己的真实私聊执行 `repo-list`，只返回已登记、当前 bot 被签发且本次上游核验可读的仓名（核验失败不暴露仓名）；`repo-select --repository 组/仓` 加选，Desktop 可一次勾选多个仓库，分别选分支。多选后读、同步和搜索要传仓名；`repo-clear` 或在 Desktop 点「清空 → 确定」取消全部选择。默认不选；读取、搜索和同步都必须针对当前选择。选仓不修改上游权限。

总控若需要跨 bot 查看，在 Host 和 reader 各自配置示例中的 `supervisor`。固定 botId、App ID、control 绑定、操作者与独立服务凭据缺一不可。只有总控真实私聊可用 `repo-admin-list [--target botId]`、`repo-admin-read --target botId --repository 组/仓 --path README.md`、`repo-admin-search --target botId --repository 组/仓 --query 字符串`。跨 bot 名单是签发与登记的交集，读正文另需总控自己的上游只读凭据；不回退目标 bot 身份，不提供跨 bot 修改选择或推送。本能力不读取私聊记录、密钥或其他无关数据。普通共享包不提供总控命令。

## 两个入口

Desktop 展开机器人或点「检测权限」可独立查询 Gitee / GitLab 平台账号仓库，无需先启动读仓服务。账号由平台用户接口核实，仅列在标题旁；下拉左侧多选，右侧为各仓选一个分支，点「确定」保存。账号清单来自 Gitee 的 `GET /api/v5/user/repos` 和 GitLab 的成员项目列表；没有出现在清单中不等于仓库不存在。Desktop 对每个平台每次仅取 10 个仓库，翻页或搜索才取后页。正常展开复用本机 30 分钟的账号清单；手动刷新立即重查，工作区或凭据变化会使缓存失效。保存配置不需要读仓服务。读取正文时仍会按 bot 的真实授权检查远端、仓库和分支。读仓配置可在每个 bot 的仓库签发项中用 branches 数组列出额外允许的分支。

本机管理员可单独运行 `python3 repo-reader/check-access.py --workspace /绝对路径/机器人工作区`。Gitee 使用该工作区 `.secrets/gitee-sub.token`；GitLab.com 使用 `.secrets/gitlab.com.token`。自建 GitLab 在 Host 配 `botCli.repositoryDiscovery.gitlabOrigin`，脚本对应 `--gitlab-origin https://gitlab.example.org`，凭据文件为 `.secrets/gitlab.gitlab.example.org.token`。文件仅属主可读（例如 0600）。如需使用总控自身的 Gitee 主账号，在 Desktop profile 的 feishu-im-cli/repository-account.json 固定 botId、appId、workspace；三者与 control 身份完全匹配才读取该工作区的 gitee.token。脚本手动检测用 --primary-gitee。其余机器人不借总控或全局 Git 凭据；检测不接受重定向。脚本不下载代码、不授予权限。

在已安装技能的子 agent 本仓运行；市场操作只接受共享默认技能，新增、升级仅落到当前已安装该技能的 agent 仓库。总控独占功能不纳入：

```sh
skills/agent-work-tools/bin/market list
skills/agent-work-tools/bin/market show skill-market
skills/agent-work-tools/bin/market verify
skills/agent-work-tools/bin/bot repo-list
skills/agent-work-tools/bin/bot repo-select --repository group/repo
skills/agent-work-tools/bin/bot repo-search --repository group/repo --query '要查的函数'
skills/agent-work-tools/bin/bot repo-read --repository group/repo --path README.md
```

仓库 CLI 默认仅真实 Harness/DeepSeek 飞书私聊回合。Cursor SDK 当前不继承该票据。独立读仓程序只读取 Git 已提交的常规文件；不跟随软链接或子模块。缓存回执的仓库、分支、commit 可用于定位证据。已经发给获准用户的历史消息不因撤权被回收。
