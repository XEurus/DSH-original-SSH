# DSH-Original-SSH

## Readme也是AI写的 所以读起来怪怪的 俺比较懒 不改了 意思差不多 
在原版 [DeepSeek Harness Desktop](https://github.com/deepseek-ai/deepseek-harness) 的左下角选择 SSH 主机，在同一个窗口使用远端工作区。插件直接读取本机 OpenSSH 配置，已有的主机别名可以直接搜索和连接。
现在已经有的方案，要么侧边做的很奇怪，要么是guobao的那种，但是我己经有自建的一些基础设施了，我想要一个纯净好用的ssh。我觉得dsh go的ssh形式是很好的，在手机上也用的顺手；但是我又想我在电脑上还能想更多的使用原版的，或者轻量一些这样，也因为dsh兼容性现在还是很抽象。。。所以没有使用dsh go桌面版，做了这个。。。

> [!WARNING]
> 这玩意可能涉及一些安全问题，但是我主要在局域网/有其他外层保护的情况下使用 所以：
> **本项目的主要代码由 AI 编写，本人没有进行代码审查（Code Review）。** 我不对代码质量、安全性、稳定性或使用结果作任何保证。插件会以你的账户权限运行并发起 SSH 连接，请在使用前自行审查代码、评估风险，先在测试环境中试用。

**[下载插件 v0.1.4](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.4/DSH-Original-SSH-0.1.4.tgz)** · [安装与排错](docs/usage.md) · [开发与测试](docs/development.md) · [English](README.en.md)

## 在本机和远端之间切换

**当前源码为 v0.1.5-rc.3**。上方下载链接指向已发布的 v0.1.4。要体验「我的设备」和后台自动连接，请按[开发指南](docs/development.md#从源码构建)打包，再从下方安装步骤的第 2 步开始操作。

第一次从 **SSH 配置** 选择主机，或用 **手动连接** 输入地址。连接成功后，设备会出现在 **我的设备** 中。从旧版升级后，常用主机各连接一次即可保存。

- **临时切回本机** 时直接点「本机」。SSH 连接和远端工作区会保留，点设备名即可回来。
- **重启 Desktop** 后，插件默认在后台尝试恢复连接，当前页面停留在本机。看到「需要验证」时，点设备名继续。
- **想让设备保持离线** 时，在设备旁的「···」里选择「断开并关闭自动连接」。设备仍会保留，之后可以手动连接。

<img src="docs/images/my-devices.png" alt="我的设备与 SSH 配置分开显示" width="320"> <img src="docs/images/device-menu.png" alt="设备菜单中的自动连接、重连、断开、改名和移除选项" width="320">

## 为什么做这个插件

我很喜欢 [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) 里选一台设备、直接通过 SSH 进入远端工作区的体验。这个插件在设备切换、连接流程和复用远端引擎方面的很多设计思路都参考了 DSH Go，感谢它的开发者和贡献者。

我平时更习惯用原版 DSH Desktop，也想继续用已经装好的桌面插件。换客户端时，我会担心常用插件的兼容性。对我来说，桌面端只需要多一个 SSH 入口，能从左下角选服务器、用完再切回本机就够了。所以我选择把这部分做成独立插件，让原版 Desktop 继续负责其余功能。

## 快速开始

在本机安装这个社区插件即可，远端无需安装插件。请先确认本机能使用 `ssh` 命令，并且远端 SSH 会话能找到 Node.js 和 `dsh`。实测使用 Node.js 24 和 DSH Desktop 0.4.0-rc.2。

1. 点击上方链接直接下载 `.tgz` 安装包，保存到固定目录，无需解压。可用 [SHA-256 校验值](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.4/SHA256SUMS.txt) 核对文件。
2. 打开 Desktop 的 **插件 → 添加插件**，粘贴压缩包的完整本地路径，点击 **安装**，完成后点击 **立即启用**。
3. **完全退出并重新启动 Desktop**。即使插件管理器显示「运行中」，首次启用后也要重启才能看到设备入口。
4. 点击左下角 **本机**，选择 SSH 别名或点 **手动连接**。首次连接时，通过独立渠道核对服务器指纹，再选择「信任并连接」。

## 已经有 SSH 配置？

如果你平时用 `ssh my-cloud` 登录服务器，在面板中搜索 `my-cloud` 就能使用同一份配置。每次打开面板都会重新读取配置，编辑后也可以点击刷新。列出设备时不会尝试登录。

| 系统 | 默认配置文件 |
| --- | --- |
| Windows | `%USERPROFILE%\.ssh\config` |
| macOS、Linux | `~/.ssh/config` |

支持 `Include`、`IdentityFile`、SSH Agent 和 `ProxyJump`。[查看配置示例及读取规则](docs/usage.md#ssh-config)。

## 切换后会发生什么？

- 新工作区加载完成后，整个窗口才切换到所选设备。连接失败时保留原工作区。
- 远端有自己的会话、模型设置和插件。每次显示一台设备，插件不会把本机 API Key 同步到远端。
- 设备菜单里的「修改显示名称」和「移除设备」只影响插件保存的记录，不会改动 SSH Config。

![远端工作区和左下角设备入口](docs/images/SSH-workspace.png)

## 兼容性

| 环境 | 验证情况 |
| --- | --- |
| 本机 Linux x64 | 已在官方 Desktop 0.4.0-rc.2 上验证图形安装、启用、SSH 连接、切换和卸载 |
| 本机 Windows | 在 Windows CI 中测试系统 OpenSSH、配置权限、指纹确认、密码和密钥认证，未覆盖完整桌面交互 |
| 本机 macOS | 使用同一个插件包，尚未实测 |
| 远端 Linux、macOS | 可复用兼容的 DSH Go 服务，或启动已有的 `dsh web`。已实测 Linux 远端 |
| 远端 Windows | 仅支持复用兼容的 DSH Go 管理服务，尚未实测 |

远端界面使用嵌入式 DSH Web。依赖本机原生接口、嵌套页面、弹窗或外部登录的功能可能受限。插件使用本机侧栏插槽，远端按钮依赖 DSH Web 的页面结构，升级宿主后需要复核兼容性。

## 许可证

本项目采用 [GNU 通用公共许可证第 3 版](LICENSE)（`GPL-3.0-only`）。分发修改版时，请按 GPLv3 条款保留许可声明，并向接收者提供对应源码。第三方组件保留各自的许可声明，详见 [NOTICE](NOTICE) 和 [DeepSeek 原始许可](licenses/DeepSeek-MIT.txt)。

## 更多资料

- [安装、SSH 配置、卸载和常见问题](docs/usage.md)
- [连接流程与信任边界](docs/security.md)
- [源码结构、构建和验收步骤](docs/development.md)
- [版本记录](CHANGELOG.md)

项目名称为 DSH original SSH，安装包名为 `dsh-ssh-devices`。这是独立维护的社区项目。
