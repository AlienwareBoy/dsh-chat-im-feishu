import { senderOpenId } from './history.mjs';
import { nonEmptyString } from './format.mjs';
import { extractText } from '../message-utils.mjs';

export function canClaimInteractionReply(event, pending) {
  return pending.needsPresentation !== true
    && pending.questions[pending.index]
    && senderOpenId(event) === pending.actor
    && event?.message?.message_type === 'text'
    && nonEmptyString(extractText(event));
}

export function ensureStatus(status) {
  for (const key of ['messagesReceived', 'messagesReplied', 'messagesRejected']) {
    status[key] ??= 0;
  }
  status.lastMessageAt ??= null;
  status.lastReplyAt ??= null;
  status.lastRejectedAt ??= null;
  status.lastError ??= null;
  status.lastMessageError ??= null;
}

export function isToolJobCompletion(source) {
  return source?.kind === 'tool-jobs' && source.form === 'notice';
}
