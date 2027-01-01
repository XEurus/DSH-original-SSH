# Desktop SSH 后端

[English](README.md) | 中文

`DesktopSshBackend` 从用户的 OpenSSH 配置中列出具体别名，按选择的别名或手动填写的地址连接。列举时直接读取配置文件，只有发起连接时才运行 OpenSSH。临时配置保存在私有目录中，保留原生主机匹配、身份文件、`IdentityAgent`、`ProxyJump` 和 `ProxyCommand`，禁用客户端环境变量转发、认证代理转发及配置中的端口转发。OpenSSH 使用已知主机文件校验主机密钥。首次使用需确认指纹，密钥变化时连接会被拒绝。askpass 程序通过经过认证的回环请求向本机主进程传递问题，回答只在内存中短暂停留并直接交给 OpenSSH。

SSH 中继在所选设备的内存中运行。HTTP/2 流通过 SSH 标准输入和输出访问远端 `127.0.0.1` 上已经过认证的 DSH Web 服务。桌面端网关只监听本机回环地址，并为每次连接分配一个随机的 `.localhost` 源。`dsh-app://app` 父页用一次性启动地址打开沙箱 iframe。网关将票据兑换为仅限该主机的分区 HttpOnly Cookie，再返回一个静态页面，立即从网关自己的源导航到 `/`。这样工作区首页的请求就不会沿用 HTTP 重定向链中的跨站标记。普通请求必须来自 iframe 自身的源，WebSocket 升级必须携带匹配的 `Origin`。网关在内存中保存远端认证 Cookie，只向该远端服务提供。

网关通过需要认证的路径提供打包后位于主程序入口旁的 `remote.js`。网关限制 frame 祖先、子 frame、Service Worker 和上游重定向。SSH 重连沿用 iframe 的源与浏览器会话。关闭桌面连接会停止本机网关并使浏览器会话失效。

中继先查找可以认证的 DSH Go 托管服务，再考虑启动设备上已安装的 `dsh`。在 POSIX 设备上，独立的管理进程通过私有套接字 `$HOME/.dsh-desktop-remote/control.sock` 确保只有一个进程启动 `dsh web --host 127.0.0.1 --port 0 --no-open`。管理进程读取启动输出，只在内存中保存启动令牌和 Cookie。关闭 Desktop 或切换设备后，远端 DSH 进程和任务仍然运行。Desktop 仅读取已有 DSH Go 实例的启动信息。如果管理进程意外退出后留下了套接字，自动启动会停止。先检查原来的 DSH 进程是否仍在运行，再考虑清理残留套接字。

如需停止由 Desktop 启动的远端服务，请使用启动该服务的账户在 SSH 设备上执行以下命令。

```sh
curl --unix-socket "$HOME/.dsh-desktop-remote/control.sock" -X POST http://localhost/stop
```

这个操作会关闭专用控制套接字，停止该管理进程自己启动的 DSH 进程组。Windows 远端可在 SSH 会话中使用 Node.js 时复用正常运行的 DSH Go 实例。启动新的常驻实例目前需要 POSIX 本地套接字和进程组。
