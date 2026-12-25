# 用 AI 发布本地网页

当前为本机测试版，npm 上的 0.1.1 仍走终端流程。需要 Node.js 20 或以上、系统凭据库、同一台电脑上的桌面浏览器及受邀邮箱。请使用可公开的练习作品。

在已安装本测试包及技能的 Codex 或 Claude Code 新对话中打开作品目录，输入「请用 DeployPop 检查这个网页，等我在浏览器确认公开后发布」。只想看文件时说「只检查，不发布」。

1. AI 调用本地预览，识别静态网页、Vite 或带 start 脚本的 Node.js 项目。多应用项目需要选对目录。
2. 第一次发布时，在自动打开的本机页面输入受邀邮箱及验证码。不要把验证码、密钥或本机地址发给 AI。有效会话可复用。
3. 核对目录、账号、上传清单和目标。点「确认上传并公开发布」后才上传。每次提问等待五分钟，关闭页面不会立即结束等待，可以点「取消」。确认上传后关闭页面不会中止发布。
4. 公网 HTTPS 版本和镜像摘要通过检查后，AI 才会拿到本次网址。访客无需登录。请另行检查网页内容和功能。

## 从候选包安装

将本地候选包装进独立的长期目录。用下列 macOS 或 Linux 示例时，在候选包所在目录运行，只保留需要的技能链接。已有同名技能时先核对来源。不要单独复制 SKILL.md，它依赖同包的 CLI。

```sh
prefix="$HOME/.local/share/deploypop/agent-0.2.0-beta.1"
npm install --prefix "$prefix" --ignore-scripts --no-audit --no-fund ./deploypop-0.2.0-beta.1.tgz
skill="$prefix/node_modules/deploypop/skills/deploypop"
mkdir -p "$HOME/.codex/skills" "$HOME/.claude/skills"
for host in .codex .claude; do
  target="$HOME/$host/skills/deploypop"
  if [ ! -e "$target" ] && [ ! -L "$target" ]; then ln -s "$skill" "$target"; fi
done
```

## 接口与排错

- `deploypop agent [目录] [--runtime static|vite|node]` 在本机打开授权页，向标准输出写一个 JSON 结果。只有 verified 包含 url 和 version。其余状态为 cancelled、expired、preview_failed、unverified 或 failed，退出码为 1，可能附带 message、code 或 httpStatus。
- 本机授权页只服务当前操作。刷新页面丢失授权时，等待超时或结束未提交的命令。若已经确认上传，先用同版本的 `deploypop status` 核对本次发布，避免重复提交。
- 仅对接托管服务。已有私有服务会话、需首次迁移本机数据或附件、无桌面浏览器时，使用原有交互终端流程。没有无人确认发布选项。技能不支持远程代填验证码。
- 检查脚本可运行 `npm test`。有本地 Chrome 和可解析的 Playwright 时可运行 `node checks/agent-browser.mjs`。浏览器检查模拟邮件、API 和公网回执，不接触真实账号。
