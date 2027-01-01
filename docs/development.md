# 开发与验收

[返回首页](../README.md) · [连接流程](security.md) · [版本记录](../CHANGELOG.md)

## 从源码构建

在仓库根目录使用 Node.js 24.9 或更高的 24.x 和 npm。运行时无需修改 DSH Desktop 源码。

```sh
npm ci
npm run typecheck
npm test
npm pack
```

`npm ci` 使用锁文件重建依赖目录。`npm test` 会运行 Node.js 测试，并在 Host 测试中重建 `lib/`。请等测试结束后再执行打包，避免两个构建同时写入目录。

`npm pack` 通过 `prepack` 执行 [build.mjs](../build.mjs)，在仓库根目录生成 `dsh-ssh-devices-0.1.5-rc.3.tgz`。发布时自动重命名为 `DSH-Original-SSH-0.1.5-rc.3.tgz`。使用图形界面安装时，请按[使用指南](usage.md)启用后完全重启 Desktop。

## 代码地图

| 入口 | 作用 | 产物 |
| --- | --- | --- |
| [host.ts](../src/host.ts) | 绑定 Desktop 所有者会话、控制连接和工作区生命周期 | `lib/index.js` |
| [client.ts](../src/client.ts) | 注册 `sidebar.footer.action`，渲染本机选择器 | `lib/client.js` |
| [remote.ts](../src/remote.ts) | 在远端工作区挂载设备入口，报告就绪状态 | `lib/remote.js` |
| [askpass-cli.ts](../src/ssh-backend/askpass-cli.ts) | 将系统 OpenSSH 的交互请求转交给本机 | `lib/askpass.cjs` |

[cordis.patch.yml](../cordis.patch.yml) 注册 Host 插件。[package.json](../package.json) 声明客户端入口和依赖。客户端使用宿主提供的 React。Host 打包时包含 `ws`，第三方许可保存在 [NOTICE](../NOTICE)。

[设备控制器](../src/ssh-devices.ts) 按窗口管理多个已连接设备和一个待连接设备。远端页面发出就绪通知后，[工作区组件](../src/ssh-ui/workspaces.ts) 检查窗口来源与 Origin，再由控制器切换并隐藏旧工作区。切回本机时保留已加载的页面和连接，断开时才移除对应页面。升级宿主时优先复核侧栏插槽、[远端按钮定位](../src/ssh-ui/trigger.ts)、Desktop 启动入口和 [SSH 网关](../src/ssh-backend/gateway.ts)。

## 验收清单

- [设备存储测试](../test/device-store.mjs) 覆盖重启后恢复记录、字段过滤、文件校验、更新和删除。
- [设备测试](../test/devices.mjs) 覆盖配置读取、手动目标校验、候选工作区切换、失败回退和验证请求取消。
- [工作区测试](../test/workspaces.mjs) 检查切回本机时是否保留页面，以及后台页面能否打开面板或收到其他设备的信息。
- [网关测试](../test/gateway.mjs) 覆盖一次性票据、HTTP 和 WebSocket 的授权、跳转限制及重连。
- [Host 测试](../test/host.mjs) 覆盖所有者身份、错误来源、错误凭据和会话结束后的清理。
- [权限错误测试](../test/diagnostics.mjs) 分别检查临时配置、其他配置和私钥的报错，并验证不会输出本地路径或账户信息。
- [Windows ACL 测试](../test/windows-acl.mjs) 使用隔离的临时目录和系统 OpenSSH 验证配置文件的访问权限。
- [OpenSSH 登录测试](../test/openssh.mjs) 在本机回环地址核对指纹确认、密码和密钥认证、权限过宽的测试私钥被拒绝以及远端命令退出状态。

手工验证请使用隔离的 Desktop 配置和可控的测试 SSH 服务。先确认未安装插件时的界面，再从压缩包安装并重启。测试 Include 别名、首次取消指纹确认、确认后登录、从已连接设备切到不可用设备、切回本机、从已连接列表切回原工作区、单独断开和卸载重启。检查切换时是否复用原 SSH 子进程及页面，断开或关闭窗口后对应进程是否退出，并确认需要保留的远端任务仍在运行。

## 预构建包

[GitHub Releases](https://github.com/XEurus/DSH-original-SSH/releases) 提供安装包和校验文件，包中附有插件源代码、构建脚本和许可文件。要按相同依赖版本构建，请使用仓库中与安装包同一提交的源码和 `package-lock.json`。修改文档或使用其他打包工具版本可能改变压缩包摘要。将安装包和同版本的 `SHA256SUMS.txt` 下载到同一个目录，在该目录执行对应系统的命令。

```sh
# Linux
sha256sum -c SHA256SUMS.txt
# macOS
shasum -a 256 -c SHA256SUMS.txt
```

```powershell
Get-FileHash .\DSH-Original-SSH-0.1.4.tgz -Algorithm SHA256
```

Windows 上将输出与 [SHA256SUMS.txt](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.4/SHA256SUMS.txt) 比对。准备新版本时，更新版本号和锁文件，验证打包后的安装流程，同步更新下载链接和变更记录，提交源码后推送对应的版本标签，例如 `v0.1.4`。[发布工作流](../.github/workflows/release.yml) 会核对版本、运行测试、打包并将安装包和校验文件上传到 GitHub Releases。不要将安装包提交到 Git。
