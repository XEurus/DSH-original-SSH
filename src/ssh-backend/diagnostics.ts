/** Only fixed phrases, numeric context and recognized method names can leave the host.
 * OpenSSH stderr can contain remote banners, proxy command arguments and credentials.
 */
import { win32 } from 'node:path'
import { DesktopSshError } from './errors.ts'
import type { SshErrorCode } from './types.ts'

function safeCode(error: unknown): string {
  const errno = error instanceof Error && 'code' in error ? String(error.code) : ''
  return /^(ENOENT|EACCES|EPERM|ENOEXEC|EINVAL|E2BIG|EMFILE|ENOMEM|EADDRINUSE|EADDRNOTAVAIL|ECONNRESET|EPIPE|ERR_HTTP2_ERROR|ERR_STREAM_PREMATURE_CLOSE)$/u.test(errno) ? errno : 'unknown'
}

export function stageError(stage: 'gateway' | 'askpass' | 'handshake' | 'setup', error: unknown): DesktopSshError {
  const [zh,en] = {
    gateway: ['无法在本机启动工作区网关。请检查回环地址和本机网络权限', 'Cannot start the local workspace gateway. Check loopback access.'],
    askpass: ['本机 SSH 验证助手初始化失败。请检查临时目录和回环地址权限', 'Cannot initialize SSH prompts. Check temporary directory and loopback access.'],
    handshake: ['远端引擎握手失败。请检查远端 Node.js 和 DSH', 'Remote engine handshake failed. Check remote Node.js and DSH.'],
    setup: ['本机 SSH 连接初始化失败', 'Local SSH setup failed.'],
  }[stage]
  return new DesktopSshError('ssh-failed', { zh, en, detail: stage + ' · ' + safeCode(error) })
}

export function spawnError(error: unknown): DesktopSshError {
  const code = safeCode(error)
  const executable = process.platform === 'win32' ? 'ssh.exe' : 'ssh'
  const missing = code === 'ENOENT'
  return new DesktopSshError(missing ? 'ssh-not-found' : 'ssh-failed', {
    zh: missing ? '找不到 OpenSSH 客户端。请安装后重启 DSH' : '无法启动 OpenSSH。请检查可执行文件路径和运行权限',
    en: missing ? 'Install OpenSSH Client and restart DSH.' : 'Cannot start OpenSSH. Check the executable and its permissions.',
    detail: 'spawn ' + executable + ' · ' + code,
  })
}

// Match only the current snapshot. Windows OpenSSH may use mixed separators or a
// different encoding for the parent path. Never include the reported path in the UI.
function snapshotFile(stderr: string, configPath?: string): boolean {
  if (!configPath) return false
  const directory = win32.basename(win32.dirname(configPath))
  if (!/^dsh-openssh-[a-z0-9_-]+$/iu.test(directory)) return false
  const normalized = stderr.replaceAll('\\', '/').toLowerCase()
  return normalized.split(/\r?\n/u).some(line =>
    /bad (?:owner or )?permissions/u.test(line) &&
    line.includes('/' + directory.toLowerCase() + '/') &&
    /\/(?:config|\d+)["']?\.?\s*$/u.test(line))
}

export function exitError(stderr: string, exitCode: number | null, signal?: NodeJS.Signals | null, configPath?: string): DesktopSshError {
  const port = /\bport (\d{1,5})\b/iu.exec(stderr)?.[1]
  const line = /\bline\s+(\d{1,6})\b/iu.exec(stderr)?.[1]
  const exit = exitCode !== null ? 'exit ' + exitCode : signal ?? 'closed'
  const fail = (reason: string, zh = '', en = '', code: SshErrorCode = 'ssh-failed', context = '') =>
    new DesktopSshError(code, {zh, en, detail: ['OpenSSH', reason, context, exit].filter(Boolean).join(' · ')})
  const network = port ? 'port ' + port : ''
  const config = line ? 'line ' + line : ''
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|POSSIBLE DNS SPOOFING DETECTED|REVOKED HOST KEY DETECTED/iu.test(stderr))
    return fail('Host key changed', '', '', 'host-key-changed')
  if (/ssh_askpass:|failed to (?:run|start).*askpass|CreateProcessW.*askpass/iu.test(stderr))
    return fail('SSH_ASKPASS', '无法打开 SSH 验证窗口。请检查本机运行权限和认证助手', 'Unable to launch the SSH prompt. Check local permissions and the askpass helper.')
  if (/Host key verification failed/iu.test(stderr)) return fail('Host key verification failed', '', '', 'host-key-rejected')
  if (/UNPROTECTED PRIVATE KEY FILE|Load key [^\r\n]*: bad permissions|Permissions (?:0\d+ )?for [^\r\n]+ are too open/iu.test(stderr))
    return fail('Private key permissions', 'OpenSSH 拒绝使用权限过宽的私钥。请核对 IdentityFile 指向的私钥及其访问权限', 'OpenSSH rejected a private key. Check the permissions of the key named by IdentityFile.', 'authentication-failed')
  if (/bad (?:owner or )?permissions/iu.test(stderr)) {
    if (snapshotFile(stderr, configPath))
      return fail('Temporary config permissions', 'OpenSSH 拒绝了插件生成的临时配置。请检查本机临时目录权限', 'OpenSSH rejected the plugin’s temporary configuration. Check the local temporary directory permissions.', 'config-read-failed')
    if (/Bad owner or permissions on /iu.test(stderr))
      return fail('SSH config permissions', 'OpenSSH 拒绝了配置文件。请检查 SSH 配置和 Include 文件的所有者与写入权限', 'Check ownership and write permissions on SSH configuration and Include files.', 'config-read-failed')
    return fail('Bad permissions', 'OpenSSH 报告文件权限错误，未指明文件类型', 'OpenSSH rejected file permissions without identifying the file type.')
  }
  if (/Bad configuration option|terminating, \d+ bad configuration|unsupported option|Bad port|no argument after keyword|missing argument|garbage at end of line/iu.test(stderr))
    return fail('Bad configuration option', 'SSH 配置存在错误或当前版本不支持的选项。请检查配置和 Include 文件', 'Check the configuration and included files for invalid or unsupported options.', 'config-read-failed', config)
  if (/Can't open user config|cannot open configuration file|could not open .*config/iu.test(stderr))
    return fail('Cannot open config', 'OpenSSH 无法打开配置文件，请检查路径和访问权限', 'OpenSSH cannot open the configuration file. Check its path and permissions.', 'config-read-failed', config)
  if (/Could not resolve hostname|Name or service not known|No such host is known|Temporary failure in name resolution/iu.test(stderr))
    return fail('Could not resolve hostname', '无法解析主机名。请检查 HostName、DNS 或跳板机地址', 'Check HostName, DNS and any jump host address.')
  if (/Connection refused/iu.test(stderr))
    return fail('Connection refused', '目标端口拒绝连接。请核对端口并确认 SSH 服务已启动', 'The connection was refused. Check the port and SSH service.', 'ssh-failed', network)
  if (/timed out|Connection timeout/iu.test(stderr))
    return fail('Connection timed out', '连接超时。请检查网络、端口和防火墙', 'Connection timed out. Check the network, port and firewall.', 'timeout', network)
  if (/No route to host|network is unreachable|unreachable network/iu.test(stderr))
    return fail('Network unreachable', '无法到达目标主机。请检查网络、VPN 和路由', 'Check your network, VPN and routing.', 'ssh-failed', network)
  if (/invalid format|error in libcrypto/iu.test(stderr))
    return fail('Invalid key format', '私钥格式无法识别。请检查 IdentityFile 指向的文件', 'Invalid key format. Check IdentityFile.', 'authentication-failed')
  if (/no matching (?:host key|key exchange|cipher|MAC)|Unable to negotiate/iu.test(stderr))
    return fail('Unable to negotiate', 'SSH 握手失败，双方没有可用的共同算法', 'SSH negotiation failed. The client and server have no compatible algorithm.')
  if (/Too many authentication failures/iu.test(stderr))
    return fail('Too many authentication failures', '认证尝试过多。请检查 SSH Agent 和 IdentityFile', 'Check the agent and IdentityFile. Too many authentication attempts.', 'authentication-failed')
  if (/identity file .*not accessible|no such identity/iu.test(stderr))
    return fail('Identity file not accessible', '找不到指定的私钥。请检查 IdentityFile 路径', 'Check the IdentityFile path. The key was not accessible.', 'authentication-failed')
  if (/Permission denied/iu.test(stderr)) {
    const offered = /Permission denied \(([^)\r\n]{1,200})\)/iu.exec(stderr)?.[1]?.split(',') ?? []
    const methods = ['publickey','password','keyboard-interactive','gssapi-with-mic','hostbased'].filter(m=>offered.includes(m))
    return fail('Permission denied', '', '', 'authentication-failed', methods.join(', '))
  }
  if (/CreateProcessW failed|posix_spawn|proxycommand failed/iu.test(stderr))
    return fail('Proxy process failed', '无法启动代理进程。请检查 ProxyCommand、ProxyJump 和可执行文件路径', 'Check ProxyCommand, ProxyJump and the executable path.')
  if (/Connection reset|Connection closed|kex_exchange_identification|banner exchange/iu.test(stderr))
    return fail(/reset/iu.test(stderr) ? 'Connection reset' : 'Connection closed', '对端提前断开连接。请检查 SSH 服务、端口和跳板机', 'The peer closed the connection. Check the SSH service, port and jump host.', 'ssh-failed', network)
  if (exitCode === 127 || /node.*(?:not found|not recognized)/iu.test(stderr)) return fail('node not found', '', '', 'remote-node-not-found')
  if (exitCode !== null && exitCode !== 255)
    return fail('Remote command exited', '远端启动命令已退出。请检查 SSH 会话能否执行 node 和 dsh', 'The remote command exited. Check node and dsh in a non-interactive SSH session.')
  return fail('SSH session ended', 'SSH 会话在远端引擎就绪前结束。请在终端用同一主机别名验证连接', 'SSH exited before the remote engine was ready. Try the same alias in a terminal.')
}
