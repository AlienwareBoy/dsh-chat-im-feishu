# 主动投递使用指南（飞书）

**简体中文** · [English](PROACTIVE_DELIVERY.en.md)

本指南适用于 **`@alien/dsh-im-feishu`**：只支持飞书 / Lark 机器人。主动投递让应用在没有用户新消息时，通过已接入的飞书机器人发送文字。调用方只需保存稳定的 `botId + targetId`，不必保存 Harness `sessionId`、聊天引用、消息 ID 或临时 Webhook。

## 快速开始

1. 打开「设置 → 飞书机器人」，找到需要发消息的机器人。
2. 打开该机器人的设置，在「调用标识」中复制 `Bot ID`。
3. 点击「新建目标」，从已聊会话中选择，或「手动填写（高级）」填写飞书原生 ID。
4. 填写或确认 `Target ID`、目标类型（私聊 / 群聊）和平台原生 ID。
5. 点击「测试」。目标收到测试消息后再「保存目标」。
6. 在已保存目标上「复制调用参数」，得到 `{ botId, targetId }`。
7. 使用 HTTP POST、同 Host 的 `ctx.dshIm.send()` 或 Connection RPC 的 `message.send` 发送。

## 配置投递目标

### Bot ID

`botId` 是当前已接入机器人的真实调用标识。从设置页复制，当作不透明字符串；不要用机器人名称、App ID 或脱敏 ID 代替。移除机器人时其投递目标一并清理；重新接入后需重新复制 `botId` 并配置目标。

### 新建目标

「新建目标」默认显示「从已聊过的会话选择」：

- 候选来自该机器人已持久化的会话映射，不是通讯录。
- 候选只含投递所需的目标类型和平台原生 ID，不含 Session ID 或消息正文。
- 没有候选时，先在飞书里与机器人聊一条，再「刷新」；仍没有可用「手动填写」。

选择候选只会预填表单，不会自动保存。

### Target ID

`targetId` 是调用方定义的稳定别名，不是飞书用户 / 群 ID。

- 同一机器人下唯一；不同机器人可共用同名 `targetId`。
- 允许大小写字母、数字、点、下划线、冒号、`@`、连字符，长度 1–128。
- 新建时默认 `tgt_` + 16 位十六进制；保存前可改成如 `release-alerts`。
- 保存后 `targetId` 不可改；名称、类型和路由可改，调用方仍用原 `botId + targetId`。

### 测试与保存

- 机器人在线且当前目标所需平台 ID 填齐时，「测试」才可用。
- 测试用当前表单路由，不会先保存目标。
- 成功表示平台发送接口已接受请求，不代表已读。

复制调用参数示例：

```json
{
  "botId": "bot_9577c8572d454122a4ef7fb4d8420a91",
  "targetId": "release-alerts"
}
```

### 配置示例：飞书告警群

1. 复制该机器人的 `Bot ID`。
2. 「新建目标」并选择告警群（或手动填 `chatId`）。
3. 将 `Target ID` 改为 `release-alerts`，名称填「发布告警群」。
4. 目标类型为「群聊」，确认群 Chat ID。
5. 「测试」→ 飞书群确认 →「保存」→「复制调用参数」。

之后即使更换群 Chat ID，调用方仍可用同一组 `botId + release-alerts`。

## 手动填写字段（仅飞书）

优先从已聊会话选择。仅当目标不在候选中时，再手动填：

| 目标类型 | 字段 | 示例 |
| --- | --- | --- |
| `user`（私聊） | Open ID（`openId`） | `ou_xxx` |
| `group`（群聊） | 群 Chat ID（`chatId`） | `oc_xxx` |

字符串不能为空或带首尾空格；额外字段会被拒绝。

## 会话同步（飞书）

会话同步地址取自 Session 当前聊天绑定（飞书私聊 / 群聊 / 话题）。是否镜像 Web 输入、是否投递模型回答，由「通用设置 → 投递」决定（全局文件 `<dshHome>/integrations/dsh-im/delivery-sync-settings.json`）。

飞书过程卡片若已承载最终回答，则卡片即本次投递；仅当卡片未确认时才补发纯文字，避免同一回答投递两次。

同步审批与同步提问的候选范围仍限私聊。首版仅同步当前 Host 文字；不同步图片、文件、工具过程或历史消息。显式远程 `harnessBaseUrl` 不支持。

## 投递设置

```json
{
  "version": 1,
  "deliverySync": {
    "mirrorUserInput": false,
    "deliverModelAnswers": false,
    "inputIcon": "",
    "modelIcon": ""
  }
}
```

- `mirrorUserInput`：把 Web GUI 用户文字镜像到绑定聊天；默认关。
- `deliverModelAnswers`：投递「非本聊天发起」Turn 的模型回答；默认关。
- `inputIcon` / `modelIcon`：可选前缀图标（最长 32，去空白；空表示不加）。

通过 `settings.delivery-sync.get` / `settings.delivery-sync.set` 读写。

## 通过 HTTP POST 发送

```bash
curl --request POST \
  http://127.0.0.1:3080/api/dsh-im/delivery/messages \
  --header 'Content-Type: application/json' \
  --data '{
    "botId": "bot_9577c8572d454122a4ef7fb4d8420a91",
    "targetId": "release-alerts",
    "text": "构建已经完成。"
  }'
```

成功：`{ "sent": true }`。必填 `botId`、`targetId`、`text`；可选 `format`：`plain`（默认）或 `markdown`。飞书私聊 / 群聊可收 Markdown 卡。JSON 总大小 ≤ 1 MiB。路径固定 `POST /api/dsh-im/delivery/messages`，复用 DSH Host WebServer。无鉴权、无 CORS——仅本机或可信网络。

## 在同一 Host 的插件中发送

```js
export const inject = ['dshIm'];

export async function apply(ctx) {
  await ctx.dshIm.send(
    'bot_9577c8572d454122a4ef7fb4d8420a91',
    'release-alerts',
    '构建已经完成。',
  );
}
```

同 Host `dshIm` 暴露 `contractVersion: 1`、`describeBot(botId)`、`sendChecked(...)`。本包仅飞书；其它渠道不在构建范围。

## 常见问题

| 现象 | 先查 |
| --- | --- |
| 测试按钮灰 | 机器人是否在线；`openId` / `chatId` 是否填齐 |
| 收不到消息 | 机器人是否在群内；权限与可见范围；目标路由是否过期 |
| 误用 Session ID | 主动投递只用 `botId + targetId`，不用 `sessionId` |

更多产品口径见仓库根目录 `AGENTS.md`。
