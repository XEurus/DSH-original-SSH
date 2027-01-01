# 版本记录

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
