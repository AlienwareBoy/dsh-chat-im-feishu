import { isPermissionCommand } from '../../shared/permission-command.mjs';
import { MENU_COMMAND, REPAIR_COMMAND_PREFIX, WATCH_COMMAND, UNWATCH_COMMAND, WATCHLIST_COMMAND, ARCHIVED_COMMAND, URGENT_COMMAND } from './settings.mjs';
import { nonEmptyString } from './format.mjs';
import { extractText } from '../message-utils.mjs';

export function isFeishuLocalCommand(text, { hasImages = false, hasFiles = false } = {}) {
  if (isPermissionCommand(text)) return true;
  if (hasImages || hasFiles || typeof text !== 'string') return false;
  const command = text.trim();
  return MENU_COMMAND.test(command)
    || REPAIR_COMMAND_PREFIX.test(command)
    || WATCH_COMMAND.test(command)
    || UNWATCH_COMMAND.test(command)
    || WATCHLIST_COMMAND.test(command)
    || ARCHIVED_COMMAND.test(command)
    || URGENT_COMMAND.test(command);
}

/**
 * A p2p text message that is nothing but a mention of the bot.
 *
 * The mention is stripped before we see the text, so `@bot` arrives as an empty
 * body — indistinguishable from an empty message unless the message type is
 * checked. Deliberately narrow:
 *
 *   - only `p2p`, where the reader is talking to the bot directly;
 *   - only `text`, so a voice note, video, sticker or forwarded card keeps its
 *     own "not supported" notice instead of silently opening a menu;
 *   - only when nothing else came with it, so `@bot 你好` stays a prompt.
 *
 * The caller also treats this as a command for access control, because opening
 * the menu is `/m` by another route and carries the same information.
 */
export function isBareMentionMenuRequest(event, text, {
  hasImages = false,
  hasFiles = false,
  hasReply = false,
} = {}) {
  if (event?.message?.chat_type !== 'p2p') return false;
  if (event?.message?.message_type !== 'text') return false;
  if (hasImages || hasFiles || hasReply) return false;
  return !String(text ?? '').trim();
}

/**
 * A message that is nothing but a mention of the bot, with no body of its own.
 * There is no question to answer — a direct chat opens the menu card for it and
 * a group gets the "text, image and file only" notice — so it must not open a
 * topic either: an empty topic would leave an empty session behind, and every
 * look at the menu would create another one.
 *
 * Mirrors the reply-reference test (`feishuReplyTargetId`): an explicit quote
 * keeps the message a real question even when the mention is all the text it
 * carries.
 */
export function isBareMentionMessage(event) {
  if (event?.message?.message_type !== 'text') return false;
  const messageId = nonEmptyString(event?.message?.message_id);
  const parentId = nonEmptyString(event?.message?.parent_id);
  const rootId = nonEmptyString(event?.message?.root_id);
  if (parentId || (rootId && rootId !== messageId)) return false;
  return !String(extractText(event) ?? '').trim();
}

/**
 * A later message in a Feishu topic carries thread_id plus the topic parent or
 * root. That structural link is not a user quote, so a busy follow-up can steer
 * into the turn already running in the same topic.
 */
export function isFeishuTopicFollowUp(event) {
  const message = event?.message;
  const threadId = nonEmptyString(message?.thread_id);
  const messageId = nonEmptyString(message?.message_id);
  if (!threadId || !messageId) return false;
  const parentId = nonEmptyString(message?.parent_id);
  const rootId = nonEmptyString(message?.root_id);
  return Boolean(parentId || (rootId && rootId !== messageId));
}

/** Canonical workspace/session help advertised by every bridge family. */
export const WORKSPACE_HELP_LINES = [
  '/workspace 工作区序号或绝对路径  切换工作区',
  '/session Session ID、当前工作区序号或标题关键词  将当前聊天绑定到指定会话',
  '/workspacelist  列出工作区绝对路径',
  '/sessionlist 或 /sessions [工作区序号或绝对路径]  列出会话 ID 和标题',
  '/sessionlist --all  跨工作区汇总会话（每个工作区默认显示 10 个，可用 --limit N 调整）',
  '/sessionlist --limit N  仅列出当前工作区前 N 个会话',
];
