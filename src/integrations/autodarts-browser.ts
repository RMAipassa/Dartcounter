import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import type { Socket } from 'socket.io'
import { z } from 'zod'
import type { AdapterInput, AdapterStatusPayload, AutodartsAdapter } from './autodarts'

const browserStatusSchema = z.object({
  captureId: z.string().uuid(),
  status: z.enum(['CONNECTED', 'ERROR']),
  error: z.string().regex(/^(?:BRIDGE_BOARD_[A-Z_]{1,48}|BROWSER_BOARD_NOT_CONFIGURED)$/).optional(),
})

const browserInputSchema = z.object({
  captureId: z.string().uuid(),
  input: z.union([
    z.literal('TAKEOUT'),
    z.literal('RESET'),
    z.object({
      segment: z.number().int().min(0).max(25),
      multiplier: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
    }).refine(({ segment, multiplier }) =>
      (segment === 0 && multiplier === 0) ||
      (segment >= 1 && segment <= 20 && multiplier > 0) ||
      (segment === 25 && (multiplier === 1 || multiplier === 2))),
  ]),
})

export class BrowserAutodartsAdapter implements AutodartsAdapter {
  private readonly captureId = randomUUID()
  private readonly events = new EventEmitter()

  constructor(private readonly socket: Socket, private readonly userId: string) {}

  async connect(): Promise<void> {
    if (!this.socket.connected) throw new Error('BROWSER_BOARD_DISCONNECTED')
    this.socket.on('autodarts:browserStatus', this.onBrowserStatus)
    this.socket.on('autodarts:browserInput', this.onBrowserInput)
    this.socket.on('disconnect', this.onBrowserDisconnect)
    this.socket.emit('autodarts:browserWatch', { captureId: this.captureId, userId: this.userId })
  }

  async disconnect(): Promise<void> {
    this.socket.off('autodarts:browserStatus', this.onBrowserStatus)
    this.socket.off('autodarts:browserInput', this.onBrowserInput)
    this.socket.off('disconnect', this.onBrowserDisconnect)
    this.socket.emit('autodarts:browserStop', { captureId: this.captureId })
  }

  onStatus(listener: (status: AdapterStatusPayload) => void): () => void {
    this.events.on('status', listener)
    return () => this.events.off('status', listener)
  }

  onInput(listener: (input: AdapterInput) => void): () => void {
    this.events.on('input', listener)
    return () => this.events.off('input', listener)
  }

  private readonly onBrowserStatus = (payload: unknown) => {
    const parsed = browserStatusSchema.safeParse(payload)
    if (parsed.success && parsed.data.captureId === this.captureId && this.socket.data.browserBoardUserId === this.userId) {
      this.events.emit('status', parsed.data)
    }
  }

  private readonly onBrowserInput = (payload: unknown) => {
    const parsed = browserInputSchema.safeParse(payload)
    if (parsed.success && parsed.data.captureId === this.captureId && this.socket.data.browserBoardUserId === this.userId) {
      this.events.emit('input', parsed.data.input)
    }
  }

  private readonly onBrowserDisconnect = () => {
    this.events.emit('status', { status: 'DISCONNECTED' })
  }
}
