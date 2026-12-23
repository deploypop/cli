# DeployPop CLI

Preview an existing project and sign in to a DeployPop server. Upload and deployment are still in development.

[Architecture decision · 资源模型](docs/architecture/002-service-bindings.md) · [Diagram · 架构图](docs/architecture/resource-model.svg)

[Go server](https://github.com/deploypop/server) · The CLI stays in this repository. The server owns resource bindings and release verification.

**Status** · In development. No package is available to install yet.

## Sign in · 邮箱登录

使用 Node.js 20 或更高版本。在本仓库执行 `npm ci --ignore-scripts` 安装系统凭据库绑定。没有发布 npm 包，无需全局安装。

在 [server](https://github.com/deploypop/server) 目录运行 `make dev`，保持终端打开。另开终端，在本仓库运行以下命令。

```sh
node bin/deploypop.js login --local
node bin/deploypop.js whoami
node bin/deploypop.js sessions
node bin/deploypop.js logout
```

输入邮箱，再从服务端提示的临时收件目录打开最新 .eml，输入隐藏的 8 位验证码。开发模式只连接本机，不会给外部邮箱发信。首次登录自动建立个人工作区。验证码 5 分钟内有效，60 秒后可以输入 r 重发。

连接自己信任的 HTTPS 服务时运行 `node bin/deploypop.js login`，按提示输入服务地址，或通过 `login --api https://HOST` 显式选择。服务端需要[配置邮件投递](https://github.com/deploypop/server/blob/main/docs/login.md)。请勿使用陌生人提供的服务或转发验证码。

- 服务地址和 Token 一起保存在系统凭据库。项目文件不能覆盖登录地址，登录请求不跟随重定向。有效会话会自动复用，切换账号或服务前先退出。
- macOS 使用钥匙串，Windows 使用系统凭据管理器，Linux 需要可用的 Secret Service。凭据库不可用时不会降级到明文文件。登录成功却无法存储时会尝试撤销新会话。
- 每次登录生成平台名和随机后缀作为设备标签，不上传系统主机名。`sessions` 显示当前设备及本人其他活跃设备的会话 ID，均不包含令牌秘密。
- `logout` 只退出本机，断网时可重试。用 `logout --device SESSION_ID` 撤销本人其他设备，需要当前设备在最近 5 分钟内登录。超过时限请先退出再重新登录。

## Try the local preview

Use Node.js 20 or newer from this checkout. The preview itself does not load the credential store.

```sh
node --test
node bin/deploypop.js preview /path/to/my-web-app
node bin/deploypop.js preview /path/to/my-web-app --json
```

The preview lists candidate files and their total size. It recognizes plain HTML sites, conventional Vite projects and Node.js projects with a start script. It reads package metadata without running scripts, building, archiving or uploading anything.

The filters use file names. They skip hidden entries, common local data, generated folders and symbolic links. They do not interpret ignore files or detect credentials embedded in source code. Treat the listing as a draft and review it locally.

## Proposed first run after deployment support lands

```sh
cd my-web-app
deploypop
```

Review the project root, upload list, build settings, required environment variable names, and destination. Confirm to upload. A successful run should print a verified HTTPS URL.

Run the same command from that folder to update the app at its existing URL. Use `deploypop status` to check the latest deployment.

## First milestone

- [x] Preview the upload locally. Exclude secrets, local databases, dependencies, and build caches. Cancel without uploading.
- [ ] Deploy a static site, a Vite app, and a Node.js HTTP service from separate folders without requiring a Git remote.
- [ ] Check the new revision on a second device. A successful response from the previous revision must never count as success.
- [ ] Update the Node.js app and verify that an existing test record in PostgreSQL survives.
- [ ] Break a build on purpose. Report the failure and verify the previous working version is still reachable.

## Reporting a problem

Include the framework, runtime version, expected result, and a short redacted error. Leave out credentials, customer data, and private source code.
