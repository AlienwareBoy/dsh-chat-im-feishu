import { randomUUID } from 'node:crypto';
import { bridgeWorkspaceCwdFor } from './engine.mjs';
import { extractText } from '../message-utils.mjs';
import { resultSummary, resultRequester, alienBuddyCard } from '../alien-buddy.mjs';
import { bridgeRememberCardRoute, bridgeSendCard, bridgeCardRequest } from './card-transport.mjs';
import { bridgeSend } from './outbound.mjs';
import { memoryDraftCard, memoryPrompt } from '../memory-draft.mjs';
import { saveFeishuResult } from '../result-store.mjs';
import { CHAT_MEMBER_VERIFIED_TTL_MS, MAX_VERIFIED_CHAT_MEMBERS } from './settings.mjs';
import { t } from '../../shared/i18n.mjs';
import { bridgeReplyInThreadFor } from './topic-binding.mjs';

export async function bridgeMakeAlienResult(bridgeCtx, event, key, answer, sessionId) {
  const turnStartedAt = bridgeCtx.stepPushSendState.get(key)?.turnStartedAt;
  const finishedAt = bridgeCtx.stepPushClock.now();
  const record = {
    id: randomUUID(), key, chatId: event.message.chat_id, sessionId,
    docRoot:bridgeWorkspaceCwdFor(bridgeCtx, key),
    question: extractText(event), answer: String(answer), summary: resultSummary(answer),
    // Option A: always @ the requester who triggered this turn (user or bot).
    recipient: resultRequester(event), messages: [], detailPage: 0,
    ...(Number.isFinite(turnStartedAt)
      ? { durationMs: Math.max(0, finishedAt - turnStartedAt) }
      : {}),
    createdAt: new Date().toISOString(),
  };
  record.detailUrl=bridgeCtx.alienBuddy.detailUrl?.(record.id) ?? null;
  record.domain=bridgeCtx.alienBuddy.domain;
  if(record.recipient && !record.recipient.name && typeof bridgeCtx.client.im?.v1?.message?.get==='function'){
    try {
      const mid=event.message.message_id;
      const response=await bridgeCtx.client.im.v1.message.get({path:{message_id:mid},params:{with_sender_name:true}},
        {signal:AbortSignal.timeout(1500),timeout:1500});
      const item=response?.data?.items?.find(row=>!row.deleted && row.message_id===mid && row.chat_id===record.chatId &&
        row.sender?.id_type==='open_id' && row.sender?.id===record.recipient.id);
      if(typeof item?.sender?.sender_name==='string') record.recipient.name=item.sender.sender_name.trim();
    } catch { /* Missing permissions or names must not block the final answer. */ }
  }
  await bridgeCtx.results.put(record);
  return record;
}

export async function bridgeRememberAlienCard(bridgeCtx, message, record) {
  const current = await bridgeCtx.results.get(record.id) ?? record;
  current.messages.push(message);
  await bridgeCtx.results.put(current);
  bridgeRememberCardRoute(bridgeCtx, message.messageId, record.chatId, { key: record.key, resultId: record.id });
}

export async function bridgeMemoryAction(bridgeCtx, id,action,actor,messageId,feedback,rev){
  if(bridgeCtx.draftBusy.has(id)){
    const r=await bridgeCtx.results.get(id);
    if(r)await bridgeSend(bridgeCtx, r.chatId,'正在处理上一项操作，请稍后重试。',{replyTo:messageId});
    return;
  }
  bridgeCtx.draftBusy.add(id);
  try{
    let r=await bridgeCtx.results.get(id);
    if(!actor||r?.recipient?.id!==actor)return;
    const notice=text=>bridgeSend(bridgeCtx, r.chatId,text,{replyTo:messageId});
    const paint=async(status)=>{
      const card=JSON.stringify(memoryDraftCard(r,status));
      if(!r.draft.messageId){
        r.draft.messageId=await bridgeSendCard(bridgeCtx, r.chatId,card,{key:r.key,resultId:id,replyTo:messageId,replyInThread:true,strictRoute:true});
        await bridgeCtx.results.put(r);
      }else{
        const result=await bridgeCtx.client.im.v1.message.patch({path:{message_id:r.draft.messageId},data:{content:card}});
        if(result?.code!==0)throw Error('未能更新草稿卡');
      }
    };
    if(r.saved && !r.saved.id?.startsWith('card:')){await notice('已沉淀：\n'+(r.draft?.text||r.summary));return;}
    if(typeof bridgeCtx.alienBuddy.saveResult!=='function'){await notice('未配置知识库入口，尚未沉淀。');return;}
    if(action==='confirm'){
      if(r.draft?.actor!==actor || r.draft.messageId!==messageId || !r.draft.text || r.draft.rev!==rev){await notice('草稿已更新，请确认最新版本。');return;}
      try{r=await saveFeishuResult(r,bridgeCtx.alienBuddy.saveResult,{actor,signal:bridgeCtx.signal});}
      catch{await notice('知识库未确认写入，草稿仍保留，可再次确认。');return;}
      await bridgeCtx.results.put(r);await paint('已沉淀：\n'+r.draft.text);await bridgeUpdateAlienResult(bridgeCtx, r);return;
    }
    if(action==='save'&&r.draft?.text){await paint();await notice('已有待确认草稿，请在草稿卡上确认或回复修改。');return;}
    if(action==='revise'&&(r.draft?.actor!==actor||r.draft.messageId!==messageId))return;
    r.draft??={actor,rev:0};const previous=r.draft.text;
    r.draft.rev++;r.draft.text=null;await bridgeCtx.results.put(r);
    await paint('正在总结本轮可沉淀的内容…');
    try{
      const text=await bridgeCtx.alienBuddy.summarize(memoryPrompt(r,previous,feedback),bridgeCtx.signal);
      if(typeof text!=='string'||!text.trim()||text.length>4000)throw Error();
      r.draft.text=text.trim();await bridgeCtx.results.put(r);await paint();
    }catch{
      r.draft.text=previous||null;await bridgeCtx.results.put(r);
      if(previous){await paint();await notice('修订未完成，已保留上版草稿。');}
      else await paint('总结未完成，未写入记忆。请回复这条消息补充要求，或重新点击沉淀。');
    }
  }finally{bridgeCtx.draftBusy.delete(id);}
}

export async function bridgeUpdateAlienResult(bridgeCtx, record) {
  for (const message of record.messages) {
    const card = alienBuddyCard(record, { iconKey: bridgeCtx.alienBuddy.iconKey,
      ...(message.content && !record.detailPage ? {content:message.content} : {}) });
    let response;
    if (message.cardId) {
      // Persist the reserved sequence before the request; an uncertain write
      // must never reuse a CardKit sequence on retry or after a restart.
      message.sequence += 1;
      await bridgeCtx.results.put(record);
      response = await bridgeCardRequest(bridgeCtx, 'result update', () => bridgeCtx.client.cardkit.v1.card.update({
        path: { card_id: message.cardId },
        data: { card: { type: 'card_json', data: JSON.stringify(card) },
          sequence: message.sequence, uuid: `result_${message.cardId}_${message.sequence}` },
      }));
    } else {
      response = await bridgeCardRequest(bridgeCtx, 'result patch', () => bridgeCtx.client.im.v1.message.patch({
        path: { message_id: message.messageId }, data: { content: JSON.stringify(card) },
      }));
    }
    if (response?.code && response.code !== 0) throw new Error('Result card update failed');
  }
}

export async function bridgeNotifyAlienRecipient(bridgeCtx, record, replyTo) {
  if (!record.recipient || record.notificationAttempted || !record.key.startsWith('group:')) return;
  // One explicit handoff sends one native mention. Updates only change the
  // visual badge. Validate the identity against the actual chat first.
  let pageToken;
  let member;
  const resolved = await bridgeCtx.alienBuddy.resolveRecipient?.({
    id: record.recipient.id, chatId: record.chatId, signal: bridgeCtx.signal,
  });
  if (resolved?.verified === true && resolved.id === record.recipient.id) member = resolved;
  // A member verified moments ago in the same chat stays verified; only
  // positive answers are remembered, and only for a few minutes.
  const cacheKey = `${record.chatId}\0${record.recipient.id}`;
  const cached = bridgeCtx.verifiedChatMembers.get(cacheKey);
  if (cached && Date.now() - cached.verifiedAt < CHAT_MEMBER_VERIFIED_TTL_MS) member = cached.member;
  for (let page = 0; !member && page < 10; page += 1) {
    const response = await bridgeCardRequest(bridgeCtx, 'recipient check', () => bridgeCtx.client.im.v1.chatMembers.get({
      path: { chat_id: record.chatId },
      params: { member_id_type: 'open_id', page_size: 100, ...(pageToken ? { page_token: pageToken } : {}) },
    }));
    if (response?.code && response.code !== 0) throw new Error('Recipient check failed');
    member = response?.data?.items?.find((item) => item.member_id === record.recipient.id);
    if (member || !response?.data?.has_more) break;
    pageToken = response.data.page_token;
    if (!pageToken) break;
  }
  if (!member) throw new Error('Recipient is not a verified member of this chat');
  bridgeRememberVerifiedChatMember(bridgeCtx, cacheKey, member);
  record.recipient.name = member.name || record.recipient.name;
  record.recipient.type = member.type || 'user';
  await bridgeCtx.results.put(record);
  await bridgeUpdateAlienResult(bridgeCtx, record);
  record.notificationAttempted = true;
  await bridgeCtx.results.put(record);
  // Humans already see the result card. The extra @ text is only so another
  // bot receives im.message.receive_v1; sending it to a person looks like a
  // second completion message.
  if (record.recipient.type === 'bot') {
    const response = await bridgeCardRequest(bridgeCtx, 'recipient mention', () => bridgeCtx.client.im.v1.message.reply({
      path: { message_id: replyTo },
      data: { msg_type: 'text',
        content: JSON.stringify({
          text: `<at user_id="${record.recipient.id}"></at> ${t('任务已完成')}`,
        }),
        ...(bridgeReplyInThreadFor(bridgeCtx, replyTo) ? { reply_in_thread: true } : {}) },
    }));
    if (response?.code && response.code !== 0) throw new Error('Recipient mention failed');
    record.notificationMessageId = response?.data?.message_id ?? null;
    await bridgeCtx.results.put(record);
  }
}

export function bridgeRememberVerifiedChatMember(bridgeCtx, cacheKey, member) {
  if (bridgeCtx.verifiedChatMembers.size >= MAX_VERIFIED_CHAT_MEMBERS) {
    const oldest = bridgeCtx.verifiedChatMembers.keys().next().value;
    if (oldest !== undefined) bridgeCtx.verifiedChatMembers.delete(oldest);
  }
  bridgeCtx.verifiedChatMembers.set(cacheKey, { verifiedAt: Date.now(), member });
}
