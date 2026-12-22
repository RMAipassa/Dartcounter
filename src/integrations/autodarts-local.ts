import { z } from 'zod'
import type { Dart } from '../game/types'

export type BoardInput = Dart | { type: 'TAKEOUT' }

const stateSchema = z.object({
  running: z.boolean(),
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

async function readThrows(stateUrl: URL, signal?: AbortSignal): Promise<unknown[]> {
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
  if (!state.throws && state.numThrows !== 0) throw new Error('BRIDGE_BOARD_INVALID_STATE')
  return state.throws ?? []
}

export async function testLocalBoard(boardUrl: URL): Promise<void> {
  await readThrows(new URL('/api/state', boardUrl))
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
  let throwsSeen = (await readThrows(stateUrl, controller.signal)).length
  // Board Manager retains the previous visit in /api/state until the darts are pulled.
  let waitingForClear = throwsSeen > 0
  let capturedDart = false
  let timer: NodeJS.Timeout

  async function poll() {
    try {
      const throws = await readThrows(stateUrl, controller.signal)
      if (controller.signal.aborted) return

      if (throws.length === 0) {
        if (capturedDart) onInput({ type: 'TAKEOUT' })
        throwsSeen = 0
        waitingForClear = false
        capturedDart = false
      } else if (!waitingForClear) {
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
