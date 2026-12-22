import 'dotenv/config'
import express from 'express'
import { randomBytes } from 'crypto'
import { z } from 'zod'
import type { Dart } from '../game/types'
import { watchLocalBoard, type BoardInput } from '../integrations/autodarts-local'

type SessionEvent = BoardInput & { id: string }

type Session = {
  id: string
  events: SessionEvent[]
  nextEventSeq: number
  stop: (() => void) | null
  expiry: NodeJS.Timeout | null
  boardError: string | null
}

const port = Number(process.env.BRIDGE_PORT ?? 6876)
const mode = String(process.env.BRIDGE_MODE ?? 'MOCK').toUpperCase()
const token = process.env.BRIDGE_TOKEN?.trim() || null
const mockIntervalMs = Number(process.env.BRIDGE_MOCK_INTERVAL_MS ?? 2500)
const boardId = process.env.BRIDGE_BOARD_ID?.trim() || 'local-board'
const boardKey = process.env.BRIDGE_BOARD_KEY?.trim()
const boardUrl = mode === 'REAL' ? new URL(process.env.BRIDGE_BOARD_URL ?? 'http://127.0.0.1:3180') : null
const host = process.env.BRIDGE_HOST?.trim() || (boardUrl ? '127.0.0.1' : '::')

if (mode !== 'MOCK' && mode !== 'REAL') throw new Error('BRIDGE_MODE must be MOCK or REAL')
if (boardUrl && !boardKey) throw new Error('Set BRIDGE_BOARD_KEY to a private pairing key before starting the real bridge')
if (boardUrl && !['http:', 'https:'].includes(boardUrl.protocol)) throw new Error('BRIDGE_BOARD_URL must use HTTP or HTTPS')

const sessions = new Map<string, Session>()

const app = express()
app.use(express.json())

const connectSchema = z.object({
  deviceId: z.string().trim().min(1).max(96),
  token: z.string().trim().min(1).max(512).optional(),
  email: z.string().email().optional(),
  password: z.string().min(1).max(512).optional(),
  apiBase: z.string().url().optional(),
  wsBase: z.string().url().optional(),
})

const disconnectSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
})

const eventsSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
  after: z.string().trim().max(64).optional().nullable(),
})

const injectSchema = z.object({
  sessionId: z.string().trim().min(1).max(128),
  segment: z.number().int().min(0).max(25),
  multiplier: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
})

app.get('/healthz', (_req, res) => {
  res.status(200).json({ ok: true, service: 'autodarts-bridge', mode, sessions: sessions.size })
})

app.post('/api/session/connect', async (req, res) => {
  try {
    assertToken(req)
    const body = connectSchema.parse(req.body)

    if (boardUrl && (body.deviceId !== boardId || body.token !== boardKey)) {
      res.status(403).json({ ok: false, message: 'BRIDGE_BOARD_PAIRING_MISMATCH' })
      return
    }
    if (!boardUrl && !body.token && !(body.email && body.password)) {
      res.status(400).json({ ok: false, message: 'BRIDGE_MISSING_PROVIDER_CREDENTIALS' })
      return
    }

    const sessionId = randomId(16)
    const session: Session = {
      id: sessionId,
      events: [],
      nextEventSeq: 1,
      stop: null,
      expiry: null,
      boardError: null,
    }

    if (boardUrl) {
      session.stop = await watchLocalBoard(boardUrl, (input) => appendEvent(session, input), (message) => {
        session.boardError = message
      })
      session.expiry = setTimeout(() => closeSession(session), 60_000)
    } else {
      const timer = setInterval(() => {
        appendEvent(session, randomDart())
      }, mockIntervalMs)
      session.stop = () => clearInterval(timer)
    }

    sessions.set(sessionId, session)
    res.status(200).json({ ok: true, sessionId })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'BRIDGE_CONNECT_FAILED'
    res.status(400).json({ ok: false, message: msg })
  }
})

app.post('/api/session/events', (req, res) => {
  try {
    assertToken(req)
    const body = eventsSchema.parse(req.body)
    const session = sessions.get(body.sessionId)
    if (!session) {
      res.status(404).json({ ok: false, message: 'BRIDGE_SESSION_NOT_FOUND' })
      return
    }

    if (session.boardError) {
      res.status(503).json({ ok: false, message: session.boardError })
      closeSession(session)
      return
    }
    session.expiry?.refresh()
    const afterIndex = session.events.findIndex((event) => event.id === body.after)
    res.status(200).json({ ok: true, events: session.events.slice(afterIndex + 1) })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'BRIDGE_EVENTS_FAILED'
    res.status(400).json({ ok: false, message: msg })
  }
})

app.post('/api/session/disconnect', (req, res) => {
  try {
    assertToken(req)
    const body = disconnectSchema.parse(req.body)
    const session = sessions.get(body.sessionId)
    if (session) closeSession(session)
    res.status(200).json({ ok: true })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'BRIDGE_DISCONNECT_FAILED'
    res.status(400).json({ ok: false, message: msg })
  }
})

app.post('/api/session/inject', (req, res) => {
  try {
    assertToken(req)
    if (boardUrl) {
      res.status(403).json({ ok: false, message: 'BRIDGE_INJECT_MOCK_ONLY' })
      return
    }
    const body = injectSchema.parse(req.body)
    const session = sessions.get(body.sessionId)
    if (!session) {
      res.status(404).json({ ok: false, message: 'BRIDGE_SESSION_NOT_FOUND' })
      return
    }
    const event = appendEvent(session, { segment: body.segment, multiplier: body.multiplier })
    res.status(200).json({ ok: true, event })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'BRIDGE_INJECT_FAILED'
    res.status(400).json({ ok: false, message: msg })
  }
})

const server = app.listen(port, host, () => {
  const address = server.address()
  const actualPort = typeof address === 'object' && address ? address.port : port
  console.log(`[autodarts-bridge] listening on :${actualPort} (${mode})`)
})

function appendEvent(session: Session, input: BoardInput): SessionEvent {
  const event: SessionEvent = { ...input, id: `${session.id}:${session.nextEventSeq++}` }
  session.events.push(event)
  if (session.events.length > 200) session.events.splice(0, session.events.length - 200)
  return event
}

function closeSession(session: Session): void {
  sessions.delete(session.id)
  session.stop?.()
  if (session.expiry) clearTimeout(session.expiry)
}

function randomDart(): Dart {
  const roll = Math.random()
  if (roll < 0.12) return { segment: 25, multiplier: 2 }
  if (roll < 0.22) return { segment: 25, multiplier: 1 }
  if (roll < 0.34) return { segment: 0, multiplier: 0 }
  const segment = Math.floor(Math.random() * 20) + 1
  const mRoll = Math.random()
  const multiplier: 0 | 1 | 2 | 3 = mRoll < 0.56 ? 1 : mRoll < 0.84 ? 3 : 2
  return { segment, multiplier }
}

function assertToken(req: express.Request): void {
  if (!token) return
  const auth = req.header('authorization') ?? ''
  const provided = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : ''
  if (provided !== token) throw new Error('BRIDGE_UNAUTHORIZED')
}

function randomId(bytes: number): string {
  return randomBytes(bytes).toString('base64url')
}
