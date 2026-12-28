import { nonEmptyString } from './format.mjs';
import { hasInboundImages } from '../../shared/image-prompt.mjs';
import { hasInboundFiles } from '../../shared/inbound-file.mjs';
import { captureContextEnhancementSource } from '../../shared/context-enhancement.mjs';
import { senderOpenId } from './history.mjs';
import { bridgeCancelPendingInteraction } from './interactions.mjs';
import { bridgeSend } from './outbound.mjs';
import { abortCodexRun, isCodexEngine } from '../codex-engine-runtime.mjs';
import { t } from '../../shared/i18n.mjs';
import { bridgeMarkStepStopRequested } from './step-render.mjs';

export function bridgeCardDataSignal(bridgeCtx) {
  const timeout = AbortSignal.timeout(bridgeCtx.cardDataTimeoutMs);
  return bridgeCtx.signal ? AbortSignal.any([bridgeCtx.signal, timeout]) : timeout;
}

export function bridgeHasPendingInteraction(bridgeCtx, key) {
  return bridgeCtx.pendingInteractions.has(key) || bridgeCtx.approvals.hasPending(key);
}

export async function bridgeProcessFastCommand(bridgeCtx, event, messageId, key, message, runner) {
  bridgeCtx.signal?.throwIfAborted();
  if (bridgeCtx.state.hasSeen(messageId)) return;
  await bridgeCtx.state.markSeen(messageId);
  bridgeCtx.status.lastMessageAt = new Date().toISOString();
  bridgeCtx.status.messagesReceived += 1;
  if (isCodexEngine(bridgeCtx.engineMode) && /^\/stop$/iu.test(String(message.content ?? '').trim())) {
    const stopped = abortCodexRun(bridgeCtx, key);
    if (stopped) {
      bridgeMarkStepStopRequested(bridgeCtx, key);
      await Promise.allSettled([
        bridgeCancelPendingInteraction(bridgeCtx, key),
        bridgeCtx.approvals.closeRoute(key),
      ]);
    }
    await bridgeSend(
      bridgeCtx,
      event.message.chat_id,
      stopped ? t('已请求停止当前任务。') : t('当前聊天没有正在运行的任务。'),
      { replyTo: event.message.message_id },
    );
    return;
  }
  let result = await runner(
    nonEmptyString(message.content) ?? '',
    bridgeCtx.harness,
    bridgeCtx.state,
    key,
    {
      signal: bridgeCtx.signal,
      isDirect: event.message.chat_type === 'p2p',
      hasImages: hasInboundImages(message),
      deferredDelivery: bridgeCtx.deferred,
      hasFiles: hasInboundFiles(message),
      pendingInteraction: bridgeHasPendingInteraction(bridgeCtx, key),
      busy: bridgeCtx.queues.has(key),
      control: { owner: bridgeCtx.owner, key },
      enhancement: captureContextEnhancementSource(
        bridgeCtx.contextEnhancement,
        event.message.chat_type === 'p2p' ? 'direct' : 'group',
        () => ({
          channel: 'feishu',
          senderId: senderOpenId(event),
          chatId: event.message.chat_id,
          threadId: event.message.thread_id,
        }),
      ),
    },
  );
  if (result?.stopped) {
    await Promise.allSettled([
      bridgeCancelPendingInteraction(bridgeCtx, key),
      bridgeCtx.approvals.closeRoute(key),
    ]);
  }
  for (const reply of result?.messages ?? [result?.message]) {
    if (reply) await bridgeSend(bridgeCtx, event.message.chat_id, reply, { replyTo: event.message.message_id });
  }
  bridgeCtx.status.lastError = null;
}
