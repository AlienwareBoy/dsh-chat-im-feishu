<p align="center">
  <img src="assets/alien-buddy-app.png" alt="Alien Buddy" width="128" height="128">
</p>

<div align="center">

# Alien Buddy · Feishu

**Connect local DeepSeek Harness / Cursor to Feishu DMs and groups**  
One settings page for many Feishu bots; light process cards in topics; Alien Buddy result cards when work finishes.

[简体中文](README.md) · Package `@alien/dsh-im-feishu` · Version `1.2.14` · [alien-bot-cli reference](docs/bot-cli.md)

</div>

---

## What you can do

### 1. Many specialist bots in one workspace

Hang several agents in the same Feishu group: an executive reviewing MRs, an ops assistant watching the repo, trade / cost / home assistants each bound to their own Harness repo and model. Whoever is `@`-mentioned works in their own topic.

![Multiple bots online](docs/images/settings-bot-list.png)

Per bot: **Harness repository**, **execution engine** (DeepSeek or Cursor), **session mode** (topic mode by default).

![Per-bot: repo / engine / topic mode](docs/images/settings-bot-engine.png)

### 2. MR review & merge gate inside Feishu

The executive finishes checks in a topic and posts an Alien Buddy card (sync, rules, red-line scan, gaps), then asks whether you agree to merge.

![Review in group chat](docs/images/scenario-group-mr-review.png)

![Alien Buddy re-review card](docs/images/scenario-alien-buddy-audit.png)

### 3. Process you can watch; result as one card

Long work streams a **light process card**; when done, a separate **Alien Buddy result card** lands. Busy follow-ups can annotate the live thinking panel (steer now / queue after) instead of a separate “queued” notice.

![More settings: queue / steer](docs/images/settings-more-general.png)

### 4. DeepSeek vs Cursor

| | DeepSeek | Cursor |
| --- | --- | --- |
| Runs in | DeepSeek Harness session | Local `@cursor/sdk` |
| Desktop left pane / DSH | Normal turn visibility | **No** thinking/tools view (expected) |
| Feishu | Process card + final answer | Light process card + final answer |

After switching to Cursor, the next message or `/new` creates a Cursor session under the current Harness repository directory.

---

## Feishu topics, chats, and Sessions

| Concept | Meaning | Owner |
| --- | --- | --- |
| **Feishu chat / group** | DM or group main timeline (`chat_id`) | Feishu IM |
| **Feishu topic** | Reply thread under a message (`thread_id`, often `omt_`) | [Topic overview](https://open.feishu.cn/document/im-v1/message/thread-introduction) |
| **Harness Session** | Local AI context (history, tools, workspace binding) | DeepSeek Harness / this plugin |

**Topic mode (default):**

1. `@` the bot with a real question in the main window → reply with `reply_in_thread: true` → Feishu **opens a new topic**; cards stay inside it.  
2. That topic maps to its own `conversationKey` and a **separate Harness Session**.  
3. Follow-ups **inside the same topic** keep the same Feishu topic + Session.  
4. **`/new`** clears the bound Session; the next message starts a new AI context.  
5. Bare `@bot` for the menu, or unaddressed group chatter, does **not** open a new topic/Session.

See also [Reply message](https://open.feishu.cn/document/server-docs/im-v1/message/reply).

---

## Completing permissions (do this at setup)

Connect bot (or `alien-bot-cli bot-connect`) opens the official page for creating or selecting an existing app. Check whether changing its event callback would affect another system. The flow requests the needed tenant scopes plus event `im.message.receive_v1` and card callback `card.action.trigger`, but the tenant usually still needs you to authorize, create a version, and publish. Manual AppId/Secret **cannot** grant tenant permissions for you.

1. Click **Complete permissions** → browser opens `https://open.feishu.cn/app/{appId}/auth` (Lark: `open.larksuite.com`).  
2. **Permissions → batch import** the scopes JSON from the plugin.  
3. Under **Events & callbacks** (not the permission search box), add `im.message.receive_v1` and `card.action.trigger`.  
4. **Create a version and publish**, then **Check connection**.

Or send `/repair` in a DM. Source of truth: `src/channels/feishu/permission-guide.mjs`.  
Docs: [App permissions](https://open.feishu.cn/document/home/hub/manage-app-permissions) · [Event subscription](https://open.feishu.cn/document/ukTMukTMukTM/uUTNz4SN1MjL1UzM)

---

## Working with lark-cli

This plugin is the **DSH Desktop Feishu bot runtime**.  
[lark-cli](https://github.com/larksuite/cli) (`@larksuite/cli`) is the official CLI for Feishu/Lark OpenAPI (docs, calendar, approval, IM, …).

```bash
npm i -g @larksuite/cli
lark-cli config init          # or: lark-cli config bind
lark-cli config show
```

Same Feishu app can back both the IM bot and CLI calls; **never commit App Secret**. See [larksuite/cli](https://github.com/larksuite/cli).

---

## Quick start

```bash
dsh plugin --profile desktop add -w /path/to/alien-dsh-im-feishu-1.2.14.tgz
```

Then: connect bot → **Complete permissions** → set Harness repo / engine → `@` in Feishu.  
Runtime data: `DSH_HOME/integrations/dsh-feishu/` (not in git).

---

## License

MIT · See [LICENSE](LICENSE)
