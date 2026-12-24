import {conversationScope, conversationKey, managedTopicKey} from './keys.mjs';

// Ordered strategy chain. A strategy declines by returning null.
function anchoredCard(c) {
  const key=c.anchor?.key;
  return key && c.anchor.chatId===c.msg.chat_id &&
    (key===c.scope || key.startsWith(c.scope+':')) ? key : null;
}
function knownThread(c) {
  const stored=c.thread && c.lookup?.(c.thread);
  return stored?.chatId===c.msg.chat_id && stored?.rootMessageId
    ? managedTopicKey(c.scope,stored.rootMessageId) : null;
}
function directTopic(c) {
  if(!c.topicMode || c.msg.chat_type!=='p2p')return null;
  // root_id identifies the original post even before a reply registers the thread alias.
  if(c.thread && c.bound?.(c.scope+':thread:'+c.thread))return c.scope+':thread:'+c.thread;
  if(c.msg.root_id)return managedTopicKey(c.scope,c.msg.root_id);
  if(c.thread && c.msg.message_id && !c.msg.parent_id)return managedTopicKey(c.scope,c.msg.message_id);
  if(c.thread)return c.scope+':thread:'+c.thread;
  if(c.control || c.bare || !c.msg.message_id)return null;
  return managedTopicKey(c.scope,c.msg.message_id);
}
function mentionedRoot(c) {
  return c.topicMode && !c.thread && !c.bare && c.mentioned && c.msg.message_id
    ? managedTopicKey(c.scope,c.msg.message_id) : null;
}
function sharedOrGroupThread(c){return conversationKey(c.event);}
const strategies=[anchoredCard,knownThread,directTopic,mentionedRoot,sharedOrGroupThread];
export function resolveSessionKey(event,{topicMode,mentioned,bare,control,lookup,anchor,bound}={}) {
  const msg=event.message,scope=conversationScope(event);
  const c={event,msg,scope,thread:msg.thread_id?.trim(),topicMode,mentioned,bare,control,lookup,anchor,bound};
  for(const strategy of strategies){const key=strategy(c);if(key)return key;}
}
