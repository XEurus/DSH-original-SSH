/** Structured SSH errors with fixed messages safe for main-process diagnostics. */
import type { SshDiagnostic, SshErrorCode } from './types.ts'

const messages: Record<SshErrorCode, string> = {
  'invalid-target': 'Select an SSH configuration alias or enter a valid SSH address.',
  'config-read-failed': 'The SSH configuration could not be read.',
  'ssh-not-found': 'The system OpenSSH client was not found.',
  'host-key-rejected': 'The SSH host key could not be verified.',
  'host-key-changed': 'The known SSH host key has changed.',
  'authentication-failed': 'OpenSSH could not authenticate to the selected device.',
  'ssh-failed': 'The SSH connection failed.',
  'cancelled': 'The SSH connection was cancelled.',
  'timeout': 'The SSH connection timed out.',
  'remote-node-not-found': 'Node.js could not be found on the SSH device.',
  'remote-dsh-not-found': 'The dsh command could not be found on the SSH device.',
  'remote-dsh-start-failed': 'DSH Web could not start on the SSH device.',
  'remote-dsh-unavailable': 'The DSH Web service on the SSH device could not be verified.',
  'disconnected': 'The SSH connection closed.',
}

/** Failure with a stable code for the Desktop device switcher. */
export class DesktopSshError extends Error {
  readonly code: SshErrorCode

  readonly diagnostic?: SshDiagnostic

  constructor(code: SshErrorCode, diagnostic?: SshDiagnostic) {
    super(messages[code])
    this.name = 'DesktopSshError'
    this.code = code
    this.diagnostic = diagnostic
  }
}
