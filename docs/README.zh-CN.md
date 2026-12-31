<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./assets/cli-dark.png">
  <img alt="DeployPop CLI · 把电脑上做好的网页发布到网上，让别人用手机也能打开" src="./assets/cli-light.png" width="100%">
</picture>

[English](https://github.com/deploypop/cli#readme) · **简体中文**　 [反馈问题](https://github.com/deploypop/cli/issues) · [功能更新](#功能更新)

用 **DeployPop** 把电脑上的网页发到网上，别人点开网址就能看。无需配置服务器或域名。

## 用 Codex 或 Claude Code 发布

安装[发布技能](agent.zh-CN.md)需要 Node.js 20 或以上和 npm。

```sh
npx -y skills add deploypop/skills -g -a codex claude-code -y
```

在作品目录开启新对话，说「用 DeployPop 帮我检查网页，等我在浏览器确认公开后发布」。首次使用自动下载配套 CLI。只检查无需登录。发布需邮箱、本机浏览器和系统凭据库，验证码只在本机授权页填写。

## 第一次发布

在网页所在的文件夹里打开终端。需要 Node.js 20 或更新版本和 npm。

<details>
<summary>用 AI 做的网页，不熟悉终端？</summary>

可以把这句话发给帮你做网页的 AI 工具。

```text
请帮我找到网页文件夹，必要时教我导出。
教我在这个文件夹里打开终端，
检查 Node.js 是否为 20 或更高版本，
并确认 npm 可用。然后带我运行
npx deploypop preview
解释哪些文件会公开，不要上传或发布。
```

</details>

### 1. 检查文件

```sh
npx deploypop preview
```

这一步只列出文件，不会上传，也不需要登录。请检查文件内容，移除密码、私人照片等。

### 2. 发布网页

> 首次验证邮箱即**免费注册**。每个账号可发布 10 个静态网页（含 Vite 静态站）和 1 个后端应用（Node.js 或 Go）。只有 Node.js 可绑定托管的 SQLite、MySQL 或 PostgreSQL。发布后的网页**公开可见**，访客无需登录。

```sh
npx deploypop deploy
```

首次发布时，在终端输入邮箱和邮件里的验证码。核对文件和发布目标，确认后才会上传。

看到 **「可分享」** 后，复制旁边的网址，用手机打开，看看网页是否显示正常。

## 功能更新

### 保留登录和第三方接口 · [v0.6.0](https://github.com/deploypop/cli/releases/tag/v0.6.0)

先运行 `npx deploypop@0.6.0 preview` 查看 Node.js 或 Go 服务用到的配置。发布时勾选需要带到线上的项目，配置文件留在电脑上。支持代理的客户端可访问 443 端口上的公网 HTTPS 接口。应用仍需自己保护页面和数据接口。发布后请试一次登录，再刷新数据。

### 排查 Go 构建失败 · [v0.5.1](https://github.com/deploypop/cli/releases/tag/v0.5.1)

在原目录运行 `npx deploypop@0.5.1 status`。如果 Go 编译失败，按提示核对编译版本和入口。项目有外部依赖且下载和命中均为零时，还需核对模块来源。更新失败时原网址可能继续显示上一个成功版本。

### 在本机检查 Go 项目 · [v0.5.0](https://github.com/deploypop/cli/releases/tag/v0.5.0)

运行 `npx deploypop@0.5.1 preview ./service --runtime go` 检查单个 Go 模块，文件不会上传。Go 服务要监听环境变量 `PORT` 指定的端口。使用 Gin 等公开依赖时要带上 `go.mod` 和 `go.sum`，确认构建器有模块代理或预置依赖。托管版构建器会向 Go 公共模块代理请求模块名和版本。自建版默认使用预置依赖。见[Go 原址更新与排错](guide.zh-CN.md#go-update)。

管理员可使用[签名升级与回退命令](https://github.com/deploypop/server/blob/main/deploy/platform/managed.md)，需要独立授权。普通应用发布权限不变。

### 分享前自动检查首页 · [v0.4.0](https://github.com/deploypop/cli/releases/tag/v0.4.0)

预检会提示资源缺失、大小写不一致和本机地址。托管发布完成后，CLI 使用本机安装的 Google Chrome 以未登录状态检查桌面和手机首页，核对版本、首屏、加载错误及布局。CLI 不会自动安装 Chrome。

在原目录运行 `npx deploypop status` 可以重新检查，不会重复上传。浏览器未安装、检查超时或遇到站外依赖时，请先人工复核。按钮、表单和业务操作仍需单独测试。

### 在浏览器确认 AI 发起的发布 · [v0.2.0](https://github.com/deploypop/cli/releases/tag/v0.2.0)

核对文件和目标后再上传，确认公网版本后才向 AI 返回分享网址。仍可使用原有终端流程。

### 发布前能看到用了多少名额 · [v0.1.1](https://github.com/deploypop/cli/releases/tag/v0.1.1)

- **还能发几个新网站？** 看到 3/10，就说明这类网站还能再发 7 个。改文字、换图片不占新名额。
- **发布不了，要不要再试？** 如果提示系统忙，等一会儿再试。名额用完时，会直接告诉你哪一类已满。

### 把电脑上的网页发到网上 · v0.1.0

- **上传前先看清单。** 无需登录即可查看哪些文件会上传，发现私人照片可以先移走。
- **关掉窗口也能查结果。** 文件传完后，随时可以回到原来的文件夹，查看网页有没有发布成功。

## 常用操作

| 我想做什么 | 在原文件夹运行 |
| --- | --- |
| 找回网址或查看发布结果 | `npx deploypop status` |
| 发布修改后的网页 | `npx deploypop deploy` |
| 查看我的应用 | `npx deploypop list` |

支持静态网页、Vite、Node.js 和单模块 Go 项目。[使用手册与排错](https://github.com/deploypop/cli/blob/main/docs/guide.zh-CN.md) · [开发日志](https://github.com/deploypop/.github/blob/main/build-log/README.zh-CN.md)
