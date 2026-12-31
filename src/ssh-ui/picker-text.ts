/** Localized control labels for the trusted device view. */
import { statusText } from './dom.ts'

const en = {
  ...statusText.en,
  close: 'Close', cancel: 'Cancel', retry: 'Retry', back: 'Back', current: 'Current device',
  switchLocal: 'Switch to this computer', hosts: 'SSH hosts', refresh: 'Refresh SSH configuration',
  search: 'Search SSH aliases', loading: 'Reading SSH configuration…',
  empty: 'No hosts found in ~/.ssh/config', noMatches: 'No matching hosts',
  manual: 'Connect manually', connect: 'Connect', host: 'Host', user: 'Username', port: 'Port',
  optional: 'Optional', address: 'Hostname or IP address',
  invalidHost: 'Enter a hostname or IP address without a username or port.',
  invalidUser: 'Use letters, digits, dots, underscores or hyphens.',
  invalidPort: 'Enter a port from 1 to 65535.',
  authentication: 'Local OpenSSH authentication',
  verify: 'Verify host key', trust: 'Trust and connect',
  guidance: 'Check this fingerprint with the server administrator before trusting the host.',
  password: 'Password', passphrase: 'Private key passphrase', challenge: 'Authentication response',
  submit: 'Continue', unlock: 'Unlock key',
}

/** Copy for the current panel language. */
export const pickerText = {
  en,
  zh: {
    ...statusText.zh,
    close: '关闭', cancel: '取消', retry: '重试', back: '返回', current: '当前设备',
    switchLocal: '切回本机', hosts: 'SSH 主机', refresh: '刷新 SSH 配置',
    search: '搜索 SSH 别名', loading: '正在读取 SSH 配置…',
    empty: '~/.ssh/config 中没有可用的主机', noMatches: '没有匹配的主机',
    manual: '手动连接', connect: '连接', host: '主机', user: '用户名', port: '端口',
    optional: '可选', address: '主机名或 IP 地址',
    invalidHost: '请输入主机名或 IP 地址，用户名和端口需分别填写',
    invalidUser: '用户名仅可包含英文字母、数字、点、下划线或连字符',
    invalidPort: '端口应为 1 到 65535 之间的整数',
    authentication: '本机 OpenSSH 验证',
    verify: '核对主机密钥', trust: '信任并连接',
    guidance: '请向服务器管理员核对以下指纹，确认无误后再信任此主机',
    password: '密码', passphrase: '私钥口令', challenge: '身份验证应答',
    submit: '继续', unlock: '解锁私钥',
  } satisfies typeof en,
}
