import { createState } from './bridge/state.mjs';
import { bridgeInitialize } from './bridge/initialize.mjs';
import { bridgeSetGroupResponseMode } from './bridge/engine.mjs';
import { bridgeSetMentionTopicReply } from './bridge/engine.mjs';
import { bridgeSetMenuOnNew } from './bridge/engine.mjs';
import { bridgeSetStepPush } from './bridge/engine.mjs';
import { bridgeSetStepPushMode } from './bridge/engine.mjs';
import { bridgeSetEngineMode } from './bridge/engine.mjs';
import { bridgeSetVoice } from './bridge/engine.mjs';
import { bridgeGetStepPushMode } from './bridge/engine.mjs';
import { bridgeRememberConversationRoute } from './bridge/topic-binding.mjs';
import { bridgeAccept } from './bridge/inbound.mjs';
import { bridgeWaitForIdle } from './bridge/message-queue.mjs';
import { bridgeOnCardAction } from './bridge/card-events.mjs';
import { bridgePresentSessionSyncApproval } from './bridge/interactions.mjs';
import { bridgePresentSessionSyncQuestion } from './bridge/interactions.mjs';

/** Public adapter. Internal state is private and never shared across bots. */
export class FeishuHarnessBridge {
  #ctx = createState(this);
  constructor(options) { bridgeInitialize(this.#ctx, options); }
  setGroupResponseMode(...args) { return bridgeSetGroupResponseMode(this.#ctx, ...args); }
  setMentionTopicReply(...args) { return bridgeSetMentionTopicReply(this.#ctx, ...args); }
  setMenuOnNew(...args) { return bridgeSetMenuOnNew(this.#ctx, ...args); }
  setStepPush(...args) { return bridgeSetStepPush(this.#ctx, ...args); }
  setStepPushMode(...args) { return bridgeSetStepPushMode(this.#ctx, ...args); }
  setEngineMode(...args) { return bridgeSetEngineMode(this.#ctx, ...args); }
  setVoice(...args) { return bridgeSetVoice(this.#ctx, ...args); }
  get stepPushMode() { return bridgeGetStepPushMode(this.#ctx); }
  rememberConversationRoute(...args) { return bridgeRememberConversationRoute(this.#ctx, ...args); }
  accept(...args) { return bridgeAccept(this.#ctx, ...args); }
  waitForIdle(...args) { return bridgeWaitForIdle(this.#ctx, ...args); }
  onCardAction(...args) { return bridgeOnCardAction(this.#ctx, ...args); }
  presentSessionSyncApproval(...args) { return bridgePresentSessionSyncApproval(this.#ctx, ...args); }
  presentSessionSyncQuestion(...args) { return bridgePresentSessionSyncQuestion(this.#ctx, ...args); }
}
