# Go 静态发布原型

仅供开发者在一次性隔离环境验证。本目录独立构建，正式 npm 入口保持原状。使用 Go 1.26，在本目录执行以下命令。

```sh
go mod verify
go vet ./...
go test -race ./...
CGO_ENABLED=0 go build -trimpath -o /tmp/deploypop-lab .
/tmp/deploypop-lab preview /path/to/static-output
```

单独运行编译产物无需 Go、Node 或 npm。预览只读本地，列出收录和排除项、阻断原因、实际压缩大小与摘要。仅选取可公开的独立静态成品目录。保留 dist 和 vendor 中的静态文件。唯一根 HTML 可在包内转为 index.html。多页需 index.html。只检查常见 HTML 属性和独立 CSS 文件中的 url()。动态资源、base、srcset 和自定义忽略规则尚未完整支持。发现忽略文件和常见源码入口时停止，避免意外公开。扫描无法识别所有秘密，须人工核对清单。

## 隔离发布

仅可连接开发机回环端口 8080 的测试 API，需要临时数据库、开发信箱、构建器、发布器和隔离网关。勿用生产账号或将该端口指向生产。测试邮箱每次登录，凭据只保留在内存中。正常退出时撤销会话。

```sh
/tmp/deploypop-lab deploy /path/to/static-output --local
/tmp/deploypop-lab status /path/to/static-output --local
```

输入 publish 才会创建应用或登记版本。确认前后重算清单摘要，上传使用预览时的原始压缩包。用户配置目录下的 deploypop-native-lab 按服务、身份、工作区和目录保存请求键、应用编号、摘要及发布编号。重开相同内容时只查原任务。上传结果不明时不会自动重发。如果请求未送达、同一内容发布失败或过期，尚无手动重试入口。异地更新及替换目录前需人工核对绑定。

原型只报告服务端验收。访客端需另用隔离浏览器检查页面内容、版本与镜像摘要。签名下载与升级见[发布说明](../docs/native-release.md)。开发构建不联网更新，发行构建的 deploy 会检查官方更新源。离线演练设置 DEPLOYPOP_NATIVE_AUTO_UPDATE=0。正式托管静态上传通过兼容入口交接，独立命令未接入托管登录。跨平台编译通过不代表对应系统已实测。
