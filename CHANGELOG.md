# Changelog / 更新日志

本文件只记录 **`@alien/dsh-im-feishu`（飞书专用）** 的正式版本变化。格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

This file records notable changes for **`@alien/dsh-im-feishu` (Feishu-only)**. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/).

上游多渠道 `dsh-im` 历史日志已移除，避免微信 / 钉钉 / WhatsApp 等渠道噪音进入本仓。

Upstream multi-channel `dsh-im` history was dropped so Weixin / DingTalk / WhatsApp and other channel noise does not live in this repo.

## [Unreleased]

## [1.0.3] - 2026-12-13

### Changed / 变更

- 吉祥物换形：蓝白英短猫三件套替换 alien 图标（同文件名 `alien-buddy-*.png`）——full-bleed 白底方形开放场景（无椭圆/徽章内框）；猫趴完整栏杆上，惊喜表情，左上黄色「...」思考泡泡。master 1024 / app 240 / card 96。1.0.2 透明底椭圆徽章方案废弃（Desktop 插件图标位圆形蒙版会渲染成「圆里小图」）。
  Mascot refresh: blue-and-white British Shorthair cat art replaces the alien icons under the same `alien-buddy-*.png` names — full-bleed white square scene (no oval/badge frame); cat on a complete railing, surprised eyes, yellow “...” thought bubble. master 1024 / app 240 / card 96. The 1.0.2 transparent oval badge is retired (Desktop’s circular mask made it look like a tiny inset).

- 结果卡耗时标签改为紧凑格式 `Ns` / `Nm` / `Nh`。
  Result-card duration tags use compact `Ns` / `Nm` / `Nh`.

- 仓库瘦身：去掉本地 tgz、`wrangler`/random-badge、旧 logo 与多渠道 docs 残留；本 changelog 改为飞书-only。
  Repo cleanup: drop local tgz, wrangler/random-badge, old logos, and leftover multi-channel docs; this changelog is Feishu-only.

### Fixed / 修复

- Cursor 密钥凭据名改为合法 `DSH_FEISHU_CURSOR_API_KEY`（修复非法 `/` 导致的 Desktop 启动崩溃）。
  Cursor API key credential renamed to valid `DSH_FEISHU_CURSOR_API_KEY` (illegal `/` crashed Desktop startup).

## [1.0.2] - 2026-12-12

### Added / 新增

- 飞书-only 包形态与 Alien Buddy 结果卡；过程卡硬编码 streaming。
  Feishu-only package shape with Alien Buddy result cards; process cards hard-coded to streaming.

- `/mode` 引擎卡片与回调；设置页「执行引擎」内嵌 DeepSeek / Cursor 模型下拉。
  `/mode` engine card and callbacks; settings embed DeepSeek / Cursor model pickers under execution engine.

- Cursor 引擎真实发送：`@cursor/sdk` Agent.create / resume / send；密钥未配置或过期时 input+确认写入本机凭据库。
  Real Cursor engine send via `@cursor/sdk`; missing/expired keys use input+confirm into the local credential store.

- Harness 仓库独立卡片样式；补全权限点击只开系统浏览器（无内嵌指引）。
  Dedicated Harness-repo card styling; “complete permissions” opens the system browser only (no in-page guide).

- 扫码新建默认申请 `REQUIRED_TENANT_SCOPES` + 事件/回调；设置页去掉「飞书 / 通用设置」侧栏。
  QR registration requests `REQUIRED_TENANT_SCOPES` plus event/callback by default; settings drop the Feishu/General left rail.

- 忙碌跟进：有过程卡时把「用户补充了信息…」写入当前思考面板，不再单独发排队提示卡。
  Busy follow-ups write “user added info…” into the current thinking panel when a process card exists, instead of a separate queue tip card.

### Changed / 变更

- 「更多设置」只留通用（排队/插话）/ 访问 / 会话目录 / 群聊 / 指令面板；删除投递设置、绑定 DS Bot、语音交互等面。
  More-settings keeps only general (queue/interrupt) / access / conversation directory / group / command panel; delivery settings, DS Bot binding, and voice UI are removed.

## [1.0.1] - 2026-12-11

### Fixed / 修复

- 过程卡 / 结果卡双消息形态与 Card JSON 2.0 对齐；话题内 `reply_in_thread: true`。
  Dual process/result messages aligned with Card JSON 2.0; thread replies use `reply_in_thread: true`.

## [1.0.0] - 2026-12-10

### Added / 新增

- 公开包 `@alien/dsh-im-feishu`：仅飞书渠道；面向 DeepSeek Harness Desktop。
  Public package `@alien/dsh-im-feishu`: Feishu channel only; targets DeepSeek Harness Desktop.

[Unreleased]: https://github.com/AlienwareBoy/dsh-chat-im-feishu/compare/v1.0.3...HEAD
[1.0.3]: https://github.com/AlienwareBoy/dsh-chat-im-feishu/compare/v1.0.2...v1.0.3
[1.0.2]: https://github.com/AlienwareBoy/dsh-chat-im-feishu/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/AlienwareBoy/dsh-chat-im-feishu/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/AlienwareBoy/dsh-chat-im-feishu/releases/tag/v1.0.0
