# 版本记录

## 0.1.5-rc.3（本地测试版）

- 首次连通的设备会加入「我的设备」，默认开启自动连接。以后启动时，插件在后台尝试连接这些设备，当前页面仍停留在本机。
- 在设备旁的「···」中修改显示名称、切换自动连接、重新连接、断开或移除。断开会关闭自动连接并保留记录，移除不改动 SSH Config。
- 后台需要验证时等待用户选择设备，临时网络故障会退避重试。

## 0.1.5-rc.2（本地测试版）

- 在设备面板中单独列出已连接的设备。切回本机或另一台设备时保留原有 SSH 连接和工作区，点设备名即可返回。
- 可以单独断开一台设备。关闭窗口时释放该窗口保留的全部连接。

## 0.1.5-rc.1（本地测试版）

- 修复连接 DSH 0.4.0-rc.2 时，桌面内嵌工作区首次加载返回 403 的问题。一次性票据兑换成功后，由本地静态页面发起同源导航。
- 修复部分 Node.js 版本通过 SSH 隧道发送 POST 请求时返回 400，导致会话列表、模型和设置无法加载的问题。
- 网关拒绝直接跨站加载工作区首页，保留 DSH 的来源校验和原有 SSH 认证流程。

## 0.1.4

[安装包](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.4/DSH-Original-SSH-0.1.4.tgz) · [校验值](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.4/SHA256SUMS.txt) · [使用指南](docs/usage.md)

- 修复 Windows 临时配置可能继承过宽的访问权限，导致多个主机在认证前都被 OpenSSH 拒绝的问题。只处理插件自己的临时文件。
- 单独显示临时配置、其他 SSH 配置和私钥的权限错误。反馈问题时无需公开本机路径或账户信息。
- 增加 Windows 权限回归测试，并验证 OpenSSH 拒绝不安全的配置时能将原因传到设备面板。

## 0.1.3

[安装包](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.3/DSH-Original-SSH-0.1.3.tgz) · [校验值](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.3/SHA256SUMS.txt) · [使用指南](docs/usage.md)

- 识别新版 OpenSSH 的主机指纹提示，仍需用户确认完整 SHA256 指纹。0.1.2 在发布测试中发现此问题，未发布安装包。
- Windows 优先使用系统 OpenSSH 客户端，支持带 UTF-8 BOM 的配置和 Include 文件。
- 设备面板显示连接失败的阶段、常见原因和可用的错误码。刷新列表时保留详情。界面不会直接回显 SSH 原始错误流。
- 增加 Windows OpenSSH 和桌面认证助手测试，覆盖指纹确认、密码认证、配置与远端命令退出码。

## 0.1.1

[安装包](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.1/DSH-Original-SSH-0.1.1.tgz) · [校验值](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.1/SHA256SUMS.txt) · [使用指南](docs/usage.md)

首个上传至 GitHub 的版本，适配 DeepSeek Harness Desktop 0.4.0-rc.2。

- 项目采用 GPL-3.0-only。安装包附带插件源码、构建脚本和原始第三方许可声明。
- 在中英文 README 中说明 DSH Go 的设计启发、AI 编写代码的范围、作者未审查代码的事实以及维护计划。
- 沿用本地测试版 0.1.0 的运行脚本，未改动连接或界面功能。

### 插件功能

- 在本机和远端工作区的左下角切换设备，顶栏显示当前 SSH 主机。
- 可搜索和刷新 SSH Config 别名，支持 Include、跳板机和手动地址。
- 通过本机 OpenSSH 验证指纹、密码和私钥口令。
- 可复用兼容的 DSH Go 服务，或在 POSIX 远端启动现有的 DSH Web。
- 连接失败保留原工作区。已建立的连接意外中断时尝试重连。

### 验证范围

本地测试版 0.1.0 在官方 Linux x64 Desktop 0.4.0-rc.2 上通过了图形安装、启用、重启和 SSH 切换验证。0.1.1 的四个运行脚本与该测试版逐字节一致。测试使用本机回环地址上的独立 OpenSSH 服务、临时密钥和隔离的远端 DSH 配置。没有调用付费模型。Windows 和 macOS 尚未进行对应系统的实际运行测试。

### 已知限制

- 首次启用后需要完全退出并重新打开 Desktop。
- 同一窗口一次显示一台设备，远端模型和插件需分别配置。
- 远端页面运行在沙箱中，依赖桌面接口、嵌套页面、弹窗或下载的功能可能受限。
- Windows 作为 SSH 目标时，需复用已有的兼容 DSH Go 托管服务。
