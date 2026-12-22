# AuraBot · 大肥鱼

![AuraBot · 大肥鱼](data/assets/banner.svg)

AuraBot 是运行在 DeepSeek Harness 上的跨平台聊天机器人框架。你可以为机器人设定性格和声音，让它记住朋友的喜好，在 QQ、Telegram 等平台和大家聊天。

**[阅读文档](https://aureth-labs.github.io/dsh-aurabot-qq-docs/)** · [English README](data/README_EN.md)

## 快速开始

> 使用容器的开发者可参阅 [Docker 接入与回归测试](docker/README.md)。

打开 DeepSeek Harness 的「插件 → 添加插件」，粘贴以下地址，安装并启用 AuraBot V2。发行包已包含控制台，桌面端无需另装 Git 或编译前端。

```text
https://github.com/aureth-labs/dsh-aurabot/releases/download/v2-latest/aurabot.tgz
```

可在「全局设置 → V2 框架版本」重装已发布的版本。上述固定入口保留在 Beta。Canvas 是分阶段重构的实验版，请在独立档案中测试，安装前先备份数据。可从 [GitHub Releases](https://github.com/aureth-labs/dsh-aurabot/releases) 选择带有 `canvas` 的版本附件，或通过 npm 安装 `dsh-aurabot-qq@canvas`。

Canvas 首版将 Silk 编码放入 QQ 适配器。内置和外接 OneBot 自动编码本地文件、网络音频与 Base64 数据，无需安装 Silk 插件。没有匹配的语音渲染器时，`<voice>` 的正文不会作为文字发出。管理功能新增 XML 渲染器目录。

## 开发与贡献

- [写第一个插件](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/first-plugin)
- [搭建开发环境](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/develop-framework)
- [看看贡献指南](https://aureth-labs.github.io/dsh-aurabot-qq-docs/dev/contributing)
