# 飞书会话路由

入口：[resolveSessionKey](index.mjs)。设计模式是**策略 + 有序责任链**：每条策略只决定一个维度；返回 null 就交给下一条。路由只计算绑定键，不创建 DSH 会话。Bridge 根据键排队，既有会话存储负责创建或恢复。机器人之间有独立状态存储。

| 函数（按执行顺序） | 职责 |
| --- | --- |
| [resolveSessionKey](index.mjs) | 组装事件与策略上下文，返回第一个匹配的键 |
| anchoredCard | 已知卡片的明确回复优先回原会话，校验聊天及发送者作用域 |
| knownThread | 用持久化 thread→root 映射恢复原话题，校验 chat ID |
| directTopic | 话题模式的私聊：优先根消息，其次原生 thread，再用新主消息 ID 开独立会话；命令、菜单和主会话交互单独保留 |
| mentionedRoot | 主窗口明确 @ 提问时开 managed 话题 |
| sharedOrGroupThread | 群原生话题或普通聊天走既有规则 |
| [conversationScope](keys.mjs) | 确定私聊对方或群聊 ID |
| conversationKey | 普通会话或群原生 thread 的基础键 |
| managedTopicKey / managedTopicRoot | 编码 / 提取消息根 ID |
| isTopicKey | 判断回复是否应留在话题 |

新增策略要登记函数用途、优先级和测试。**每个脚本最多 500 行**，由 [路由测试](../../test/channels/feishu/sessions-router.test.mjs) 强制检查。保留旧键格式，不把旧混合会话复制到多个话题。

**拆分边界**：这里有 1 个派发入口、5 个匹配策略和 5 个键函数，只决定消息应使用哪个键。飞书 SDK 与状态写回见 [topic-binding](../../src/channels/feishu/bridge/topic-binding.mjs)，其余入口见 [Bridge 函数地图](../../src/channels/feishu/bridge/README.md)。原 bridge.mjs 只保留对外门面。
