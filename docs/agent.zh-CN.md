# 用 AI 发布本地网页

需要 Node.js 20 或以上和 npm。发布时还需要系统凭据库、同一台电脑上的桌面浏览器及邮箱。请使用可公开的练习作品。

在 Codex 或 Claude Code 新对话中打开作品目录，输入「请用 DeployPop 检查这个网页，等我在浏览器确认公开后发布」。只想看文件时说「只检查，不发布」。

1. AI 调用本地预览，识别静态网页、Vite 或带 start 脚本的 Node.js 项目。CLI 0.5.0 起也能预检单模块 Go 项目，发布前先确认托管环境已启用 Go。多应用项目需要选对目录。
2. 第一次发布时，在自动打开的本机页面输入邮箱及验证码。不要把验证码、密钥或本机地址发给 AI。有效会话可复用。
3. 核对目录、账号、上传清单和目标。点「确认上传并公开发布」后才上传。每次提问等待五分钟，关闭页面不会立即结束等待，可以点「取消」。确认上传后关闭页面不会中止发布。
4. 公网 HTTPS 版本和镜像摘要通过检查后，AI 才会拿到本次网址。访客无需登录。请另行检查网页内容和功能。

## 安装与更新

```sh
npx -y skills add deploypop/skills -g -a codex claude-code -y
```

这条命令将技能装到当前用户的 Codex 和 Claude Code，也会更新同名技能。只需一个客户端时删去另一个名称。首次执行技能会从 npm 官方源获取该技能锁定的 CLI 版本，禁止安装脚本，按版本和系统平台缓存在 ~/.deploypop/skill-cli 下。不会更改作品的 package.json 或安装全局 CLI。首次需要网络，技能安装与发布权限分开。

## 接口与排错

- `deploypop agent [目录] [--runtime static|vite|node|go]` 在本机打开授权页，向标准输出写一个 JSON 结果。只有 verified 包含 url 和 version。CLI 0.5.0 会在公网版本核对后用 Chrome 自动检查桌面和手机首屏。页面异常或浏览器检查不完整时返回 needs_review、audit、message 和 repair，不向助手输出链接。请运行 status 重新核对，避免重复发布。其余状态为 cancelled、expired、preview_failed、unverified 或 failed，退出码为 1，可能附带 message、code 或 httpStatus。
- 本机授权页只服务当前操作。刷新页面丢失授权时，等待超时或结束未提交的命令。若已经确认上传，先用同版本的 `deploypop status` 核对本次发布，避免重复提交。
- 启动器返回 setup_failed 时请检查 Node.js、npm、网络和缓存目录权限。
- 仅对接托管服务。已有私有服务会话、需首次迁移本机数据或附件、无桌面浏览器时，使用原有交互终端流程。没有无人确认发布选项。技能不支持远程代填验证码。
- 检查脚本可运行 `npm test`。有本地 Chrome 和可解析的 Playwright 时可运行 `node checks/agent-browser.mjs`。浏览器检查模拟邮件、API 和公网回执，不接触真实账号。

独立安装的 Skill 使用其自身的锁定版本。要在终端体验本版的浏览器检查，请使用 `npx deploypop@0.5.1 status` 在已绑定的托管项目中复查。
