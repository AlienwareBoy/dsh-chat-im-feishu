# FeishuHarnessBridge 函数地图

[返回 lib 导航](../../../../lib/README.md) · [兼容门面](../bridge.mjs) · [会话键策略](../../../../lib/sessions-router/README.md)

门面保管每个实例独立的内部上下文；领域函数通过静态 import 调用，状态作为第一个参数传入。订阅与控制沿用原来的门面身份。按业务定位下表，再点击具体函数。

## 协议常量与时限 · [settings](settings.mjs)

- [INTERACTION_RESOLVED_TEXT](settings.mjs#L3) — 按当前语言返回交互已处理提示。


## 目标轮次和镜像错误 · [events-format](events-format.mjs)

- [goalRoundLabel](events-format.mjs#L9) — The one-line label an auto-continued round shows in the conversation
- [mirrorErrorText](events-format.mjs#L15) — 目标轮次和镜像错误：mirror error text
- [isExpiredMirrorError](events-format.mjs#L20) — 目标轮次和镜像错误：is expired mirror error

## 过程推送格式及默认时钟 · [step-format](step-format.mjs)

- [splitStepPostMarkdown](step-format.mjs#L19) — Split independently rendered posts with the shared structure-aware splitter

## 命令识别 · [command-format](command-format.mjs)

- [isFeishuLocalCommand](command-format.mjs#L6) — 命令识别：is feishu local command
- [isBareMentionMenuRequest](command-format.mjs#L34) — A p2p text message that is nothing but a mention of the bot
- [isBareMentionMessage](command-format.mjs#L56) — A message that is nothing but a mention of the bot, with no body of its own
- [isFeishuTopicFollowUp](command-format.mjs#L70) — A later topic message whose parent or root is the structural thread link, not a user quote

## 投递与回调解析 · [format](format.mjs)

- [safeErrorText](format.mjs#L7) — Safe user-facing text for bind/workspace failures (no raw messages)
- [artifactFailureText](format.mjs#L22) — 投递与回调解析：artifact failure text
- [answerTextForDelivery](format.mjs#L44) — 投递与回调解析：answer text for delivery
- [stepPushLine](format.mjs#L50) — Collapse a step push excerpt into one tidy line
- [logStepCardDebug](format.mjs#L60) — One NDJSON diagnostic line for process-card delivery (local debug)
- [nonEmptyString](format.mjs#L64) — 投递与回调解析：non empty string
- [callbackObject](format.mjs#L69) — Accept SDK payload fields that may already be objects or JSON strings
- [callbackSingleOption](format.mjs#L81) — Normalize a single-select value without corrupting valid commas in an id/path
- [callbackMultiOptionValues](format.mjs#L108) — Normalize multi-select values across current and legacy SDK shapes

## 事件序列与发送者 · [history](history.mjs)

- [validLastSeq](history.mjs#L3) — 事件序列与发送者：valid last seq
- [validEventSeq](history.mjs#L7) — 事件序列与发送者：valid event seq
- [watchBoundary](history.mjs#L11) — 事件序列与发送者：watch boundary
- [watchNeedsBaseline](history.mjs#L17) — 事件序列与发送者：watch needs baseline
- [orderedHistoryEvents](history.mjs#L21) — 事件序列与发送者：ordered history events
- [senderOpenId](history.mjs#L28) — 事件序列与发送者：sender open id
- [strictSenderOpenId](history.mjs#L33) — 事件序列与发送者：strict sender open id

## 补配状态校验 · [repair-validation](repair-validation.mjs)

- [abortableDelay](repair-validation.mjs#L4) — 补配状态校验：abortable delay
- [repairSnapshot](repair-validation.mjs#L24) — 补配状态校验：repair snapshot
- [safeRepairUrl](repair-validation.mjs#L65) — 补配状态校验：safe repair url

## 交互与状态判定 · [interaction-state](interaction-state.mjs)

- [canClaimInteractionReply](interaction-state.mjs#L5) — 交互与状态判定：can claim interaction reply
- [ensureStatus](interaction-state.mjs#L13) — 交互与状态判定：ensure status
- [isToolJobCompletion](interaction-state.mjs#L24) — 交互与状态判定：is tool job completion

## 依赖注入与启动 · [initialize](initialize.mjs)

- [bridgeInitialize](initialize.mjs#L17) — 依赖注入与启动：initialize

## 重启后恢复镜像 · [mirror-recovery](mirror-recovery.mjs)

- [bridgeSealOrphanMirrors](mirror-recovery.mjs#L10) — Recover only a known finished turn, using its last successful card JSON
- [bridgeClearMirrorRecovery](mirror-recovery.mjs#L85) — 重启后恢复镜像：clear mirror recovery

## 引擎配置与会话创建 · [engine](engine.mjs)

- [bridgeSetGroupResponseMode](engine.mjs#L16) — 引擎配置与会话创建：set group response mode
- [bridgeSetMentionTopicReply](engine.mjs#L20) — 引擎配置与会话创建：set mention topic reply
- [bridgeSetMenuOnNew](engine.mjs#L24) — 引擎配置与会话创建：set menu on new
- [bridgeSetStepPush](engine.mjs#L28) — 引擎配置与会话创建：set step push
- [bridgeSetStepPushMode](engine.mjs#L32) — 引擎配置与会话创建：set step push mode
- [bridgeSetEngineMode](engine.mjs#L51) — 引擎配置与会话创建：set engine mode
- [bridgeWorkspaceCwdFor](engine.mjs#L63) — 引擎配置与会话创建：workspace cwd for
- [bridgeAskWithConfiguredEngine](engine.mjs#L166) — DeepSeek → Harness ask; Cursor → local @cursor/sdk; Codex → local CLI
- [bridgeStartEngineConversation](engine.mjs#L268) — 引擎配置与会话创建：start engine conversation
- [bridgeSetVoice](engine.mjs#L315) — 引擎配置与会话创建：set voice
- [bridgeGetStepPushMode](engine.mjs#L319) — 引擎配置与会话创建：get step push mode
- Codex runtime：[resolveCodexBin](../codex-engine-runtime.mjs) / [loadCodexModelCatalog](../codex-engine-runtime.mjs) / [askCodex](../codex-engine-runtime.mjs) / [createCodexThreadStore](../codex-engine-runtime.mjs)

## 入站话题与回复锚点 · [topic-binding](topic-binding.mjs)

- [bridgeIsAddressed](topic-binding.mjs#L7) — 入站话题与回复锚点：is addressed
- [bridgeIsMentioned](topic-binding.mjs#L18) — Whether this message mentions the bot
- [bridgeResolveKey](topic-binding.mjs#L25) — 入站话题与回复锚点：resolve key
- [bridgeRememberTopicReply](topic-binding.mjs#L44) — Record whether replies anchored on `messageId` should stay in a topic
- [bridgeReplyInThreadFor](topic-binding.mjs#L58) — Whether a reply anchored on `replyTo` must ask Feishu to keep it in a topic
- [bridgePruneRootCandidates](topic-binding.mjs#L67) — Drop expired root candidates so a silently dropped reply cannot leak memory
- [bridgeRememberTopicRoot](topic-binding.mjs#L74) — Track a main-feed root this bot will auto-open as a topic, bounded + TTL'd
- [bridgeForgetTopicRoot](topic-binding.mjs#L88) — Forget a root candidate once its topic opened or the reply degraded
- [bridgeRegisterTopicFromReply](topic-binding.mjs#L94) — Persist thread_id once Feishu auto-opened a topic from a managed root
- [bridgeRegisterTopicReply](topic-binding.mjs#L106) — Record the topic for a root this bot asked Feishu to open
- [bridgeEnsureTopicRegistered](topic-binding.mjs#L121) — Fallback for a threaded reply that reported no thread_id: ask Feishu which topic the replied-to message now belongs to
- [bridgeReadTopicThreadId](topic-binding.mjs#L135) — The topic a message belongs to, or null when it is not in one
- [bridgeRegisterTopicThreadId](topic-binding.mjs#L155) — Persist thread_id when the reply anchor is a root this bot auto-opened
- [bridgeRememberConversationRoute](topic-binding.mjs#L172) — Remember where a conversation posts, so a turn opened outside the IM can render into it later

## 接收消息与排队分流 · [inbound](inbound.mjs)

- [bridgeAccept](inbound.mjs#L35) — 接收消息与排队分流：accept
- [bridgeCaptureGroupHistoryThenAccept](inbound.mjs#L40) — 接收消息与排队分流：capture group history then accept
- [bridgeAcceptInbound](inbound.mjs#L78) — 接收消息与排队分流：accept inbound

## 访问结果、队列与错误收尾 · [message-queue](message-queue.mjs)

- [bridgeFinishBatchResult](message-queue.mjs#L9) — 访问结果、队列与错误收尾：finish batch result
- [bridgeLogAccessDenied](message-queue.mjs#L35) — 访问结果、队列与错误收尾：log access denied
- [bridgeFinishAccessDecision](message-queue.mjs#L43) — 访问结果、队列与错误收尾：finish access decision
- [bridgeEnqueueMessage](message-queue.mjs#L76) — 访问结果、队列与错误收尾：enqueue message
- [bridgeRecordFailure](message-queue.mjs#L107) — 访问结果、队列与错误收尾：record failure
- [bridgeSendFailure](message-queue.mjs#L122) — 访问结果、队列与错误收尾：send failure
- [bridgeHandleMessageFailure](message-queue.mjs#L131) — 访问结果、队列与错误收尾：handle message failure
- [bridgeWaitForIdle](message-queue.mjs#L162) — 访问结果、队列与错误收尾：wait for idle

## 快速命令处理 · [fast-command](fast-command.mjs)

- [bridgeCardDataSignal](fast-command.mjs#L12) — 快速命令处理：card data signal
- [bridgeHasPendingInteraction](fast-command.mjs#L17) — 快速命令处理：has pending interaction
- [bridgeProcessFastCommand](fast-command.mjs#L21) — 快速命令处理：process fast command；Codex 进行中的 `/stop` 会中止当前 CLI 进程

## 分派命令或执行对话 · [dispatch](dispatch.mjs)

- [bridgeHandle](dispatch.mjs#L35) — 分派命令或执行对话：handle

## 应用补配与授权状态 · [repair](repair.mjs)

- [bridgeHandleRepairCommand](repair.mjs#L9) — 应用补配与授权状态：handle repair command
- [bridgeRepairArgs](repair.mjs#L86) — 应用补配与授权状态：repair args
- [bridgeStartRepair](repair.mjs#L95) — 应用补配与授权状态：start repair
- [bridgeWaitForRepairLink](repair.mjs#L196) — 应用补配与授权状态：wait for repair link
- [bridgeRefreshRepairAttempt](repair.mjs#L212) — 应用补配与授权状态：refresh repair attempt
- [bridgeMonitorRepair](repair.mjs#L227) — 应用补配与授权状态：monitor repair
- [bridgeSendRepairLink](repair.mjs#L270) — 应用补配与授权状态：send repair link
- [bridgeSendRepairQr](repair.mjs#L287) — 应用补配与授权状态：send repair qr
- [bridgeRepairStatusText](repair.mjs#L320) — 应用补配与授权状态：repair status text

## 卡片回调验证、去重与排队 · [card-events](card-events.mjs)

- [bridgeOnCardAction](card-events.mjs#L17) — Card button callback (card.action.trigger)
- [bridgePruneCompletedCardActions](card-events.mjs#L193) — 卡片回调验证、去重与排队：prune completed card actions
- [bridgeRememberCompletedCardAction](card-events.mjs#L204) — 卡片回调验证、去重与排队：remember completed card action
- [bridgeNotifyCardOverflow](card-events.mjs#L211) — 卡片回调验证、去重与排队：notify card overflow
- [bridgeQueueCardAction](card-events.mjs#L238) — 卡片回调验证、去重与排队：queue card action

## 分派卡片动作 · [card-actions](card-actions.mjs)

- [bridgeHandleCardAction](card-actions.mjs#L19) — 分派卡片动作：handle card action

## 菜单、工作区与会话导航 · [navigation](navigation.mjs)

- [bridgeHandleNewSessionMenu](navigation.mjs#L16) — 菜单、工作区与会话导航：handle new session menu
- [bridgeRememberMenu](navigation.mjs#L72) — 菜单、工作区与会话导航：remember menu
- [bridgeTakeMenu](navigation.mjs#L81) — 菜单、工作区与会话导航：take menu
- [bridgeHandleMenuPick](navigation.mjs#L91) — 菜单、工作区与会话导航：handle menu pick
- [bridgeVisibleSessions](navigation.mjs#L144) — The sessions visible under the bot's archived policy
- [bridgeConversationWorkspace](navigation.mjs#L151) — 菜单、工作区与会话导航：conversation workspace
- [bridgeShowSessions](navigation.mjs#L157) — 菜单、工作区与会话导航：show sessions
- [bridgeShowWorkspaces](navigation.mjs#L221) — 菜单、工作区与会话导航：show workspaces
- [bridgeBindSession](navigation.mjs#L238) — 菜单、工作区与会话导航：bind session
- [bridgeSwitchWorkspace](navigation.mjs#L256) — 菜单、工作区与会话导航：switch workspace

## 结果记录、沉淀与收件人 · [result-memory](result-memory.mjs)

- [bridgeMakeAlienResult](result-memory.mjs#L13) — 结果记录、沉淀与收件人：make alien result
- [bridgeRememberAlienCard](result-memory.mjs#L43) — 结果记录、沉淀与收件人：remember alien card
- [bridgeMemoryAction](result-memory.mjs#L50) — 结果记录、沉淀与收件人：memory action
- [bridgeUpdateAlienResult](result-memory.mjs#L96) — 结果记录、沉淀与收件人：update alien result
- [bridgeNotifyAlienRecipient](result-memory.mjs#L120) — 结果记录、沉淀与收件人：notify alien recipient
- [bridgeRememberVerifiedChatMember](result-memory.mjs#L172) — 结果记录、沉淀与收件人：remember verified chat member

## 结果卡投递与加急 · [result-delivery](result-delivery.mjs)

- [bridgeSendAlienResult](result-delivery.mjs#L11) — 结果卡投递与加急：send alien result
- [bridgeUrgentLongTaskResult](result-delivery.mjs#L100) — Buzz the requester in-app when a long task finishes, so a multi-minute answer is not missed
- [bridgeScheduleUnreadQuestionUrgent](result-delivery.mjs#L120) — A question nobody has read three minutes later is buzzed in-app once
- [bridgeUrgentAppMessage](result-delivery.mjs#L145) — One in-app buzz for `userId` on a message the bot itself sent
- [bridgeReportUrgentFailure](result-delivery.mjs#L158) — 结果卡投递与加急：report urgent failure

## 卡片发送、更新与回调登记 · [card-transport](card-transport.mjs)

- [bridgeRememberCardRoute](card-transport.mjs#L6) — 卡片发送、更新与回调登记：remember card route
- [bridgePatchCardMessage](card-transport.mjs#L39) — 已处理交互卡的原地替换。patch 失败仅记录警告并明确降级—— 回执缺失不应影响答案提交，也不得像 #sendCard 那样回退成发送新卡。
- [bridgeCardRequest](card-transport.mjs#L56) — 卡片发送、更新与回调登记：card request
- [bridgeSendCard](card-transport.mjs#L64) — 卡片发送、更新与回调登记：send card

## 菜单展示与标题 · [menu](menu.mjs)

- [bridgeSendMenuCard](menu.mjs#L11) — 菜单展示与标题：send menu card
- [bridgeResolveSessionTitle](menu.mjs#L123) — Resolve a human-readable title for a bound session when available

## 引擎、模型与预设草稿 · [model-settings](model-settings.mjs)

- [bridgeShowPresetCard](model-settings.mjs#L13) — Fetch the preset catalog and show the preset selection card.
- [bridgeShowModelCard](model-settings.mjs#L28) — Fetch the model catalog and show the model selection card.
- [bridgeLoadModelCatalog](model-settings.mjs#L37) — 引擎、模型与预设草稿：load model catalog
- [bridgeSeedModeDraft](model-settings.mjs#L50) — 引擎、模型与预设草稿：seed mode draft
- [bridgeShowModeCard](model-settings.mjs#L64) — 引擎、模型与预设草稿：show mode card
- [bridgeHandleModeDraft](model-settings.mjs#L98) — 引擎、模型与预设草稿：handle mode draft
- [bridgeConfirmModeCard](model-settings.mjs#L134) — 引擎、模型与预设草稿：confirm mode card
- [bridgeCloseModeCard](model-settings.mjs#L235) — 引擎、模型与预设草稿：close mode card

## 状态、停止、插话与模型选择 · [controls](controls.mjs)

- [bridgeShowStatusText](controls.mjs#L24) — Gather system status and show the status card.
- [bridgeShowStatusCard](controls.mjs#L52) — 状态、停止、插话与模型选择：show status card
- [bridgeShowHelpCard](controls.mjs#L107) — Show the help card with all command descriptions.
- [bridgeHandleCompact](controls.mjs#L118) — Run the /compact command and show the result.
- [bridgeHandleClear](controls.mjs#L130) — Run /clear while retaining the current Session binding
- [bridgeHandleStop](controls.mjs#L148) — Stop the running task in the bound session (mirrors `/stop`); Codex aborts the in-flight CLI turn.
- [bridgeShowSteerCard](controls.mjs#L189) — Show the steer card (quick-select dropdown + free-text input).
- [bridgeSendSteer](controls.mjs#L198) — Send a steer instruction to the bound session (mirrors `/steer <text>`).
- [bridgeHandlePresetDefault](controls.mjs#L228) — Reset the preset to follow the Host default.
- [bridgeHandlePresetSelect](controls.mjs#L250) — Handle preset selection from the preset dropdown.
- [bridgeHandleReasoningSelect](controls.mjs#L279) — Handle model selection from the model dropdown
- [bridgeHandleModelSelect](controls.mjs#L301) — 状态、停止、插话与模型选择：handle model select

## 延期任务结果投递 · [deferred](deferred.mjs)

- [bridgeDeliverDeferredOutcome](deferred.mjs#L8) — 延期任务结果投递：deliver deferred outcome
- [bridgeDeliverDeferredText](deferred.mjs#L23) — 延期任务结果投递：deliver deferred text

## 事件订阅与完成通知 · [watches](watches.mjs)

- [bridgeEnsureEventWatcher](watches.mjs#L14) — 事件订阅与完成通知：ensure event watcher
- [bridgeQueueEventTask](watches.mjs#L47) — 事件订阅与完成通知：queue event task
- [bridgePruneObservedCompletionEvents](watches.mjs#L61) — 事件订阅与完成通知：prune observed completion events
- [bridgeRecordObservedCompletion](watches.mjs#L100) — 事件订阅与完成通知：record observed completion
- [bridgeResolveWatchTarget](watches.mjs#L131) — Resolve a /watch target READ-ONLY: a session id is validated against the registered workspaces' listings, an index against the current workspace
- [bridgeFreshWatchTargets](watches.mjs#L181) — 事件订阅与完成通知：fresh watch targets
- [bridgeScheduleCompensation](watches.mjs#L203) — 事件订阅与完成通知：schedule compensation
- [bridgeRunWatch](watches.mjs#L228) — 事件订阅与完成通知：run watch
- [bridgeRunUnwatch](watches.mjs#L307) — 事件订阅与完成通知：run unwatch
- [bridgeShowWatchList](watches.mjs#L336) — 事件订阅与完成通知：show watch list

## 会话同步与过程镜像 · [session-mirror](session-mirror.mjs)

- [bridgeIsImTurn](session-mirror.mjs#L14) — True while this bridge owns the IM ask; capture before queuing events
- [bridgeBeginImTurn](session-mirror.mjs#L21) — 会话同步与过程镜像：begin im turn
- [bridgeEndImTurn](session-mirror.mjs#L23) — 会话同步与过程镜像：end im turn
- [bridgeEnsureAlienTurnClock](session-mirror.mjs#L26) — Ensure Alien Buddy can compute total duration even when step-push is off
- [bridgeMirrorKey](session-mirror.mjs#L44) — 会话同步与过程镜像：mirror key
- [bridgeRestoreMirrorCard](session-mirror.mjs#L46) — 会话同步与过程镜像：restore mirror card
- [bridgeScheduleMirrorCheck](session-mirror.mjs#L59) — 会话同步与过程镜像：schedule mirror check
- [bridgeMirrorHistory](session-mirror.mjs#L69) — 会话同步与过程镜像：mirror history
- [bridgeCheckMirror](session-mirror.mjs#L90) — 会话同步与过程镜像：check mirror
- [bridgeFinishSessionSyncMirror](session-mirror.mjs#L106) — 会话同步与过程镜像：finish session sync mirror
- [bridgeDeliverSessionSyncMirror](session-mirror.mjs#L135) — 会话同步与过程镜像：deliver session sync mirror
- [bridgeFeedSessionSyncTurn](session-mirror.mjs#L144) — 会话同步与过程镜像：feed session sync turn
- [bridgeHasConversationFor](session-mirror.mjs#L219) — Any conversation route bound to this session (the goal-round target)

## 目标轮次同步 · [goal-rounds](goal-rounds.mjs)

- [bridgeFeedGoalRoundTurn](goal-rounds.mjs#L27) — A goal round is injected by the Harness goal driver: no inbound message opened it, so the step-card ladder of #answerWithStepPush never runs and a conversation bound to that session stays silent for the whole round
- [bridgeApplyGoalRoundEvent](goal-rounds.mjs#L95) — Stream one round event into the round's card
- [bridgeReleaseGoalRounds](goal-rounds.mjs#L144) — Drop round bookkeeping without touching the cards, so an ask that is about to render into the same conversation keeps its own card.
- [bridgeGoalRoundTurn](goal-rounds.mjs#L157) — The turn a goal round belongs to
- [bridgeGoalRoundsFor](goal-rounds.mjs#L165) — 目标轮次同步：goal rounds for
- [bridgeOpenGoalRounds](goal-rounds.mjs#L175) — 目标轮次同步：open goal rounds
- [bridgeSessionSyncOpenIds](goal-rounds.mjs#L238) — Peers whose synced DM already mirrors this session with this bot
- [bridgeIsSyncedDmKey](goal-rounds.mjs#L253) — The plain peer DM key the session-sync mirror delivers into
- [bridgeSealGoalRound](goal-rounds.mjs#L262) — 目标轮次同步：seal goal round
- [bridgeDeliverToolJobResult](goal-rounds.mjs#L287) — 目标轮次同步：deliver tool job result

## 完成事件投递与补偿 · [completion](completion.mjs)

- [bridgeOnHarnessEvent](completion.mjs#L9) — 完成事件投递与补偿：on harness event
- [bridgeDeliverCompletion](completion.mjs#L49) — 完成事件投递与补偿：deliver completion
- [bridgeCompensateSession](completion.mjs#L95) — 完成事件投递与补偿：compensate session
- [bridgeCompensateMissedEvents](completion.mjs#L162) — Replay recent turn completions missed while the mux was disconnected

## 回复、语音与附件投递 · [answer-delivery](answer-delivery.mjs)

- [bridgeInteractionAskOptions](answer-delivery.mjs#L15) — 回复、语音与附件投递：interaction ask options
- [bridgeSendAnswerText](answer-delivery.mjs#L39) — 回复、语音与附件投递：send answer text
- [bridgeSendAnswerMarkdown](answer-delivery.mjs#L53) — 回复、语音与附件投递：send answer markdown
- [bridgeMaybeSendVoiceReply](answer-delivery.mjs#L65) — 回复、语音与附件投递：maybe send voice reply
- [bridgeSendVoiceAnswer](answer-delivery.mjs#L76) — 回复、语音与附件投递：send voice answer
- [bridgeDeliverArtifacts](answer-delivery.mjs#L106) — 回复、语音与附件投递：deliver artifacts

## 过程卡内容与流式累积 · [step-content](step-content.mjs)

- [bridgeStepIntentSummary](step-content.mjs#L11) — One-line intent summary built from a tool call's JSON arguments
- [bridgeFormatStepToolPost](step-content.mjs#L37) — Render one tool call as a rich-text post: headline + folded code block
- [bridgeSendStepMessage](step-content.mjs#L64) — Push one step message through the conversation's serial step queue: the 250ms minimum interval guards Feishu's 5 QPS per-chat limit, and a turn past the message cap stays silent (circuit breaker) while the final answer still follows
- [bridgeStepCardBranding](step-content.mjs#L105) — Process card stays secondary (no purple Alien Buddy twin)
- [bridgeClearStepCardAnswer](step-content.mjs#L113) — Drop streamed answer draft so the process card stays process-only
- [bridgeEnsureStepCard](step-content.mjs#L122) — Ensure the per-turn card state exists without scheduling a render
- [bridgeNoteUserSupplement](step-content.mjs#L157) — Fold a busy-path follow-up into the live process card's thinking notes
- [bridgeAppendStepCardUpdate](step-content.mjs#L192) — 过程卡内容与流式累积：append step card update
- [bridgePushPanelLine](step-content.mjs#L219) — Append one line to a foldable panel, shedding oldest lines past budget
- [bridgeStreamStepCardAnswer](step-content.mjs#L248) — Stream one finalized assistant step into the card as the live answer draft: the newest step rewrites the draft blocks, so the answer grows in place like ZCode's streaming card
- [bridgeWriteStepCardAnswer](step-content.mjs#L258) — Replace the draft interval with `text` chunked into splitter-safe blocks
- [bridgeMorphStepCardAnswerToNote](step-content.mjs#L285) — Convert the live answer draft into a folded thinking note in place

## 过程卡渲染、分页与落盘 · [step-render](step-render.mjs)

- [bridgeQueueStepCardRender](step-render.mjs#L11) — 过程卡渲染、分页与落盘：queue step card render
- [bridgePersistMirrorState](step-render.mjs#L39) — Persist the mirror state for a session-sync card after a successful render
- [bridgeDeliverStepCardContent](step-render.mjs#L57) — Sync only this interaction's cards; earlier interactions remain sealed
- [bridgeSyncStepCardChunks](step-render.mjs#L118) — 过程卡渲染、分页与落盘：sync step card chunks
- [bridgeRenderStepCardNow](step-render.mjs#L146) — 过程卡渲染、分页与落盘：render step card now
- [bridgeFinishStepCard](step-render.mjs#L183) — Seal the turn's card with a terminal status and the final answer
- [bridgeStepCardToolBlock](step-render.mjs#L239) — 过程卡渲染、分页与落盘：step card tool block
- [bridgeMarkStepStopRequested](step-render.mjs#L246) — Flag the in-flight streaming-card turn as user-stopped (seals 已停止)
- [bridgeRotateStepCard](step-render.mjs#L257) — Freeze the live process card before an approval/question card renders; later steps stream into a fresh card below the interaction (mirrors the main streaming path's rotate)
- [bridgePatchStepCard](step-render.mjs#L283) — 过程卡渲染、分页与落盘：patch step card

## 过程消息与思考心跳 · [heartbeat](heartbeat.mjs)

- [bridgeSendStepPost](heartbeat.mjs#L15) — Rich-text (post) delivery for step messages
- [bridgeReplyStepMessage](heartbeat.mjs#L73) — Reply with one msg_type; throws errors carrying the structured Feishu code
- [bridgeIsRetriableSendError](heartbeat.mjs#L99) — Rate-limit / transient send errors are worth one more attempt
- [bridgeFormatElapsed](heartbeat.mjs#L106) — 过程消息与思考心跳：format elapsed
- [bridgeRecallPendingHeartbeats](heartbeat.mjs#L119) — 撤回待撤回心跳清单：撤回成功（recallMessage 返回 true）的 id 移出队列； 失败的保留，待下个真实事件/回合结束边界重试，单条最多尝试 STEP_PUSH_HEARTBEAT_RECALL_ATTEMPTS 次后放弃并告警（消息可能已被手动 删除或接口持续受限，避免队列无限增长）。live 心跳撤回失败且仍在队列时 保留 heartbeatMessageId：消息仍在会话里，看门狗继续原地刷新同一条， 而不是另建一条造成重复。
- [bridgeRecallLateHeartbeat](heartbeat.mjs#L145) — 撤回一条刚创建、但创建返回时已过时（回合已结束或创建在途期间出现了 真实活动）的心跳：成功即丢弃；失败则按失败保留策略入队，待下个边界重试。
- [bridgeStartThinkingStatusWatchdog](heartbeat.mjs#L161) — 思考中状态看门狗：直推回合内静默满阈值时推送/原地刷新一条「⏳ 正在思考中…」 心跳 post；真实事件或回合结束时撤回。轮询检查可注入 stepPushClock（测试 手动推进时钟），生命周期归属当前回合（stop 后循环退出）。

## 构建模型输入 · [prompt](prompt.mjs)

- [bridgePreparePrompt](prompt.mjs#L9) — 构建模型输入：prepare prompt

## 执行过程卡回合 · [step-turn](step-turn.mjs)

- [bridgeAnswerWithStepPush](step-turn.mjs#L28) — 分步直推：`#answerWithStream` 流式分支在开关开启时的完整替代路径。 过程（工具调用、助手中间说明）与最终答案均以富文本 post 逐条直推 （工具参数折叠为代码块）；post 失败走既有纯文本降级。

## 执行流式答复回合 · [stream-turn](stream-turn.mjs)

- [bridgeAnswerWithStream](stream-turn.mjs#L15) — 执行流式答复回合：answer with stream

## 处理追问与提交答案 · [question-reply](question-reply.mjs)

- [bridgeProcessInteractionReply](question-reply.mjs#L12) — 处理追问与提交答案：process interaction reply
- [bridgeInterruptQuestionForImage](question-reply.mjs#L77) — 处理追问与提交答案：interrupt question for image
- [bridgeSubmitQuestionAnswer](question-reply.mjs#L111) — 处理追问与提交答案：submit question answer

## 交互呈现、恢复与关闭 · [interactions](interactions.mjs)

- [bridgeApprovalContext](interactions.mjs#L11) — 交互呈现、恢复与关闭：approval context
- [bridgePresentSessionSyncApproval](interactions.mjs#L18) — 交互呈现、恢复与关闭：present session sync approval
- [bridgePresentSessionSyncQuestion](interactions.mjs#L25) — Use the normal question/reply state machine without submitting a new IM prompt
- [bridgeHandleInteraction](interactions.mjs#L80) — 交互呈现、恢复与关闭：handle interaction
- [bridgeHandleInteractionResolved](interactions.mjs#L181) — 交互呈现、恢复与关闭：handle interaction resolved
- [bridgePresentInteraction](interactions.mjs#L192) — 交互呈现、恢复与关闭：present interaction
- [bridgeIsAnsweredInteraction](interactions.mjs#L265) — 交互呈现、恢复与关闭：is answered interaction
- [bridgeRememberResolvedInteraction](interactions.mjs#L273) — 交互呈现、恢复与关闭：remember resolved interaction
- [bridgeIsResolvedQuestionReply](interactions.mjs#L280) — 交互呈现、恢复与关闭：is resolved question reply
- [bridgeDiscardResolvedInteractionReply](interactions.mjs#L292) — 交互呈现、恢复与关闭：discard resolved interaction reply
- [bridgeTakePendingInteraction](interactions.mjs#L300) — 交互呈现、恢复与关闭：take pending interaction
- [bridgeClearPendingInteraction](interactions.mjs#L312) — 交互呈现、恢复与关闭：clear pending interaction
- [bridgeCancelPendingInteraction](interactions.mjs#L316) — 交互呈现、恢复与关闭：cancel pending interaction

## 状态反应与消息发送 · [outbound](outbound.mjs)

- [bridgeProgressText](outbound.mjs#L7) — 状态反应与消息发送：progress text
- [bridgeBeginReaction](outbound.mjs#L16) — 状态反应与消息发送：begin reaction
- [bridgeRemoveProcessingReaction](outbound.mjs#L27) — 状态反应与消息发送：remove processing reaction
- [bridgeFinishReaction](outbound.mjs#L31) — 状态反应与消息发送：finish reaction
- [bridgeSend](outbound.mjs#L36) — 状态反应与消息发送：send

## 每机器人状态 · [state](state.mjs)

- [createState](state.mjs#L8) — 每机器人状态：create state
