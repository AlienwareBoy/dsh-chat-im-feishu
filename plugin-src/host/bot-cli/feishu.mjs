import { createHash, randomUUID } from 'node:crypto';
import { callerRequest } from './caller.mjs';
import { workDocCommands, workDocs } from './work-docs.mjs';
import { ensureAppConfig } from '../../../src/channels/feishu/app-config.mjs';
import {cardLinks,webText} from '../../../src/channels/feishu/web-links.mjs';
import { fail } from '../../../cli/catalog.mjs';
import { FILE_LIMIT } from '../../../cli/hooks/files.mjs';
import { readExternalHistory } from '../../../src/channels/feishu/history-reader.mjs';
import { downloadFeishuResourceRanges } from '../../../src/channels/feishu/resource-download.mjs';
function accepted(response) {
  if (!response || (response.code !== undefined && response.code !== 0))
    fail(
      'FEISHU_REJECTED',
      'Feishu code: ' + String(response?.code ?? 'missing'),
    );
  return response.data ?? response;
}
function card(raw,domain) {
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    fail('INVALID_CARD');
  }
  if (value?.schema !== '2.0' || !Array.isArray(value.body?.elements))
    fail('INVALID_CARD');
  return JSON.stringify(cardLinks(value,domain));
}
export function makeFeishuRoute({
  client,
  channel,
  botId,
  appId,
  botOpenId,
  domain,
  actorId,
  message,
  key,
  thread,
  allowCommands,
  cards,
}) {
  const {
    message_id: messageId,
    chat_id: conversationId,
    thread_id: threadId,
    root_id: rootId,
    parent_id: parentId,
  } = message;
  const info = {
    botId,
    actorId,
    messageId,
    conversationId,
    ...(threadId ? { threadId } : {}),
    ...(rootId ? { rootId } : {}),
    ...(parentId ? { parentId } : {}),
  };
  return {
    info,
    repositoryIdentity: { appId, direct: message.chat_type === 'p2p' },
    allowCommands,
    async execute(name, a, signal, callerToken) {
      if(name==='app-config-ensure')return ensureAppConfig(client,appId,domain);
      if (workDocCommands.has(name)) return workDocs(client, name, a, signal);
      const msg = client.im.v1.message;
      let options = { signal };
      if (name === 'run-as-caller') {
        if (!['document-comment', 'document-comment-reply'].includes(a.command))
          fail('CALLER_OPERATION_NOT_ALLOWED');
        if (a.command === 'document-comment-reply' && !a['comment-id'])
          fail('INVALID_ARGUMENT');
        options = await callerRequest(client, callerToken, actorId, signal);
        name = a.command;
      }
      if (name === 'referenced-message') {
        if (!parentId) fail('NO_REFERENCE');
        const data = accepted(
          await msg.get({ path: { message_id: parentId } }, { signal }),
        );
        const item = data.items?.find(
          (x) =>
            x.message_id === parentId &&
            x.chat_id === conversationId &&
            !x.deleted,
        );
        if (!item) fail('REFERENCE_UNAVAILABLE');
        return item;
      }
      if (name === 'chat-history') {
        if (!botOpenId || !appId) fail('ACCOUNT_IDENTITY_UNAVAILABLE');
        const fingerprint = createHash('sha256')
          .update(
            JSON.stringify({ provider: 'feishu', domain, appId, botOpenId }),
          )
          .digest('hex');
        return readExternalHistory(
          client,
          { botId, appId, botOpenId, fingerprint },
          info,
          {
            scope: a.scope ?? (threadId ? 'thread' : 'group'),
            limit: Number(a.limit ?? 10),
            cursor: a.cursor,
          },
          signal,
        );
      }
      if (name === 'download-attachment') {
        if (!['image', 'file'].includes(a.type)) fail('INVALID_RESOURCE_TYPE');
        const parts = [];
        for await (const chunk of downloadFeishuResourceRanges(
          client,
          { message_id: messageId, file_key: a['file-key'] },
          a.type,
          { signal, maxBytes: FILE_LIMIT },
        ))
          parts.push(chunk);
        const buf = Buffer.concat(parts);
        return { size: buf.length, data: buf.toString('base64') };
      }
      if (name.startsWith('document-comment')) {
        if (!['doc', 'docx'].includes(a.type))
          fail('UNSUPPORTED_DOCUMENT_TYPE');
        const content = {
          elements: [{ type: 'text_run', text_run: { text: a.text } }],
        };
        const path = { file_token: a.token },
          params = { file_type: a.type };
        if (name === 'document-comment')
          return accepted(
            await client.drive.v1.fileComment.create(
              {
                path,
                params,
                data: { reply_list: { replies: [{ content }] } },
              },
              options,
            ),
          );
        return accepted(
          await client.drive.v1.fileCommentReply.create(
            {
              path: { ...path, comment_id: a['comment-id'] },
              params,
              data: { content },
            },
            options,
          ),
        );
      }
      if (name === 'send-file' || name === 'send-image') {
        let file;
        try {
          file = JSON.parse(a.file);
        } catch {
          fail('INVALID_FILE');
        }
        if (
          typeof file?.name !== 'string' ||
          !file.name ||
          /[\\/\0]/.test(file.name) ||
          typeof file.data !== 'string'
        )
          fail('INVALID_FILE');
        const bytes = Buffer.from(file.data, 'base64');
        if (bytes.length > FILE_LIMIT) fail('INVALID_FILE');
        const id = a['idempotency-key'] ?? randomUUID();
        return channel[name === 'send-file' ? 'sendFile' : 'sendImage'](
          conversationId,
          { fileName: file.name, bytes, deliveryKey: id, artifactId: id },
          { signal, replyTo: messageId, replyInThread: thread },
        );
      }
      if (['patch-card', 'card-update', 'card-callback-get'].includes(name)) {
        const record = cards.get(a['message-id']);
        if (!record || record.key !== key || record.actorId !== actorId)
          fail('CARD_NOT_OWNED');
        if (name === 'card-callback-get')
          return { callback: record.callback ?? null };
        return accepted(
          await msg.patch(
            {
              path: { message_id: a['message-id'] },
              data: { content: card(a.card,domain) },
            },
            { signal },
          ),
        );
      }
      if (name !== 'send-message' && name !== 'send-card')
        fail('UNKNOWN_COMMAND');
      const data = accepted(
        await msg.reply(
          {
            path: { message_id: messageId },
            data: {
              msg_type: name === 'send-card' ? 'interactive' : 'text',
              content:
                name === 'send-card'
                  ? card(a.card,domain)
                  : JSON.stringify({ text: webText(a.text,domain) }),
              ...(thread ? { reply_in_thread: true } : {}),
              uuid: a['idempotency-key'] ?? randomUUID(),
            },
          },
          { signal },
        ),
      );
      if (!data.message_id) fail('DELIVERY_OUTCOME_UNKNOWN');
      if (name === 'send-card') {
        if (cards.size >= 512) cards.delete(cards.keys().next().value);
        cards.set(data.message_id, { key, actorId, conversationId });
      }
      return { messageId: data.message_id };
    },
  };
}
