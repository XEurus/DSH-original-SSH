/** Main-process SSH device and browser connection types. */

/** A concrete Host alias read from the user's OpenSSH configuration. */
export interface SshConfigDevice {
  readonly alias: string
}

/** The one OpenSSH alias or address selected by the user. */
export type SshTarget = { readonly kind: 'alias'; readonly alias: string }
  | { readonly kind: 'manual'; readonly host: string; readonly user?: string; readonly port?: number }

/** Private browser origin and one-time iframe launch address. Only the trusted parent uses the launch address. */
export interface SshBrowserEndpoint {
  readonly origin: string
  readonly launchUrl: string
}

/** OpenSSH questions sent to a trusted local prompt. Secret responses are never retained by the backend. */
export type SshPrompt = { readonly kind: 'host-key'; readonly fingerprint: string; readonly keyType: string; readonly host: string }
  | { readonly kind: 'password' | 'passphrase' | 'challenge'; readonly host: string; readonly message: string }

/** Public device connection failures, without subprocess output or authentication information. */
export type SshErrorCode = 'invalid-target' | 'config-read-failed' | 'ssh-not-found'
  | 'host-key-rejected' | 'host-key-changed' | 'authentication-failed' | 'ssh-failed'
  | 'cancelled' | 'timeout' | 'remote-node-not-found' | 'remote-dsh-not-found'
  | 'remote-dsh-start-failed' | 'remote-dsh-unavailable' | 'disconnected'

/** Only sanitized diagnostics may be sent to the renderer. */
export interface SshDiagnostic {
  readonly zh: string
  readonly en: string
  readonly detail: string
}

export type SshStatus = { readonly phase: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' }
  | { readonly phase: 'error'; readonly code: SshErrorCode; readonly diagnostic?: SshDiagnostic }
