# AuraBot · 大肥鱼

![AuraBot · 大肥鱼](data/assets/banner.svg)

AuraBot 是运行在 DeepSeek Harness 上的聊天机器人框架。你可以为机器人设置人格和声音，让它记住聊天偏好，再接入 QQ、Telegram 等平台。

**[从安装到第一次对话](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/prepare)** · [English](data/README_EN.md)

## 安装 AuraBot V2

在 DeepSeek Harness 打开「插件 → 添加插件」，输入下面的 npm 包名和精确版本号，点击「安装」，完成后点击「立即启用」。

```text
dsh-aurabot-qq@2.0.0-echo.3
```

新版本刚发布时，宿主按标签安装可能选到旧版。需要指定版本时，请使用完整版本号。V2 预览版使用独立的 npm 标签，`latest` 仍是 V1。

安装后可在「概览」或「关于」检查更新，在「备份」切换已发布的 V2 版本。确认后由 DSH 管理安装。

从 Echo.3 起，V2 预览版共用数据文件夹下的 `v2/external`。首次启动时，框架在所选位置查找 Beta、Canvas、Dive 和 Echo，按此顺序合并副本。相同插件实例的配置按字段补齐，冲突以新版本为准。仅启动过、可确认未使用的默认配置不会覆盖已有配置。只在旧版出现的实例保留配置和数据，默认停用。

旧目录保留，回退旧版本可继续使用原数据。迁移只执行一次，回退期间的改动不会自动同步，主动重置后也不会再次导入。升级前建议导出完整备份，预留足够的磁盘空间。正式版将从 `v2/external` 复制到 `v2`。

首次安装时，选择宿主机上的数据文件夹。可以保留默认位置，或点击「我无法选择文件夹」输入绝对路径。V1 数据由向导从 `DSH_HOME/plugins-data/aurabot` 检测，按需选择并确认后才会导入。


已有本版本数据或指定了 `AURABOT_DATA_DIR` 的安装沿用原位置。首次设置保存在 `DSH_HOME/plugins-data/aurabot/.v2-storage.json`，显式环境变量优先。未设置 `DSH_HOME` 时使用用户主目录下的 `.dsh`。

在「概览」底部发送 `inspect`。收到平台、频道和用户信息，就可以配置模型、开始试聊了。

想接入其他平台、安装插件或参与开发？请看 [AuraBot 文档](https://aureth-labs.github.io/dsh-aurabot-qq-docs/)。

### 本地运行

| 命令 | 运行方式 |
| --- | --- |
| `pnpm dev` | 加载本地源码并热编译，面板显示 npm 发布版本，源码升级仍用 `pnpm run upgrade`。 |
| `pnpm prod` | 同样热编译本地源码，按面板选择的通道检查更新，使用生产环境的安装流程。等价于 `pnpm dev --env=production`。 |
| `pnpm start` | 启动 DSH 配置档中已安装的版本。 |

只有 `AURABOT_DEV=1` 启用开发模式。源码预览与日常开发共用当前 DSH 配置档。确认安装更新会实际更换配置档内的安装包，安装后请退出预览，运行 `pnpm start` 验证新版本。
