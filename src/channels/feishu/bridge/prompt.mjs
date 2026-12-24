import { hasInboundImages } from '../../shared/image-prompt.mjs';
import { hasReplyReference, promptContentForInboundMessage } from '../../shared/semantic/reply-reference.mjs';
import { enhanceContextContent } from '../../shared/context-enhancement.mjs';
import { senderOpenId } from './history.mjs';
import { nonEmptyString } from './format.mjs';
import { hasInboundFiles } from '../../shared/inbound-file.mjs';
import { MAX_TOPIC_ANCHORS } from './settings.mjs';

export async function bridgePreparePrompt(bridgeCtx, event, key, message) {
  const snapshot = bridgeCtx.acceptedMessageIds.get(event.message.message_id);
  const originalFiles = Array.isArray(message.files) ? [...message.files] : [];
  const originalImages = Array.isArray(message.images) ? [...message.images] : [];
  const build = async (input) => {
    const rich = hasInboundImages(input) || hasReplyReference(input);
    const original = rich
      ? await promptContentForInboundMessage(input, {
        signal: bridgeCtx.signal,
        deferImages: true,
        originalFiles,
        originalImages,
      })
      : input.content;
    const enhanced = enhanceContextContent(original, snapshot, () => ({
      channel: 'feishu',
      senderId: senderOpenId(event),
      chatId: event.message.chat_id,
      threadId: event.message.thread_id,
    }));
    return {
      content: rich || enhanced !== original ? enhanced : undefined,
      contextEnhanced: enhanced !== original,
      sourceGuidance: snapshot?.config?.guidance,
    };
  };
  const rootId = nonEmptyString(event.message.root_id);
  const topicAnchor = event.message.chat_type === 'group'
    && nonEmptyString(event.message.thread_id)
    && rootId && message.replyTo?.messageId === rootId
    // A reference-only message must not become an empty prompt.
    && (nonEmptyString(message.content) || hasInboundImages(message) || hasInboundFiles(message));
  if (!topicAnchor) return build(message);

  // Keep the temporary topic-root copy connected to the final request's
  // attachment array. Reply resolution may append lazy files to it.
  const withoutAnchor = {
    ...message,
    files: Array.isArray(message.files) ? message.files : (message.files = []),
  };
  delete withoutAnchor.replyTo;
  const base = await build(withoutAnchor);
  let preparedSessionId;
  let anchorLoaded = false;
  return {
    ...base,
    prepareContent: async ({ sessionId }) => {
      preparedSessionId = sessionId;
      anchorLoaded = false;
      const previous = bridgeCtx.topicAnchors.get(key);
      if (previous?.sessionId === sessionId && previous.rootMessageId === rootId) {
        return base.content ?? message.content;
      }
      const prepared = await build({
        ...message,
        files: message.files,
        replyTo: {
          ...message.replyTo,
          load: async (options) => {
            const reference = await message.replyTo.load(options);
            anchorLoaded = !reference?.unavailableReason && Boolean(
              nonEmptyString(reference?.content) || reference?.attachments?.length,
            );
            return reference;
          },
        },
      });
      return prepared.content;
    },
    onAskComplete: (sessionId) => {
      if (!anchorLoaded || sessionId !== preparedSessionId) return;
      if (!bridgeCtx.topicAnchors.has(key) && bridgeCtx.topicAnchors.size >= MAX_TOPIC_ANCHORS) {
        bridgeCtx.topicAnchors.delete(bridgeCtx.topicAnchors.keys().next().value);
      }
      bridgeCtx.topicAnchors.set(key, { sessionId, rootMessageId: rootId });
    },
  };
}
