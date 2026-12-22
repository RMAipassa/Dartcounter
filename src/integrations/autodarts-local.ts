import { z } from 'zod'
import type { Dart } from '../game/types'

export type BoardInput = Dart | { type: 'TAKEOUT' }

const stateSchema = z.object({
  running: z.boolean(),
  event: z.string().nullish(),
  status: z.string().nullish(),
  numThrows: z.number().int().min(0).max(3).optional(),
  throws: z.array(z.unknown()).max(3).nullish(),
})

const throwSchema = z.object({
  bouncer: z.boolean().optional(),
  failed: z.boolean().optional(),
  segment: z.object({ name: z.string().optional(), number: z.number(), multiplier: z.number() }).nullish(),
  segmentName: z.string().optional(),
  segmentNumber: z.number().optional(),
  multiplier: z.number().optional(),
})

function boardMarker(value?: string | null): string {
  return value?.toLowerCase().replace(/[\s_-]/g, '') ?? ''
}

async function readBoardState(stateUrl: URL, signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(2500)
  const response = await fetch(stateUrl, {
    redirect: 'error',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => { throw new Error('BRIDGE_BOARD_UNREACHABLE') })
  if (!response.ok) throw new Error('BRIDGE_BOARD_STATE_UNAVAILABLE')
  const result = stateSchema.safeParse(await response.json().catch(() => null))
  if (!result.success) throw new Error('BRIDGE_BOARD_INVALID_STATE')
  const state = result.data
  if (!state.running) throw new Error('BRIDGE_BOARD_DETECTION_STOPPED')
  const event = boardMarker(state.event)
  const status = boardMarker(state.status)
  if (!state.throws && state.numThrows !== 0 && event !== 'takeoutfinished' && status !== 'takeoutinprogress') {
    throw new Error('BRIDGE_BOARD_INVALID_STATE')
  }
  return { event, status, throws: state.numThrows === 0 ? [] : state.throws ?? [] }
}

export async function testLocalBoard(boardUrl: URL): Promise<void> {
  await readBoardState(new URL('/api/state', boardUrl))
}

function toDart(raw: unknown): Dart | null {
  const result = throwSchema.safeParse(raw)
  if (!result.success) return null
  const data = result.data
  const name = data.segment?.name ?? data.segmentName
  const segment = data.segment?.number ?? data.segmentNumber
  const multiplier = data.segment?.multiplier ?? data.multiplier

  if (data.bouncer || data.failed || multiplier === 0) return { segment: 0, multiplier: 0 }
  if (segment === 50 || name === '50') return { segment: 25, multiplier: 2 }
  if (multiplier !== 1 && multiplier !== 2 && multiplier !== 3) return null
  if (segment === 25 && multiplier !== 3) return { segment, multiplier }
  if (segment === undefined || !Number.isInteger(segment) || segment < 1 || segment > 20) return null
  return { segment, multiplier }
}

export async function watchLocalBoard(
  boardUrl: URL,
  onInput: (input: BoardInput) => void,
  onError: (message: string) => void,
): Promise<() => void> {
  const stateUrl = new URL('/api/state', boardUrl)
  const controller = new AbortController()
  let previousState = await readBoardState(stateUrl, controller.signal)
  let throwsSeen = previousState.throws.length
  // Board Manager retains the previous visit in /api/state until the darts are pulled.
  let resumeOn: 'EMPTY_BOARD' | 'NEXT_THROW' | null = throwsSeen > 0 ? 'EMPTY_BOARD' : null
  let capturedDart = false
  let timer: NodeJS.Timeout

  async function poll() {
    try {
      const state = await readBoardState(stateUrl, controller.signal)
      if (controller.signal.aborted) return

      const { event, status, throws } = state
      const takeoutFinished =
        (event === 'takeoutfinished' && previousState.event !== 'takeoutfinished') ||
        (status === 'throw' && previousState.status === 'takeoutinprogress')
      const boardEmpty = throws.length === 0 && status !== 'takeoutinprogress' && status !== 'takeout'
      previousState = state

      if (takeoutFinished || boardEmpty) {
        if (capturedDart) onInput({ type: 'TAKEOUT' })
        throwsSeen = 0
        capturedDart = false
        // The finish event can still carry darts. Wait for a new throw before reading that list.
        resumeOn = throws.length === 0 ? null : 'NEXT_THROW'
      }

      if (resumeOn === 'NEXT_THROW' && event === 'throwdetected') resumeOn = null
      if (!resumeOn) {
        for (const raw of throws.slice(throwsSeen)) {
          const dart = toDart(raw)
          if (!dart) continue
          onInput(dart)
          capturedDart = true
        }
        // Partial takeout and changes to existing segments must not replay darts.
        throwsSeen = Math.max(throwsSeen, throws.length)
      }

      timer = setTimeout(poll, 200)
    } catch (error) {
      if (!controller.signal.aborted) {
        onError(error instanceof Error ? error.message : 'BRIDGE_BOARD_UNREACHABLE')
      }
    }
  }

  timer = setTimeout(poll, 200)
  return () => {
    controller.abort()
    clearTimeout(timer)
  }
}
