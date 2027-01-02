# AuraBot · 大肥鱼

![AuraBot · 大肥鱼](assets/banner.svg)

AuraBot is a chatbot framework for DeepSeek Harness. Give your bot a personality and a voice, let it remember preferences, and connect it to QQ, Telegram, or other chat platforms.

**[Getting started (Chinese)](https://aureth-labs.github.io/dsh-aurabot-qq-docs/guide/prepare)** · [简体中文](../README.md)

## Install AuraBot V2

In DeepSeek Harness, open **Plugins → Add plugin** and enter the npm package and exact version below. Select **Install**, then **Enable now**.

```text
dsh-aurabot-qq@2.0.0-echo.3
```

Use an exact version for a new release. The host can resolve a tag to an older package. V2 previews have separate npm tags and `latest` still points to V1.

Check for updates in **Overview** or **About**, or select a published V2 version in **Backup**. DSH manages the installation. Starting with Echo.3, all V2 previews share `v2/external` in your selected data folder. The first launch combines copies of Beta, Canvas, Dive and Echo data in that order. Newer settings take precedence by field. A verified unused default profile does not replace your settings. Instances found only in older profiles are retained but disabled. Save a full backup and allow enough free space before upgrading.

Originals remain available for rollback. Later changes do not sync between copies. Resetting the preview does not repeat the migration. The stable release will copy the preview into `v2`. Use the V1 import wizard to select any V1 data you want to bring over.

Open **Overview** in AuraBot and send `inspect`. When the reply shows your platform, channel, and user ID, you’re ready to configure a model and try a conversation.

See the [AuraBot documentation (Chinese)](https://aureth-labs.github.io/dsh-aurabot-qq-docs/) for platform setup, plugins, and development.
