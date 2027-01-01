/** IPC decoding, navigation policy and user-facing errors for the desktop SSH selector. */
import type { DeviceAction, DeviceTarget } from './ssh-device-api.ts'
import type { SshDiagnostic, SshErrorCode } from './ssh-backend/types.ts'

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function field(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 255
    && !value.startsWith('-') && !/[\s\p{Cc}\p{Cf}]/u.test(value)
}

function validId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function deviceTarget(value: unknown): DeviceTarget | undefined {
  if (!record(value)) return
  if (value.kind === 'alias' && field(value.alias)) return { kind: 'alias', alias: value.alias }
  if (value.kind !== 'manual' || !field(value.host)) return
  const { port, user } = value
  if (user !== undefined && !field(user)) return
  if (port !== undefined && (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)) return
  return { kind: 'manual', host: value.host, ...(user === undefined ? {} : { user }), ...(port === undefined ? {} : { port }) }
}

export function validLabel(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
}

/** Decode only the fields the selector can submit. The backend enforces SSH-specific argument rules.
 * @param input - IPC value from the picker frame.
 * @returns A supported action, or undefined for invalid input.
 */
export function deviceAction(input: unknown): DeviceAction | undefined {
  if (!record(input)) return
  switch (input.type) {
    case 'local':
    case 'retry':
    case 'cancel':
    case 'close':
    case 'refresh': return { type: input.type }
    case 'connect': {
      const selected = deviceTarget(input.target)
      return selected === undefined ? undefined : { type: 'connect', target: selected }
    }
    case 'switch':
    case 'reconnect':
    case 'forget':
    case 'disconnect':
      if (validId(input.id)) return { type: input.type, id: input.id }
      return
    case 'rename':
      if (validId(input.id) && validLabel(input.label)) return { type: 'rename', id: input.id, label: input.label.trim() }
      return
    case 'autoConnect':
      if (validId(input.id) && typeof input.enabled === 'boolean') return { type: 'autoConnect', id: input.id, enabled: input.enabled }
      return
    case 'answer':
      if (!validId(input.id)) return
      if (typeof input.value === 'boolean' || (typeof input.value === 'string' && input.value.length <= 8192)) {
        return { type: 'answer', id: input.id, value: input.value }
      }
      return
    default: return
  }
}

const messages = {
  'invalid-target': ['请检查主机、用户名和端口，或刷新 SSH 配置', 'Check the host, username and port, or refresh the SSH configuration.'],
  'config-read-failed': ['无法读取本机 SSH 配置。请检查文件权限', 'Cannot read the SSH configuration. Check its permissions.'],
  'ssh-not-found': ['找不到系统 OpenSSH 客户端。请先安装 OpenSSH', 'The OpenSSH client is missing. Install OpenSSH first.'],
  'host-key-rejected': ['未信任该主机指纹，连接已停止', 'The host key was not accepted. Connection stopped.'],
  'host-key-changed': ['主机密钥已变化，已阻止连接。请向管理员核实新指纹', 'Host key changed. Connection blocked. Verify the new fingerprint with the administrator.'],
  'authentication-failed': ['SSH 认证失败。请检查账户、密钥或密码', 'SSH authentication failed. Check your account, key or password.'],
  'ssh-failed': ['SSH 连接意外中断，未收到可识别的错误信息', 'SSH ended without a recognized error.'],
  cancelled: ['连接已取消', 'Connection cancelled.'],
  timeout: ['连接超时。请检查主机和网络', 'Connection timed out. Check the host and network.'],
  'remote-node-not-found': ['远端找不到 Node.js。请确认 SSH 会话能运行 node', 'Node.js was not found on the device. Check the SSH session PATH.'],
  'remote-dsh-not-found': ['远端找不到 dsh。请安装 DeepSeek Harness 并确认 SSH 会话能运行 dsh', 'Install DeepSeek Harness on the device and make dsh available over SSH.'],
  'remote-dsh-start-failed': ['无法在远端启动 dsh web。请检查远端版本和运行环境', 'Could not start dsh web. Check the remote installation and runtime.'],
  'remote-dsh-unavailable': ['无法打开远端 DSH 工作区。请检查远端引擎后重试', 'The remote DSH workspace is unavailable. Check the remote engine and retry.'],
  disconnected: ['SSH 连接已断开，可以重试', 'SSH disconnected. Retry to reconnect.'],
} satisfies Record<SshErrorCode, [string, string]>

/** @param code - Safe public failure code.
 * @param language - Local shell language.
 * @returns An actionable message without raw subprocess output.
 */
export function deviceError(code: SshErrorCode, language: 'zh' | 'en', diagnostic?: SshDiagnostic): string {
  const hint = diagnostic?.[language] || messages[code][language === 'zh' ? 0 : 1]
  return hint + '\n' + (diagnostic?.detail || code)
}
