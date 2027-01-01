/** Data exchanged by the desktop device selector. Only the trusted picker receives the directory and challenges. */

export interface DeviceIndicator {
  readonly phase: 'local' | 'connecting' | 'connected' | 'reconnecting' | 'error'
  readonly label?: string
}

export type DeviceTarget =
  | { kind: 'alias'; alias: string }
  | { kind: 'manual'; host: string; user?: string; port?: number }

export type DevicePrompt =
  | { id: number; kind: 'host-key'; host: string; keyType: string; fingerprint: string }
  | { id: number; kind: 'password' | 'passphrase' | 'challenge'; host: string; message: string }

export interface SavedDeviceRow {
  readonly id: number
  readonly label: string
  readonly address: string
  readonly alias?: string
  readonly active: boolean
  readonly autoConnect: boolean
  readonly phase: 'connected' | 'connecting' | 'reconnecting' | 'offline' | 'auth-required'
  readonly error?: string
}

export interface DevicePanel extends DeviceIndicator {
  readonly language: 'zh' | 'en'
  readonly dark: boolean
  readonly devices: readonly { alias: string }[]
  readonly saved: readonly SavedDeviceRow[]
  readonly storageError?: string
  readonly loading: boolean
  readonly error?: string
  readonly prompt?: DevicePrompt
  readonly canRetry: boolean
  readonly retryLabel?: string
}

export type DeviceAction =
  | { type: 'connect'; target: DeviceTarget }
  | { type: 'switch' | 'disconnect' | 'reconnect' | 'forget'; id: number }
  | { type: 'rename'; id: number; label: string }
  | { type: 'autoConnect'; id: number; enabled: boolean }
  | { type: 'answer'; id: number; value: string | boolean }
  | { type: 'close' | 'refresh' | 'cancel' | 'local' | 'retry' }

export interface DeviceTriggerApi {
  /** Request the trusted selector after a user gesture. */
  open(): void
  /** Subscribe to the active device label and connection state. */
  subscribe(listener: (state: DeviceIndicator) => void): () => void
}

export interface DevicePickerApi {
  /** Dispatch an action from the local device picker. */
  send(action: DeviceAction): void
  /** Receive the current panel model, followed by updates. */
  subscribe(listener: (state: DevicePanel) => void): () => void
}
