# Alien Buddy 侧栏

从 [lib 导航](../lib/README.md) 进入。这里是飞书本机 WebView 的页面源码，不是 Desktop 设置页。采用服务端 HTML 与共享样式，浏览器无需加载脚本、字体或远程资源。

- [home.mjs](home.mjs) 的 renderHome 转给 [app/shell.mjs](../app/shell.mjs) 的 `renderWorkbench`。本机产品首页和工作台都在稳定端口 `/alien-buddy`，按 `bot` 和 `section` 分开。统一样式见 [app/styles.css](../app/styles.css)。页面清单和风格见 [app/design/README.md](../app/design/README.md)。Desktop 管理界面的背景、标题栏与 Markdown 正文样式见 [station-theme.js](../plugin-src/client/station-theme.js)。

- [pages.mjs](pages.mjs)：shell（品牌栏与文档外壳）、page（错误信息）、message（角色消息）、renderConversation（逐轮聊天与当前轮定位）、renderDocument（文档阅读与返回原轮）。
- [markdown.mjs](markdown.mjs)：escape 转义元数据；markdown 渲染段落、列表、表格、引用、代码和链接。禁用原始 HTML 和外部图片。
- [station.mjs](station.mjs)：stationNav 渲染首页和阅读页共用的常驻导航，stationCSS 提供对应品牌样式；#current 定位不能盖住当前轮次。
- [styles.css](styles.css)：侧栏宽度适配、深浅色、消息气泡、代码与表格。用户靠右，机器人回答靠左，适配窄窗口及 ASCII 架构图。
- [Host 控制器](../plugin-src/host/session-view.mjs) 负责登录、访问控制与数据读取；设计页面不需要改回调。
- 本机产品首页由 [稳定回调端口](../plugin-src/host/view-callback.mjs) 直接返回。会话页和飞书登录仍转到当前 Harness 端口。
