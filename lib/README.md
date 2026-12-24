# 插件实现导航

| 要改什么 | 入口 |
| --- | --- |
| 收发消息、过程卡、命令、回调、沉淀、会话同步 | [Bridge 全部领域函数地图](../src/channels/feishu/bridge/README.md) |
| 两个飞书话题进入同一个 DSH 会话、首条消息与追问绑定 | [sessions-router 策略与函数地图](sessions-router/README.md) |
| 飞书右侧聊天记录和仓库 Markdown 的排版、样式 | [浏览器页面目录](../browser/README.md) |
| 侧栏访问校验、按轮读取数据 | [Host 页面控制器](../plugin-src/host/session-view.mjs) |

本目录的 index.js、client.js 是构建产物；sessions-router/ 是源码，构建时打进 Host。不要直接修改 bundle。
