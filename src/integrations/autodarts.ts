import { EventEmitter } from 'events'
import type { Dart } from '../game/types'
import { watchLocalBoard } from './autodarts-local'

export type AutodartsMockMode = 'MANUAL' | 'AUTO'
export type AutodartsRuntimeMode = 'MOCK' | 'REAL'
export type AutodartsConnectionStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'ERROR'

export type AutodartsRoomState = {
  roomCode: string
  deviceId: string | null
  runtimeMode: AutodartsRuntimeMode
  status: AutodartsConnectionStatus
  mockMode: AutodartsMockMode | null
  lastConnectedAt: number | null
  lastEventAt: number | null
  lastError: string | null
  supportsBoardControls: boolean
  usesBrowserBoard: boolean
  browserSocketId: string | null
}

export type AutodartsDartEvent = {
  roomCode: string
  deviceId: string
  source: 'MOCK_MANUAL' | 'MOCK_AUTO' | 'REAL'
  createdAt: number
  dart: Dart
}

type StateEvent = {
  roomCode: string
  state: AutodartsRoomState
}

type AdapterStatus = 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR'
export type AdapterInput = Dart | 'TAKEOUT' | 'RESET'

export type AdapterStatusPayload = {
  status: AdapterStatus
  error?: string
}

export type AutodartsAdapter = {
  connect: (args: { deviceId: string }) => Promise<void>
  disconnect: () => Promise<void>
  onStatus: (cb: (payload: AdapterStatusPayload) => void) => () => void
  onInput: (cb: (input: AdapterInput) => void) => () => void
}

type MockAdapterOptions = {
  enabled: boolean
  connectDelayMs: number
  autoDartIntervalMs: number
  mockMode: AutodartsMockMode
}

type RealAdapterOptions = {
  enabled: boolean
  connectDelayMs: number
  localBoardUrl?: string
  bridgeBase: string
  bridgeToken?: string
  pollIntervalMs?: number
  token?: string
  email?: string
  password?: string
  apiBase?: string
  wsBase?: string
}

type AutodartsServiceOptions = {
  enabled: boolean
  mode?: AutodartsRuntimeMode
  connectDelayMs?: number
  autoDartIntervalMs?: number
  real?: {
    bridgeBase?: string
    bridgeToken?: string
    pollIntervalMs?: number
    token?: string
    email?: string
    password?: string
    apiBase?: string
    wsBase?: string
  }
}

type RoomBinding = {
  roomCode: string
  deviceId: string
  localBoardUrl?: string
  browserSocketId: string | null
  runtimeMode: AutodartsRuntimeMode
  status: AutodartsConnectionStatus
  mockMode: AutodartsMockMode
  lastConnectedAt: number | null
  lastEventAt: number | null
  lastError: string | null
  adapter: AutodartsAdapter | null
  offStatus: (() => void) | null
  offInput: (() => void) | null
}

class MockAutodartsAdapter implements AutodartsAdapter {
  private readonly enabled: boolean
  private readonly connectDelayMs: number
  private readonly autoDartIntervalMs: number
  private readonly mockMode: AutodartsMockMode
  private statusListeners: Array<(payload: AdapterStatusPayload) => void> = []
  private inputListeners: Array<(input: AdapterInput) => void> = []
  private connectTimer: NodeJS.Timeout | null = null
  private autoTimer: NodeJS.Timeout | null = null

  constructor(options: MockAdapterOptions) {
    this.enabled = options.enabled
    this.connectDelayMs = options.connectDelayMs
    this.autoDartIntervalMs = options.autoDartIntervalMs
    this.mockMode = options.mockMode
  }

  async connect(_args: { deviceId: string }): Promise<void> {
    this.emitStatus({ status: 'CONNECTING' })
    this.clearTimers()
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null
      if (!this.enabled) {
        this.emitStatus({ status: 'ERROR', error: 'AUTODARTS_DISABLED' })
        return
      }

      this.emitStatus({ status: 'CONNECTED' })

      if (this.mockMode === 'AUTO') {
        this.autoTimer = setInterval(() => {
          this.emitDart(randomDart())
        }, this.autoDartIntervalMs)
      }
    }, this.connectDelayMs)
  }

  async disconnect(): Promise<void> {
    this.clearTimers()
    this.emitStatus({ status: 'DISCONNECTED' })
  }

  onStatus(cb: (payload: AdapterStatusPayload) => void): () => void {
    this.statusListeners.push(cb)
    return () => {
      this.statusListeners = this.statusListeners.filter((fn) => fn !== cb)
    }
  }

  onInput(cb: (input: AdapterInput) => void): () => void {
    this.inputListeners.push(cb)
    return () => {
      this.inputListeners = this.inputListeners.filter((fn) => fn !== cb)
    }
  }

  private emitStatus(payload: AdapterStatusPayload): void {
    for (const cb of this.statusListeners) cb(payload)
  }

  private emitDart(dart: Dart): void {
    for (const cb of this.inputListeners) cb(dart)
  }

  private clearTimers(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
    if (this.autoTimer) {
      clearInterval(this.autoTimer)
      this.autoTimer = null
    }
  }
}

class RealAutodartsAdapter implements AutodartsAdapter {
  private readonly enabled: boolean
  private readonly connectDelayMs: number
  private readonly localBoardUrl?: string
  private readonly token?: string
  private readonly email?: string
  private readonly password?: string
  private readonly apiBase?: string
  private readonly wsBase?: string
  private readonly bridgeBase: string
  private readonly bridgeToken?: string
  private readonly pollIntervalMs: number
  private statusListeners: Array<(payload: AdapterStatusPayload) => void> = []
  private inputListeners: Array<(input: AdapterInput) => void> = []
  private pollTimer: NodeJS.Timeout | null = null
  private reconnectTimer: NodeJS.Timeout | null = null
  private sessionId: string | null = null
  private lastEventId: string | null = null
  private lastConnectArgs: { deviceId: string } | null = null
  private reconnectAttempts = 0
  private readonly seenEventIds = new Set<string>()
  private readonly seenEventQueue: string[] = []
  private stopped = false
  private stopLocalBoard: (() => void) | null = null

  constructor(options: RealAdapterOptions) {
    this.enabled = options.enabled
    this.connectDelayMs = options.connectDelayMs
    this.localBoardUrl = options.localBoardUrl
    this.token = options.token
    this.email = options.email
    this.password = options.password
    this.apiBase = options.apiBase
    this.wsBase = options.wsBase
    this.bridgeBase = options.bridgeBase.replace(/\/+$/, '')
    this.bridgeToken = options.bridgeToken
    this.pollIntervalMs = options.pollIntervalMs ?? 900
  }

  async connect(_args: { deviceId: string }): Promise<void> {
    this.stopped = false
    this.lastConnectArgs = _args
    this.reconnectAttempts = 0
    this.clearReconnectTimer()
    this.lastEventId = null
    this.seenEventIds.clear()
    this.seenEventQueue.length = 0
    await this.connectInternal(_args)
  }

  private async connectInternal(args: { deviceId: string }): Promise<void> {
    this.emitStatus({ status: 'CONNECTING' })
    await delay(this.connectDelayMs)

    if (this.stopped) return

    if (!this.enabled) {
      this.failAndScheduleReconnect('AUTODARTS_DISABLED')
      return
    }

    if (this.localBoardUrl) {
      await this.connectLocalBoard(this.localBoardUrl)
      return
    }

    const hasCredentials = Boolean(this.token) || (Boolean(this.email) && Boolean(this.password))
    if (!hasCredentials) {
      this.failAndScheduleReconnect('AUTODARTS_MISSING_CREDENTIALS')
      return
    }

    try {
      const session = await this.bridgeRequest('/api/session/connect', {
        method: 'POST',
        body: {
          deviceId: args.deviceId,
          token: this.token,
          email: this.email,
          password: this.password,
          apiBase: this.apiBase,
          wsBase: this.wsBase,
        },
      })

      const sid = typeof session?.sessionId === 'string' ? session.sessionId.trim() : ''
      if (!sid) {
        this.failAndScheduleReconnect('AUTODARTS_BRIDGE_INVALID_SESSION')
        return
      }

      if (this.stopped) {
        await this.disconnectRemoteSession(sid)
        return
      }

      this.sessionId = sid
      this.reconnectAttempts = 0
      this.emitStatus({ status: 'CONNECTED' })
      this.schedulePoll()
    } catch (err) {
      this.failAndScheduleReconnect(err instanceof Error ? err.message : 'AUTODARTS_BRIDGE_CONNECT_FAILED')
    }
  }

  private async connectLocalBoard(boardUrl: string): Promise<void> {
    try {
      const stop = await watchLocalBoard(new URL(boardUrl), (input) => {
        this.emitInput('type' in input ? input.type : input)
      }, (message) => {
        this.stopLocalBoard?.()
        this.stopLocalBoard = null
        this.failAndScheduleReconnect(message)
      })
      if (this.stopped) {
        stop()
        return
      }

      this.stopLocalBoard = stop
      this.reconnectAttempts = 0
      this.emitStatus({ status: 'CONNECTED' })
    } catch (error) {
      this.failAndScheduleReconnect(error instanceof Error ? error.message : 'BRIDGE_BOARD_UNREACHABLE')
    }
  }

  async disconnect(): Promise<void> {
    this.stopped = true
    this.stopLocalBoard?.()
    this.stopLocalBoard = null
    this.clearReconnectTimer()
    if (this.pollTimer) {
      clearTimeout(this.pollTimer)
      this.pollTimer = null
    }

    await this.teardownRemoteSession()

    this.emitStatus({ status: 'DISCONNECTED' })
  }

  onStatus(cb: (payload: AdapterStatusPayload) => void): () => void {
    this.statusListeners.push(cb)
    return () => {
      this.statusListeners = this.statusListeners.filter((fn) => fn !== cb)
    }
  }

  onInput(cb: (input: AdapterInput) => void): () => void {
    this.inputListeners.push(cb)
    return () => {
      this.inputListeners = this.inputListeners.filter((fn) => fn !== cb)
    }
  }

  private emitStatus(payload: AdapterStatusPayload): void {
    for (const cb of this.statusListeners) cb(payload)
  }

  private emitInput(input: AdapterInput): void {
    for (const cb of this.inputListeners) cb(input)
  }

  private schedulePoll(): void {
    if (this.stopped) return
    if (this.pollTimer) clearTimeout(this.pollTimer)
    this.pollTimer = setTimeout(() => {
      void this.pollLoop()
    }, this.pollIntervalMs)
  }

  private async pollLoop(): Promise<void> {
    const sessionId = this.sessionId
    if (this.stopped || !sessionId) return
    try {
      const data = await this.bridgeRequest('/api/session/events', {
        method: 'POST',
        body: {
          sessionId,
          after: this.lastEventId,
        },
      })

      if (this.stopped || this.sessionId !== sessionId) return
      const events = Array.isArray(data?.events) ? data.events : []
      for (const evt of events) {
        if (this.stopped) return
        const id = typeof evt?.id === 'string' ? evt.id.trim() : ''
        if (!id) continue
        if (this.isDuplicateEventId(id)) {
          this.lastEventId = id
          continue
        }
        if (evt.type === 'TAKEOUT' || evt.type === 'RESET') {
          this.lastEventId = id
          this.markEventSeen(id)
          this.emitInput(evt.type)
          continue
        }
        const segment = Number(evt?.segment)
        const multiplier = Number(evt?.multiplier)
        if (!Number.isInteger(segment) || segment < 0 || segment > 25) continue
        if (!(multiplier === 0 || multiplier === 1 || multiplier === 2 || multiplier === 3)) continue
        this.lastEventId = id
        this.markEventSeen(id)
        this.emitInput({
          segment,
          multiplier: multiplier as 0 | 1 | 2 | 3,
        })
      }
    } catch (err) {
      await this.teardownRemoteSession()
      this.failAndScheduleReconnect(err instanceof Error ? err.message : 'AUTODARTS_BRIDGE_POLL_FAILED')
      return
    }
    this.schedulePoll()
  }

  private isDuplicateEventId(id: string): boolean {
    return this.seenEventIds.has(id)
  }

  private markEventSeen(id: string): void {
    if (this.seenEventIds.has(id)) return
    this.seenEventIds.add(id)
    this.seenEventQueue.push(id)
    while (this.seenEventQueue.length > 256) {
      const oldest = this.seenEventQueue.shift()
      if (oldest) this.seenEventIds.delete(oldest)
    }
  }

  private async teardownRemoteSession(): Promise<void> {
    const sid = this.sessionId
    this.sessionId = null
    if (sid) await this.disconnectRemoteSession(sid)
  }

  private async disconnectRemoteSession(sid: string): Promise<void> {
    try {
      await this.bridgeRequest('/api/session/disconnect', {
        method: 'POST',
        body: { sessionId: sid },
      })
    } catch {
      // ignore bridge disconnect failures
    }
  }

  private failAndScheduleReconnect(error: string): void {
    if (this.stopped) return
    this.emitStatus({ status: 'ERROR', error })
    this.scheduleReconnect()
  }

  private scheduleReconnect(): void {
    if (this.stopped || !this.lastConnectArgs) return
    this.clearReconnectTimer()
    const delayMs = Math.min(15000, 1000 * Math.pow(2, Math.min(this.reconnectAttempts, 4)))
    this.reconnectAttempts += 1
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (this.stopped || !this.lastConnectArgs) return
      void this.connectInternal(this.lastConnectArgs)
    }, delayMs)
  }

  private clearReconnectTimer(): void {
    if (!this.reconnectTimer) return
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = null
  }

  private async bridgeRequest(
    route: string,
    args: { method: 'POST' | 'GET'; body?: Record<string, unknown> },
  ): Promise<any> {
    const url = `${this.bridgeBase}${route}`
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    }
    if (this.bridgeToken) headers.authorization = `Bearer ${this.bridgeToken}`

    const res = await fetch(url, {
      method: args.method,
      headers,
      body: args.body ? JSON.stringify(args.body) : undefined,
      signal: AbortSignal.timeout(5000),
    })

    const data: any = await res.json().catch(() => null)
    if (!res.ok) {
      if (typeof data?.message === 'string' && /^BRIDGE_BOARD_[A-Z_]+$/.test(data.message)) {
        throw new Error(data.message)
      }
      throw new Error(`AUTODARTS_BRIDGE_HTTP_${res.status}`)
    }
    if (!data) throw new Error('AUTODARTS_BRIDGE_BAD_JSON')

    if (!data?.ok) {
      const message = typeof data?.message === 'string' ? data.message : 'AUTODARTS_BRIDGE_REQUEST_FAILED'
      throw new Error(message)
    }

    return data
  }
}

export class AutodartsService extends EventEmitter {
  private readonly enabled: boolean
  private readonly mode: AutodartsRuntimeMode
  private readonly connectDelayMs: number
  private readonly autoDartIntervalMs: number
  private readonly realOptions: AutodartsServiceOptions['real']
  private readonly bindings = new Map<string, RoomBinding>()

  constructor(options: AutodartsServiceOptions) {
    super()
    this.enabled = options.enabled
    this.mode = options.mode ?? 'MOCK'
    this.connectDelayMs = options.connectDelayMs ?? 350
    this.autoDartIntervalMs = options.autoDartIntervalMs ?? 5000
    this.realOptions = options.real
  }

  public isEnabled(): boolean {
    return this.enabled
  }

  public getMode(): AutodartsRuntimeMode {
    return this.mode
  }

  public bindRoom(args: {
    roomCode: string
    deviceId: string
    localBoardUrl?: string
    browser?: { socketId: string; adapter: AutodartsAdapter }
    runtimeMode?: AutodartsRuntimeMode
    mockMode?: AutodartsMockMode
    realAuth?: {
      token?: string
      email?: string
      password?: string
      apiBase?: string
      wsBase?: string
    }
  }): AutodartsRoomState {
    const deviceId = args.deviceId.trim()
    if (!deviceId) throw new Error('Device id is required')

    this.unbindRoom(args.roomCode)
    const runtimeMode = args.runtimeMode ?? this.mode

    const binding: RoomBinding = {
      roomCode: args.roomCode,
      deviceId,
      localBoardUrl: args.localBoardUrl,
      browserSocketId: args.browser?.socketId ?? null,
      runtimeMode,
      status: 'CONNECTING',
      mockMode: args.mockMode ?? 'MANUAL',
      lastConnectedAt: null,
      lastEventAt: null,
      lastError: null,
      adapter: null,
      offStatus: null,
      offInput: null,
    }

    const adapter = args.browser?.adapter ?? (
      runtimeMode === 'MOCK'
        ? new MockAutodartsAdapter({
            enabled: this.enabled,
            connectDelayMs: this.connectDelayMs,
            autoDartIntervalMs: this.autoDartIntervalMs,
            mockMode: binding.mockMode,
          })
        : new RealAutodartsAdapter({
            enabled: this.enabled,
            connectDelayMs: this.connectDelayMs,
            localBoardUrl: binding.localBoardUrl,
            bridgeBase: this.realOptions?.bridgeBase ?? 'http://127.0.0.1:6876',
            bridgeToken: this.realOptions?.bridgeToken,
            pollIntervalMs: this.realOptions?.pollIntervalMs,
            token: args.realAuth?.token ?? this.realOptions?.token,
            email: args.realAuth?.email ?? this.realOptions?.email,
            password: args.realAuth?.password ?? this.realOptions?.password,
            apiBase: args.realAuth?.apiBase ?? this.realOptions?.apiBase,
            wsBase: args.realAuth?.wsBase ?? this.realOptions?.wsBase,
          }))

    binding.adapter = adapter
    binding.offStatus = adapter.onStatus((payload) => {
      const current = this.bindings.get(args.roomCode)
      if (!current) return

      if (payload.status === 'CONNECTING') {
        current.status = 'CONNECTING'
        current.lastError = null
      } else if (payload.status === 'CONNECTED') {
        current.status = 'CONNECTED'
        current.lastConnectedAt = Date.now()
        current.lastError = null
      } else if (payload.status === 'DISCONNECTED') {
        current.status = 'DISCONNECTED'
      } else {
        current.status = 'ERROR'
        current.lastError = payload.error ?? 'AUTODARTS_CONNECTION_ERROR'
      }

      this.emitState(args.roomCode)
    })

    binding.offInput = adapter.onInput((input) => {
      const current = this.bindings.get(args.roomCode)
      if (!current || current.status !== 'CONNECTED') return

      if (input === 'TAKEOUT') {
        this.emit('takeout', { roomCode: current.roomCode })
        return
      }
      if (input === 'RESET') {
        this.emit('reset', { roomCode: current.roomCode })
        return
      }

      current.lastEventAt = Date.now()
      const event: AutodartsDartEvent = {
        roomCode: current.roomCode,
        deviceId: current.deviceId,
        source: current.runtimeMode === 'MOCK' ? 'MOCK_AUTO' : 'REAL',
        createdAt: current.lastEventAt,
        dart: input,
      }
      this.emit('dart', event)
      this.emitState(current.roomCode)
    })

    this.bindings.set(args.roomCode, binding)
    this.emitState(args.roomCode)

    void adapter.connect({ deviceId }).catch((err: unknown) => {
      const current = this.bindings.get(args.roomCode)
      if (current !== binding) return
      current.status = 'ERROR'
      current.lastError = err instanceof Error ? err.message : 'AUTODARTS_CONNECT_FAILED'
      this.emitState(args.roomCode)
    })

    return this.getRoomState(args.roomCode)
  }

  public unbindRoom(roomCode: string): void {
    const binding = this.bindings.get(roomCode)
    if (!binding) return

    if (binding.offStatus) binding.offStatus()
    if (binding.offInput) binding.offInput()
    binding.offStatus = null
    binding.offInput = null

    if (binding.adapter) {
      void binding.adapter.disconnect().catch(() => {
        // ignore
      })
      binding.adapter = null
    }

    this.bindings.delete(roomCode)
    this.emitState(roomCode)
  }

  public getRoomState(roomCode: string): AutodartsRoomState {
    const binding = this.bindings.get(roomCode)
    if (!binding) {
      return {
        roomCode,
        deviceId: null,
        runtimeMode: this.mode,
        status: 'DISCONNECTED',
        mockMode: null,
        lastConnectedAt: null,
        lastEventAt: null,
        lastError: null,
        supportsBoardControls: false,
        usesBrowserBoard: false,
        browserSocketId: null,
      }
    }

    return {
      roomCode,
      deviceId: binding.deviceId,
      runtimeMode: binding.runtimeMode,
      status: binding.status,
      mockMode: binding.runtimeMode === 'MOCK' ? binding.mockMode : null,
      lastConnectedAt: binding.lastConnectedAt,
      lastEventAt: binding.lastEventAt,
      lastError: binding.lastError,
      supportsBoardControls: this.enabled && Boolean(binding.localBoardUrl || binding.browserSocketId),
      usesBrowserBoard: Boolean(binding.browserSocketId),
      browserSocketId: binding.browserSocketId,
    }
  }

  public isBoundToBoard(roomCode: string, deviceId: string, localBoardUrl?: string, usesBrowserBoard = false): boolean {
    const binding = this.bindings.get(roomCode)
    return !!binding && binding.status !== 'DISCONNECTED' && binding.deviceId === deviceId &&
      binding.localBoardUrl === localBoardUrl && Boolean(binding.browserSocketId) === usesBrowserBoard
  }

  public emitMockDart(roomCode: string, dart: Dart, source: AutodartsDartEvent['source'] = 'MOCK_MANUAL'): AutodartsDartEvent {
    const binding = this.bindings.get(roomCode)
    if (!binding) throw new Error('Room is not bound to an autodarts device')
    if (binding.status !== 'CONNECTED') throw new Error('Autodarts device is not connected')

    binding.lastEventAt = Date.now()
    const event: AutodartsDartEvent = {
      roomCode,
      deviceId: binding.deviceId,
      source,
      createdAt: binding.lastEventAt,
      dart,
    }

    this.emit('dart', event)
    this.emitState(roomCode)
    return event
  }

  private emitState(roomCode: string): void {
    const payload: StateEvent = {
      roomCode,
      state: this.getRoomState(roomCode),
    }
    this.emit('state', payload)
  }
}

function randomDart(): Dart {
  const roll = Math.random()
  if (roll < 0.1) return { segment: 25, multiplier: 2 }
  if (roll < 0.2) return { segment: 25, multiplier: 1 }
  if (roll < 0.3) return { segment: 0, multiplier: 0 }

  const segment = Math.floor(Math.random() * 20) + 1
  const multiplierRoll = Math.random()
  const multiplier = multiplierRoll < 0.55 ? 1 : multiplierRoll < 0.82 ? 3 : 2
  return { segment, multiplier }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
