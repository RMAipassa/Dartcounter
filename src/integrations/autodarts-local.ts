import { z } from 'zod'
import type { Dart } from '../game/types'

export type BoardInput = Dart | { type: 'TAKEOUT' | 'RESET' }

const boardCommandPaths = {
  start: { path: '/api/start', method: 'PUT' },
  calibrate: { path: '/api/config/calibration/auto', method: 'POST' },
  reset: { path: '/api/reset', method: 'POST' },
}
type BoardState = Awaited<ReturnType<typeof readBoardState>>
type CalibrationOutcome = 'READY' | 'READY_UNCONFIRMED' | 'DETECTION_STOPPED' | 'FINISHED'
export type BoardCommandOutcome = CalibrationOutcome | 'STARTED' | 'ALREADY_RUNNING' | 'RESET'
const activeBoardCommands = new Set<string>()
const boardWatchers = new Map<string, Set<(state: BoardState | null) => void>>()

const stateSchema = z.object({
  running: z.boolean(),
  event: z.string().nullish(),
  status: z.string().nullish(),
})

const throwsSchema = z.object({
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

function boardRequest(url: URL, init: RequestInit) {
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || url.hostname.startsWith('127.')
  const options = { ...init, redirect: 'error' as const, credentials: 'omit' as const }
  // Chromium uses this hint when requesting permission for a local HTTP device from HTTPS.
  return fetch(url, { ...options, targetAddressSpace: loopback ? 'loopback' : 'local' } as RequestInit)
}

async function readBoardState(stateUrl: URL, signal?: AbortSignal, timeoutMs = 2500) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const response = await boardRequest(stateUrl, {
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  }).catch(() => { throw new Error('BRIDGE_BOARD_UNREACHABLE') })
  if (!response.ok) throw new Error('BRIDGE_BOARD_STATE_UNAVAILABLE')
  const raw: unknown = await response.json().catch(() => null)
  const result = stateSchema.safeParse(raw)
  if (!result.success) throw new Error('BRIDGE_BOARD_INVALID_STATE')
  const state = result.data
  const event = boardMarker(state.event)
  const status = boardMarker(state.status)
  // The last event can outlive the status it describes.
  const calibrating = status === 'calibrating' || (!status && event === 'calibrationstarted')
  const maintenance = calibrating || event === 'calibrationfinished' || event === 'manualreset'
  const darts = throwsSchema.safeParse(raw)
  const throws = darts.success ? (darts.data.numThrows === 0 ? [] : darts.data.throws ?? null) : null
  return { event, status, running: state.running, calibrating, maintenance, throws }
}

async function readCaptureState(stateUrl: URL, signal?: AbortSignal, timeoutMs?: number) {
  const state = await readBoardState(stateUrl, signal, timeoutMs)
  if (state.running && !state.throws && !state.maintenance &&
      state.event !== 'takeoutfinished' && state.status !== 'takeoutinprogress') {
    throw new Error('BRIDGE_BOARD_INVALID_STATE')
  }
  return { ...state, throws: state.throws ?? [] }
}

export async function testLocalBoard(boardUrl: URL, timeoutMs?: number): Promise<void> {
  const state = await readCaptureState(new URL('/api/state', boardUrl), undefined, timeoutMs)
  if (!state.running) throw new Error('BRIDGE_BOARD_DETECTION_STOPPED')
}

function boardIsEmpty(state: BoardState): boolean {
  return state.throws?.length === 0 && state.status !== 'takeoutinprogress' && state.status !== 'takeout'
}

function readyToThrow(state: BoardState): boolean {
  return state.running && !state.calibrating && (state.status === 'throw' || state.status === 'readytothrow')
}

async function observeCalibration(stateUrl: URL, before: BoardState, signal: AbortSignal): Promise<{
  state: BoardState | null
  outcome: CalibrationOutcome | 'FAILED' | 'UNCONFIRMED'
}> {
  let state: BoardState | null = null
  let sawCalibration = false

  while (!signal.aborted) {
    const observed = await readBoardState(stateUrl, signal).catch(() => null)
    if (signal.aborted) break
    state = observed
    if (state?.calibrating) {
      sawCalibration = true
    } else if (state) {
      const newEvent = before.event !== state.event || sawCalibration
      if ((state.event === 'calibrationfailed' && newEvent) || (state.status === 'error' && sawCalibration)) {
        return { state, outcome: 'FAILED' }
      }
      // Board Manager can retain the finished event from the previous calibration.
      if (state.event === 'calibrationfinished' && newEvent) {
        if (!state.running) return { state, outcome: 'DETECTION_STOPPED' }
        return { state, outcome: readyToThrow(state) ? 'READY' : 'FINISHED' }
      }
      if (sawCalibration && readyToThrow(state)) return { state, outcome: 'READY' }
    }

    if (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, 500))
  }

  return { state, outcome: state && readyToThrow(state) ? 'READY_UNCONFIRMED' : 'UNCONFIRMED' }
}

async function waitForBoardState(stateUrl: URL, timeoutMs: number, matches: (state: BoardState) => boolean): Promise<BoardState | null> {
  const timeout = AbortSignal.timeout(timeoutMs)
  while (!timeout.aborted) {
    const state = await readBoardState(stateUrl, timeout).catch(() => null)
    if (state && matches(state)) return state
    if (!timeout.aborted) await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return null
}

export async function commandLocalBoard(boardUrl: URL, action: keyof typeof boardCommandPaths): Promise<BoardCommandOutcome> {
  const origin = boardUrl.origin
  if (activeBoardCommands.has(origin)) throw new Error('BOARD_COMMAND_BUSY')
  activeBoardCommands.add(origin)
  let boardMayHaveChanged = false
  let stateAfterCommand: BoardState | null = null
  const calibrationWatch = new AbortController()
  try {
    // Verify that the saved address still responds as Board Manager before sending a command.
    const stateUrl = new URL('/api/state', boardUrl)
    const state = await readBoardState(stateUrl)
    if (state.calibrating) throw new Error('BOARD_COMMAND_BUSY')
    if (action === 'start' && state.running) return 'ALREADY_RUNNING'

    boardMayHaveChanged = true
    const command = boardCommandPaths[action]
    const request = boardRequest(new URL(command.path, boardUrl), {
      method: command.method,
      signal: AbortSignal.timeout(action === 'calibrate' ? 60_000 : 10_000),
    })
    // Some releases finish calibration before replying to the POST.
    const calibration = action === 'calibrate' ? observeCalibration(stateUrl, state, calibrationWatch.signal) : null
    const response = await request.catch(() => { throw new Error('BOARD_COMMAND_UNCONFIRMED') })
    void response.body?.cancel().catch(() => undefined)
    if (!response.ok) {
      boardMayHaveChanged = response.status >= 500
      throw new Error(response.status === 404 || response.status === 405 ? 'BOARD_COMMAND_UNSUPPORTED' : 'BOARD_COMMAND_REJECTED')
    }
    if (calibration) {
      const timer = setTimeout(() => calibrationWatch.abort(), 20_000)
      const { state: observed, outcome } = await calibration.finally(() => clearTimeout(timer))
      stateAfterCommand = observed
      if (outcome === 'FAILED') throw new Error('BOARD_CALIBRATION_FAILED')
      if (outcome === 'UNCONFIRMED') throw new Error('BOARD_CALIBRATION_UNCONFIRMED')
      return outcome
    }
    if (action === 'start') {
      stateAfterCommand = await waitForBoardState(stateUrl, 10_000, (current) => current.running && !current.calibrating)
      if (!stateAfterCommand) throw new Error('BOARD_START_UNCONFIRMED')
      return 'STARTED'
    }

    stateAfterCommand = await waitForBoardState(stateUrl, 5_000, (current) => {
      const ready = readyToThrow(current) || (current.running && !current.calibrating && !current.status)
      const cleared = current.throws?.length === 0 ||
        (!current.throws && current.event === 'manualreset' && state.event !== 'manualreset')
      return ready && cleared
    })
    if (!stateAfterCommand) throw new Error('BOARD_RESET_UNCONFIRMED')
    return 'RESET'
  } finally {
    calibrationWatch.abort()
    activeBoardCommands.delete(origin)
    // A command can clear the board even if its response was lost. Never interpret that as a scored takeout.
    if (boardMayHaveChanged) {
      for (const reset of boardWatchers.get(origin) ?? []) reset(stateAfterCommand)
    }
  }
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
  const origin = boardUrl.origin
  const stateUrl = new URL('/api/state', boardUrl)
  const controller = new AbortController()
  const initialState = await readCaptureState(stateUrl, controller.signal)
  let previousState: BoardState = initialState
  if (!initialState.running && !initialState.calibrating) throw new Error('BRIDGE_BOARD_DETECTION_STOPPED')
  let throwsSeen = initialState.throws.length
  // Board Manager retains the previous visit in /api/state until the darts are pulled.
  let resumeOn: 'EMPTY_BOARD' | 'NEXT_THROW' | null = throwsSeen > 0 ? 'EMPTY_BOARD' : null
  let capturedDart = false
  let resetRevision = 0
  let timer: ReturnType<typeof setTimeout>
  const watchers = boardWatchers.get(origin) ?? new Set<(state: BoardState | null) => void>()
  watchers.add(onBoardCommand)
  boardWatchers.set(origin, watchers)

  function resetCapture(resume: typeof resumeOn) {
    if (capturedDart) onInput({ type: 'RESET' })
    capturedDart = false
    throwsSeen = 0
    resumeOn = resume
  }

  function onBoardCommand(state: BoardState | null) {
    resetRevision += 1
    if (!state) {
      resetCapture('EMPTY_BOARD')
      return
    }

    previousState = state
    const clearReported = state.maintenance || state.event === 'takeoutfinished'
    resetCapture(boardIsEmpty(state) ? null : clearReported ? 'NEXT_THROW' : 'EMPTY_BOARD')
  }

  async function poll() {
    const revision = resetRevision
    const interrupted = () => controller.signal.aborted || revision !== resetRevision || activeBoardCommands.has(origin)
    try {
      if (interrupted()) return
      const state = await readCaptureState(stateUrl, controller.signal)
      if (interrupted()) return

      const { event, status, throws } = state
      const takeoutFinished =
        (event === 'takeoutfinished' && previousState.event !== 'takeoutfinished') ||
        (status === 'throw' && previousState.status === 'takeoutinprogress')
      const boardEmpty = boardIsEmpty(state)
      previousState = state

      if (!state.running && !state.calibrating) throw new Error('BRIDGE_BOARD_DETECTION_STOPPED')
      if (state.maintenance) {
        resetCapture(throws.length === 0 ? null : 'NEXT_THROW')
        return
      }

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
    } catch (error) {
      if (!interrupted()) {
        stop()
        onError(error instanceof Error ? error.message : 'BRIDGE_BOARD_UNREACHABLE')
      }
    } finally {
      if (!controller.signal.aborted) timer = setTimeout(poll, 200)
    }
  }

  function stop() {
    if (controller.signal.aborted) return
    controller.abort()
    clearTimeout(timer)
    watchers.delete(onBoardCommand)
    if (watchers.size === 0) boardWatchers.delete(origin)
  }

  timer = setTimeout(poll, 200)
  return stop
}
