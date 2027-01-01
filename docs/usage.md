# 安装、连接与排错

[返回首页](../README.md) · [下载 v0.1.4](https://github.com/XEurus/DSH-original-SSH/releases/download/v0.1.4/DSH-Original-SSH-0.1.4.tgz) · [安全说明](security.md)

## 安装到 Desktop

插件只装在本机原版 Desktop 的 `desktop` 配置里。不要在远端再装一份。如果以前运行过内置 SSH 入口的定制客户端，请先退出它。

1. 下载 Release 中的 `.tgz`，保留文件名和扩展名。把文件放在长期保留的位置，配置记录中会引用这个路径。
2. 在 **插件 → 添加插件** 输入文件的完整路径。Windows 路径示例为 `C:\DSH\plugins\DSH-Original-SSH-0.1.4.tgz`。请使用实际文件路径，输入框中无需加引号。
3. 点击 **安装**，等待安装任务结束，再点 **立即启用**。
4. 完全退出 Desktop 并重启。检查「已安装」里的 `dsh-ssh-devices` 是否显示「运行中」，再检查左下角的 **本机** 按钮。

![官方 Linux Desktop 插件管理器中的 dsh-ssh-devices](images/SSH-installed.png)

DSH 0.4.0-rc.2 的命令行工具会拒绝直接管理 `desktop` 配置。请在桌面应用的插件管理器内安装本地测试包。

<a id="ssh-config"></a>
## 读取 SSH Config

插件默认读取 Linux 和 macOS 的 `~/.ssh/config` 或 Windows 的 `%USERPROFILE%\.ssh\config`。如果已有配置，直接打开设备面板即可。以下示例中的域名、用户和私钥路径需要替换为自己的值。

```sshconfig
Host my-cloud
    HostName dev.example.org
    User developer
    Port 2222
    IdentityFile ~/.ssh/id_ed25519

Host work-machine
    HostName workstation.internal
    User developer
    ProxyJump my-cloud
```

面板会显示 `my-cloud` 和 `work-machine`。连接后者时，OpenSSH 会按配置经由前者中转。

![本机设备面板和 SSH 别名搜索框](images/SSH-picker.png)

- **刷新** 会重新读取配置和 `Include` 文件。若使用 `Include conf.d/*.conf` 管理全局别名，建议把它放在第一个 `Host` 或 `Match` 段之前。
- **主机名** 取自 `Host` 行。通配规则、被排除的名称、重复别名不会单独列出。列表接受英文字母、数字、下划线开头的别名，其余字符还可以是点和短横线。条件 `Match` 中的 Include 可能不会列入面板。
- **手动连接** 输入地址、用户名和端口，默认端口为 22。不会向配置文件写入新主机。要长期保留别名，请在 SSH Config 中添加。
- **首次确认** 时，请先核对指纹。取消后不会把这次主机密钥写入已知主机列表。确认后由 OpenSSH 按配置管理已知主机。

## 检查远端

以下命令可以在本机终端验证非交互式 SSH 会话的环境。请将 `my-cloud` 换成实际别名。

```sh
ssh my-cloud "node --version"
ssh my-cloud "dsh --version"
```

插件查找可认证的 DSH Go 托管实例。如果需要在 Linux 或 macOS 上启动新服务，远端必须已经安装可执行的 `dsh`。插件不下载软件，也不自动接管任意手工启动的 Web 端口。

## 切换、断开和停止服务

切换后请先看顶栏的 SSH 名称，再选择远端工作区。连接另一台设备时，插件会等待新工作区准备好才切换。

切回本机或其他设备时，原 SSH 连接和工作区会在当前窗口的后台保留。打开左下角的 **我的设备**，点在线设备即可返回原页面。离线设备点一下会发起连接。手动输入的地址和配置别名均在首次成功后保存，已保存的别名不再重复出现在下方的 SSH 配置列表中。

首次保存时默认开启 **自动连接**。下次启动时，插件在后台连接启用的设备，保留本机页面。遇到指纹、密码或私钥口令提示时，请选择显示 **需要验证** 的设备并按提示操作。后台工作区仍会占用内存和网络。

在设备旁的 **···** 中可以执行以下操作。

| 操作 | 影响 |
| --- | --- |
| 自动连接 | 关闭后保留正在使用的连接。开启时，离线设备会在后台尝试连接。 |
| 重新连接 | 为该设备重新建立 SSH 连接，读取最新配置。请先保存未发送的内容。 |
| 修改显示名称 | 只修改插件内的显示名称，留空恢复默认名称。 |
| 断开并关闭自动连接 | 关闭该连接并保留设备记录。重新手动连接不会自动打开这个开关。 |
| 移除设备 | 断开并删除插件内的记录。SSH Config 内的别名会重新出现在配置列表。 |

关闭窗口会释放该窗口的全部 SSH 连接。重启后会重新建立连接，旧窗口里的未发送内容不会由插件保存。

如果需要停止由插件启动的服务，请确认所有相关任务已结束，再用启动它的账户在**远端**执行以下命令。该操作会停止这个账户下由插件管理的 DSH 进程组，也会影响共用此服务的其他窗口。

```sh
curl --unix-socket "$HOME/.dsh-desktop-remote/control.sock" -X POST http://localhost/stop
```

此命令不管理 DSH Go 的服务。若远端异常关机后控制套接字仍在，先检查是否还有运行中的进程，避免重复启动。

## Windows 能看到主机，但点击后连接失败

设备列表由插件读取。点击主机后，插件直接启动系统 OpenSSH，优先使用 Windows 自带的 `System32\OpenSSH\ssh.exe`，找不到时再查找 PATH 中的客户端。此步骤不使用 PowerShell 的别名、函数或配置脚本。自定义的 ProxyCommand 仍需在 Desktop 的环境里可用。

插件会把本次连接需要的配置写入独立临时目录。Windows 下会先通过系统 Windows PowerShell 设置该目录的访问权限。此步骤不加载用户配置脚本，不修改原有 SSH 文件。若系统策略阻止创建私有目录，插件会停止连接并显示原因。

在 PowerShell 中把 `my-cloud` 换成同一个主机别名，依次检查客户端、登录和远端命令。首次连接前核对主机指纹。

```powershell
$ssh = "$env:WINDIR\System32\OpenSSH\ssh.exe"
if (!(Test-Path $ssh)) { $ssh = (Get-Command ssh.exe -CommandType Application).Source }
& $ssh -V
& $ssh -T my-cloud "node --version"
& $ssh -T my-cloud "dsh --version"
```

- 出现 `unsafe temporary directory` 或 `snapshot ACL` 时，插件未能安全创建或验证自己的配置目录。请检查系统临时目录与用户目录是否可用、系统 Windows PowerShell 能否正常运行。请勿为排错关闭安全策略。
- 出现 `Temporary config permissions` 时，OpenSSH 拒绝了插件生成的临时配置。请确认已完全重启并使用新版插件，反馈时附上插件和 OpenSSH 版本即可。无需修改私钥权限。
- 出现 `SSH config permissions` 时，核对 SSH 配置与 Include 文件的所有者和写入权限。可以使用同一客户端执行 `& $ssh -G my-cloud` 检查配置。不要公开该命令的完整输出。
- 出现 `Private key permissions` 时，检查 IdentityFile 指向的私钥是否对其他账户开放。不要向其他用户授予私钥访问权限。
- 出现 `ENOENT` 时，检查 Windows 可选功能中的 OpenSSH 客户端，安装后完全退出并重开 Desktop。
- 出现 `Bad configuration option` 时，检查 config 和 Include 文件。插件会生成临时配置，OpenSSH 给出的行号可能与原文件不同。使用 UTF-8 保存配置，允许带 BOM。
- 出现 `Permission denied` 时，检查账户、IdentityFile 和 Agent。提示中列出的认证方式由服务端提供。
- 出现 `Connection refused` 时，核对端口和远端 SSH 服务。单独的 `exit 255` 无法确定原因，请同时查看前面的报错。
- 如果两条远端命令都成功，反馈时请附插件版本、`ssh.exe -V` 版本和设备面板错误文字。请勿发送完整 SSH 配置、调试日志、密码、私钥或令牌。

## 常见问题

| 现象 | 检查方法 |
| --- | --- |
| 插件显示运行中，但没有「本机」 | 确认已启用并完全退出再打开 Desktop，检查是否安装到了 `desktop` 配置 |
| 主机列表为空 | 检查当前系统账户、配置路径和 Host 别名。检查 Include 中的通配与条件范围，再点击刷新 |
| 无法读取配置 | Linux 和 macOS 上检查文件所有者及写权限。插件会拒绝组或其他用户可写的配置文件 |
| 主机密钥已变化 | 停止连接，通过服务器管理员或可信管理控制台核实变更原因和新指纹 |
| 终端能登录，插件找不到 Node.js 或 dsh | 检查上面的非交互式命令是否正常，确认远端 PATH 包含可执行程序 |
| 默认工作区创建失败 | 首次使用的 Linux 账户可能没有配置文档目录。点击「选择工作区」，手动选一个可写的远端目录 |
| 远端看不到本机插件或模型 | 在远端 DSH 单独配置。部分需要桌面原生接口、嵌套网页或外部跳转的功能受限 |
| 打开后一直加载 | 检查远端 DSH 是否能启动，确认代理或网络过滤器不会拦截本机回环地址和 `*.localhost`，再从顶栏断开该设备，重新连接 |

## 升级与卸载

在本机插件管理器中停用并卸载旧版，安装新包后启用并重启。卸载不会删除 SSH Config、已知主机文件或远端工作区。也可以先退出 Desktop，再执行以下命令。

```sh
dsh plugin --profile desktop remove dsh-ssh-devices
```
