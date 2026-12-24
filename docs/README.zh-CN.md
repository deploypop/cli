# DeployPop CLI

[English](../README.md) · [npm](https://www.npmjs.com/package/deploypop) · [服务端](https://github.com/deploypop/server/blob/main/README.zh-CN.md) · [架构图](https://github.com/deploypop/.github/blob/main/architecture/README.zh-CN.md)

在项目目录里运行一条命令，拿到验证过的 HTTPS 链接。以后改完代码，在原目录再次发布，网址保持不变。无需创建远程 Git 仓库。

**发布需要邮箱邀请，所有托管应用均公开访问。** 访客无需登录，域名会进入公开证书日志。请勿发布密钥、客户资料或其他敏感内容。

## 第一次发布

准备 Node.js 20 或以上版本和 npm。在项目目录打开终端，先检查文件。没有邀请也可以试用这一步。

```sh
npx deploypop preview
```

检查识别出的项目类型、上传清单和数据计划。预览只在本机读取文件，不执行构建或上传。确认要发布时，再运行下面的命令。

```sh
npx deploypop deploy
```

1. 首次使用时，核对 npx 提示的包名和版本。在发起登录的终端输入受邀邮箱和 8 位验证码。验证码 5 分钟内有效，60 秒后可输入 `r` 重发。
2. 核对服务地址、目标应用、文件和数据库或附件计划。确认后才会上传。
3. 等到终端显示**可分享**，再复制链接。CLI 会通过 HTTPS 核对本次发布号和镜像摘要。

试着改一下页面标题，在原目录再次运行 `npx deploypop deploy`，然后刷新刚才的链接查看变化。

## 支持哪些项目

| 项目 | 发布前检查 |
| --- | --- |
| 静态网站 | 根目录有 `index.html`，也可直接指定已有产物目录，如 `dist` |
| Vite | npm 项目包含 Vite 依赖和 `build` 脚本，默认输出到 `dist` |
| Node.js | 有 `start` 脚本，HTTP 服务监听 `process.env.PORT` |

建议保留 `package-lock.json`。依赖下载后，安装钩子和构建命令需要能离线执行。私有依赖和复杂工作区可能需要调整。

## 内测名额

每个受邀个人工作区可发布 **10 个静态或 Vite 应用，另加 1 个 Node.js 应用**。有无数据库都计入后端名额。同类应用原址更新不重复占用名额。

[npm 版](https://www.npmjs.com/package/deploypop)从 0.1.1 起会显示已用名额，仓库源码与 npm 版本可能不同。旧版若提示队列繁忙，可用 `npx deploypop@latest list` 核对。应用 ID 最多 11 个，已创建但上传失败的应用也占用 ID，可在原目录重试。解除本机绑定不会删除服务端应用。

## 发布后常用命令

| 命令 | 用途 |
| --- | --- |
| `npx deploypop list` | 查询应用 ID 和名额 |
| `npx deploypop status` | 查看最近一次发布、已验收版本和运行状态 |
| `npx deploypop logs` | 查看已验收版本的近期日志 |
| `npx deploypop history` | 找到之前验收通过的版本 |
| `npx deploypop rollback 1` | 确认用第 1 版镜像重新发布 |
| `npx deploypop logout` | 退出当前设备的登录 |

如果构建失败，先用 `status` 检查原网址是否仍在运行旧版。**回滚代码不会撤销数据库写入。**

## 更多帮助

登录需要可用的系统凭据库。macOS 使用钥匙串，Windows 使用凭据管理器，Linux 需要 Secret Service。请保留 npm 的平台可选依赖。也可用 `npm install -g deploypop` 安装，之后省略 `npx`。

- [文件过滤](guide.zh-CN.md#本地预览与文件过滤) · [数据库与附件](guide.zh-CN.md#部署前核对数据库和附件) · [首次迁移](guide.zh-CN.md#首次带上已有数据)
- [多账号与本地开发](guide.zh-CN.md#连接本地开发服务) · [运行故障](guide.zh-CN.md#应用出问题时) · [资源模型](architecture/002-service-bindings.md)
- 在源码目录运行 `npm ci --ignore-scripts` 和 `npm test`。[反馈问题](https://github.com/deploypop/cli/issues)时请附版本、框架、预期结果和脱敏报错。
