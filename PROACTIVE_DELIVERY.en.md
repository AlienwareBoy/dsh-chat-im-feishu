# Proactive Delivery Guide (Feishu)

[简体中文](PROACTIVE_DELIVERY.md) · **English**

This guide is for **`@alien/dsh-im-feishu`**: Feishu / Lark bots only. Proactive delivery lets an app send text through a connected Feishu bot without a new user message. Callers store a stable `botId + targetId`—never a Harness `sessionId`, chat reference, message ID, or temporary webhook.

## Quick start

1. Open **Settings → Feishu bots** and pick the bot that should send.
2. Open that bot’s settings and copy the **Bot ID** under call identifiers.
3. Select **New target**, choose a known conversation, or **Enter manually (advanced)** with a Feishu-native ID.
4. Confirm **Target ID**, kind (DM / group), and native IDs.
5. Select **Test**. After the target receives the test message, **Save target**.
6. **Copy call parameters** → `{ botId, targetId }`.
7. Send via HTTP POST, same-Host `ctx.dshIm.send()`, or Connection RPC `message.send`.

## Configure a delivery target

### Bot ID

`botId` is the real call identifier of the connected bot. Copy it from settings and treat it as opaque. Do not substitute the bot name, App ID, or a masked card ID. Removing a bot also removes its targets; reconnecting requires a new `botId` and new targets.

### Create a target

**New target** opens **Choose from conversations**:

- Candidates come from that bot’s persisted conversation map, not the directory.
- They include only delivery kind and native IDs—no Session ID or message body.
- If empty, chat with the bot once in Feishu, then **Refresh**; otherwise use manual entry.

Choosing a candidate only prefills the form.

### Target ID

`targetId` is a caller-defined alias, not a Feishu user or chat ID.

- Unique per bot; different bots may reuse the same `targetId`.
- Letters, digits, `.` `_` `:` `@` `-`, length 1–128.
- Default `tgt_` + 16 hex digits; rename before save (e.g. `release-alerts`).
- After save, `targetId` is immutable; name, kind, and route can change.

### Test and save

- **Test** is enabled when the bot is online and required native IDs are filled.
- Testing uses the current form route and does not save first.
- Success means the platform accepted the send, not that anyone read it.

```json
{
  "botId": "bot_9577c8572d454122a4ef7fb4d8420a91",
  "targetId": "release-alerts"
}
```

### Example: Feishu alert group

1. Copy the bot’s `Bot ID`.
2. **New target** → pick the alert group (or enter `chatId`).
3. Set `Target ID` to `release-alerts`, name to “Release alerts”.
4. Kind **group**, confirm chat ID.
5. **Test** → confirm in Feishu → **Save** → **Copy call parameters**.

Callers keep using the same `botId + release-alerts` even if the chat ID later changes.

## Manual fields (Feishu only)

Prefer conversation pickers. Manual fields only when needed:

| Kind | Fields | Example |
| --- | --- | --- |
| `user` (DM) | Open ID (`openId`) | `ou_xxx` |
| `group` | Chat ID (`chatId`) | `oc_xxx` |

Strings must be non-empty without surrounding whitespace; extra fields are rejected.

## Session sync (Feishu)

The sync address comes from the Session’s current Feishu binding (DM / group / topic). Whether to mirror Web input and whether to deliver model answers is controlled under **General → Delivery** (`<dshHome>/integrations/dsh-im/delivery-sync-settings.json`).

When a Feishu process card already carries the final answer, that card is the delivery; plain text is only sent if the card was not confirmed—so the same answer is not delivered twice.

Sync approvals / questions stay private-chat scoped. This release syncs Host text only—not images, files, tool traces, or history. Explicit remote `harnessBaseUrl` is unsupported.

## Delivery settings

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

- `mirrorUserInput`: mirror Web GUI user text into the bound chat (default off).
- `deliverModelAnswers`: deliver model answers for turns not started in that chat (default off).
- `inputIcon` / `modelIcon`: optional prefixes (max 32, trimmed; empty = none).

Read/write via `settings.delivery-sync.get` / `settings.delivery-sync.set`.

## HTTP POST

```bash
curl --request POST \
  http://127.0.0.1:3080/api/dsh-im/delivery/messages \
  --header 'Content-Type: application/json' \
  --data '{
    "botId": "bot_9577c8572d454122a4ef7fb4d8420a91",
    "targetId": "release-alerts",
    "text": "Build finished."
  }'
```

Success: `{ "sent": true }`. Required: `botId`, `targetId`, `text`. Optional `format`: `plain` (default) or `markdown`. Feishu DMs and groups can receive Markdown cards. JSON body ≤ 1 MiB. Path: `POST /api/dsh-im/delivery/messages` on the DSH Host WebServer. No auth / CORS—loopback or trusted networks only.

## Same-Host plugin send

```js
export const inject = ['dshIm'];

export async function apply(ctx) {
  await ctx.dshIm.send(
    'bot_9577c8572d454122a4ef7fb4d8420a91',
    'release-alerts',
    'Build finished.',
  );
}
```

The `dshIm` service exposes `contractVersion: 1`, `describeBot(botId)`, and `sendChecked(...)`. This package is Feishu-only; other IM channels are out of scope.

## FAQ

| Symptom | Check first |
| --- | --- |
| Test disabled | Bot online? `openId` / `chatId` filled? |
| No message | Bot in the group? Permissions / visibility? Stale route? |
| Using Session ID | Proactive delivery uses `botId + targetId` only |

See root `AGENTS.md` for product rules.
