'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'next/navigation'
import { getServerUrl } from '@/lib/config'
import { getSocket } from '@/lib/socket'
import { getBrowserBoard } from '@/lib/autodarts-browser'
import { dartLabel, toEditorDarts, visitDarts, type DartSlot } from '@/lib/dart-entry'
import { visitCheckoutHint } from '@/lib/checkout'
import { applyX01Turn } from '../../../../../src/game/x01'
import { boardErrorMessage } from '../../../../../src/integrations/autodarts-board-messages'
import type { AutodartsRoomState, Dart } from '@/lib/types'
import DartKeypad from '@/components/DartKeypad'
import AutodartsBoardControls from '@/components/AutodartsBoardControls'
import { ScoringHeader, ScoringMenu, ScoringMenuSection } from '@/components/ScoringScreen'

type DailyRow = {
  rank: number
  userId: string
  displayName: string
  dartsUsed: number
  completedAt: number
}

type DailyView = {
  dateKey: string
  target: number
  dayLeaderboardTop10: DailyRow[]
  bestLeaderboardTop10: DailyRow[]
  yourDayStanding: DailyRow | null
  yourBestStanding: DailyRow | null
  dayEntriesCount: number
  bestEntriesCount: number
}

type Turn = {
  visit: number
  darts: Dart[]
  entered: number
  applied: number
  dartsThrown: number
  checkedOutOnDart: number | null
  bust: boolean
  remainingAfter: number
}

type Run = { turns: Turn[]; remaining: number | null }
type BoardState = Pick<AutodartsRoomState, 'status' | 'lastError' | 'supportsBoardControls' | 'usesBrowserBoard'>
type BoardCapture = { count: number; interruption: 'DISCONNECTED' | 'RESET' | null }
type BoardUpdate = { captureId: string } & (
  | ({ type: 'STATE' } & BoardState)
  | { type: 'DART'; dart: Dart }
  | { type: 'TAKEOUT' }
  | { type: 'RESET' }
)

export default function DailyCheckoutGamePage() {
  const params = useParams<{ dateKey: string }>()
  const serverUrl = useMemo(() => getServerUrl(), [])
  const dateKey = String(params?.dateKey ?? '')

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<DailyView | null>(null)

  const [run, setRun] = useState<Run>({ turns: [], remaining: null })
  const { turns, remaining } = run
  const runRef = useRef(run)
  const updateRun = useCallback((next: Run) => {
    runRef.current = next
    setRun(next)
  }, [])
  const [darts, setDarts] = useState(() => toEditorDarts([]))
  const dartsRef = useRef(darts)
  const editDarts = useCallback((edited: DartSlot[]) => {
    dartsRef.current = edited
    setDarts(edited)
  }, [])
  const [submitted, setSubmitted] = useState(false)
  const [revision, setRevision] = useState(0)
  const [boardWatchRevision, setBoardWatchRevision] = useState(0)
  const [boardState, setBoardState] = useState<BoardState | null>(null)
  const browserBoardUrl = boardState?.usesBrowserBoard ? getBrowserBoard()?.url : undefined
  const [boardVisit, setBoardVisit] = useState<number | 'SCORED' | 'INTERRUPTED' | null>(null)
  const boardCaptureRef = useRef<BoardCapture | null>(null)
  const watchBoardForRun = view?.dateKey === dateKey && remaining != null && remaining > 0
  const detectedDarts = typeof boardVisit === 'number' ? boardVisit : undefined
  const enteredDarts = useMemo(() => visitDarts(darts, detectedDarts), [darts, detectedDarts])
  const preview = remaining && enteredDarts.length > 0 ? applyDailyVisit(remaining, enteredDarts) : null
  const shownRemaining = preview?.remainingAfter ?? remaining
  const hint = useMemo(() => {
    if (preview?.isBust) return 'Bust · score stays the same'
    if (preview?.didCheckout) return 'Checkout · ready to score'
    return remaining ? visitCheckoutHint(remaining, 'DOUBLE', enteredDarts) : null
  }, [remaining, preview?.isBust, preview?.didCheckout, enteredDarts])

  useEffect(() => {
    const request = new AbortController()
    updateRun({ turns: [], remaining: null })
    editDarts(toEditorDarts([]))
    setRevision((previous) => previous + 1)
    setSubmitted(false)
    void loadView(serverUrl, dateKey, setView, (target) => updateRun({ turns: [], remaining: target }), setError, request.signal).catch(() => {
      if (!request.signal.aborted) setError('Could not load daily checkout day')
    })
    return () => request.abort()
  }, [serverUrl, dateKey, editDarts, updateRun])

  const submitResult = useCallback(async (dartsUsed: number) => {
    setBusy(true)
    setError(null)
    try {
      const token = localStorage.getItem('dc_authToken')
      if (!token) throw new Error('Sign in to submit your score.')
      const res = await fetch(`${serverUrl}/api/daily-checkout/submit`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ dateKey, dartsUsed }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) throw new Error(data?.message ?? 'Could not submit result')

      setView({
        dateKey: String(data.dateKey),
        target: Number(data.target),
        dayLeaderboardTop10: Array.isArray(data.dayLeaderboardTop10) ? data.dayLeaderboardTop10 : [],
        bestLeaderboardTop10: Array.isArray(data.bestLeaderboardTop10) ? data.bestLeaderboardTop10 : [],
        yourDayStanding: data.yourDayStanding ?? null,
        yourBestStanding: data.yourBestStanding ?? null,
        dayEntriesCount: Number(data.dayEntriesCount ?? 0),
        bestEntriesCount: Number(data.bestEntriesCount ?? 0),
      })
      setSubmitted(true)
    } catch (e: any) {
      setError(e?.message ?? String(e))
    } finally {
      setBusy(false)
    }
  }, [dateKey, serverUrl])

  const addTurn = useCallback((visit: Dart[]) => {
    const { remaining, turns } = runRef.current
    if (remaining == null || remaining <= 0) return
    setError(null)

    const applied = applyDailyVisit(remaining, visit)
    const nextTurns = [
      ...turns,
      {
        visit: turns.length + 1,
        darts: visit,
        entered: visit.reduce((sum, dart) => sum + dartPoints(dart), 0),
        applied: applied.scoreTotal,
        dartsThrown: applied.dartsThrown,
        checkedOutOnDart: applied.checkoutDartIndex == null ? null : applied.checkoutDartIndex + 1,
        bust: applied.isBust,
        remainingAfter: applied.remainingAfter,
      },
    ]
    updateRun({ turns: nextTurns, remaining: applied.remainingAfter })
    editDarts(toEditorDarts([]))
    setRevision((previous) => previous + 1)

    if (applied.remainingAfter === 0) {
      void submitResult(nextTurns.reduce((sum, turn) => sum + turn.dartsThrown, 0))
    }
  }, [editDarts, submitResult, updateRun])

  useEffect(() => {
    setBoardState(null)
    setBoardVisit(null)
    if (!watchBoardForRun) return
    const authToken = localStorage.getItem('dc_authToken')
    if (!authToken) return

    const socket = getSocket(serverUrl)
    const captureId = crypto.getRandomValues(new Uint32Array(2)).join('-')
    const capture: BoardCapture = { count: 0, interruption: null }
    boardCaptureRef.current = capture

    function interruptVisit(reason: NonNullable<BoardCapture['interruption']>) {
      if (capture.count === 0) return
      if (capture.interruption !== 'RESET') capture.interruption = reason
      setBoardVisit('INTERRUPTED')
    }

    function onUpdate(update: BoardUpdate) {
      if (update.captureId !== captureId || boardCaptureRef.current !== capture) return
      if (update.type === 'STATE') {
        const { status, lastError, supportsBoardControls, usesBrowserBoard } = update
        setBoardState({ status, lastError, supportsBoardControls, usesBrowserBoard })
        if (status === 'ERROR' || status === 'DISCONNECTED') interruptVisit('DISCONNECTED')
        return
      }
      if (update.type === 'RESET') {
        interruptVisit('RESET')
        return
      }
      if (capture.interruption === 'DISCONNECTED' || !runRef.current.remaining) return
      if (update.type === 'TAKEOUT') {
        if (capture.count === 0 || capture.interruption) return
        const visit = visitDarts(dartsRef.current, capture.count)
        // Consume this visit before updating the run so repeated takeout events cannot score twice.
        capture.count = 0
        addTurn(visit)
        setBoardVisit('SCORED')
        return
      }
      const newVisit = capture.interruption === 'RESET'
      if (newVisit) {
        capture.count = 0
        capture.interruption = null
        setRevision((previous) => previous + 1)
      }
      if (capture.count >= 3) return

      const draft = newVisit ? toEditorDarts([]) : dartsRef.current.slice()
      draft[capture.count] = update.dart
      capture.count += 1
      editDarts(draft)
      setBoardVisit(capture.count)
    }

    async function watchBoard() {
      const socketId = socket.id
      const browserBoardUserId = getBrowserBoard()?.userId
      const result = await socket.emitWithAck('dailyCheckout:autodartsWatch', { authToken, captureId, browserBoardUserId })
      if (boardCaptureRef.current !== capture || socket.id !== socketId || result?.ok) return
      setBoardState((previous) => ({
        status: 'ERROR',
        lastError: result?.message ?? 'Could not connect your Autodarts board.',
        supportsBoardControls: previous?.supportsBoardControls ?? false,
        usesBrowserBoard: previous?.usesBrowserBoard ?? false,
      }))
    }

    function onDisconnect() {
      setBoardState((previous) => ({
        status: 'DISCONNECTED', lastError: null, supportsBoardControls: previous?.supportsBoardControls ?? false,
        usesBrowserBoard: previous?.usesBrowserBoard ?? false,
      }))
      interruptVisit('DISCONNECTED')
    }

    socket.on('dailyCheckout:autodartsUpdate', onUpdate)
    socket.on('connect', watchBoard)
    socket.on('disconnect', onDisconnect)
    if (socket.connected) void watchBoard()

    return () => {
      boardCaptureRef.current = null
      socket.off('dailyCheckout:autodartsUpdate', onUpdate)
      socket.off('connect', watchBoard)
      socket.off('disconnect', onDisconnect)
      if (socket.connected) socket.emit('dailyCheckout:autodartsStop', { captureId })
    }
  }, [addTurn, boardWatchRevision, editDarts, serverUrl, watchBoardForRun])

  async function refresh() {
    await loadView(serverUrl, dateKey, setView, () => {}, setError)
  }

  function submitManualVisit() {
    if (runRef.current !== run || remaining == null || remaining <= 0) return
    const count = boardCaptureRef.current?.count ?? 0
    boardCaptureRef.current = null
    const visit = visitDarts(dartsRef.current, count)
    addTurn(visit.length ? visit : visitDarts(dartsRef.current, 3))
    setBoardWatchRevision((previous) => previous + 1)
  }

  function resetRun() {
    if (!view) return
    boardCaptureRef.current = null
    updateRun({ turns: [], remaining: view.target })
    editDarts(toEditorDarts([]))
    setRevision((previous) => previous + 1)
    setBoardWatchRevision((previous) => previous + 1)
    setSubmitted(false)
    setError(null)
  }

  const boardControls = remaining !== 0 && boardState?.supportsBoardControls && (!boardState.usesBrowserBoard || browserBoardUrl)
    ? <AutodartsBoardControls serverUrl={serverUrl} browserBoardUrl={browserBoardUrl} disabled={busy} showHelp={false} />
    : null

  return (
    <main className="gamePage">
      <ScoringHeader title="Daily checkout" detail={view?.dateKey ?? dateKey} back="/daily-checkout" backLabel="Back to calendar" />
      <div className="gameGrid" data-entry={remaining !== 0}>
        <section className="scoreboard" aria-label="Checkout score">
          <div className="gamePlayers" data-solo="true">
            <article className="playerCard" data-current="true">
              <div className="scoreCardHeader"><strong className="scoreName">{remaining === 0 ? 'Checkout complete' : 'Remaining'}</strong><span className="scoreTurn">Double out</span></div>
              <div className="playerBigNum">{shownRemaining ?? '–'}</div>
              <div className="scoreMeta"><span>Target {view?.target ?? '–'}</span><span>{turns.length} visits</span><span>{turns.reduce((sum, t) => sum + t.dartsThrown, 0)} darts</span></div>
              {remaining !== 0 ? <div className="scoreCheckout" aria-live="polite">{hint ? <span>{hint}</span> : null}</div> : null}
            </article>
          </div>
          {remaining === 0 ? <div className="turnBanner" role="status">{busy ? 'Submitting result…' : submitted ? 'Result submitted' : 'Result not submitted'}</div> : null}
        </section>
        {remaining !== 0 ? <fieldset className="card turnEntry" disabled={busy || remaining == null || !view}>
          <legend className="srOnly">Enter visit</legend>
          <div className="entryDisplay"><span className="entryTitle">Enter visit</span><output className="entryScore">{enteredDarts.reduce((sum, dart) => sum + dartPoints(dart), 0)}</output></div>
          {boardState ? <div className="entryNote" role="status">
            {boardState.status === 'CONNECTED'
              ? boardVisit === 'SCORED' ? 'Darts removed. Visit scored.'
                : boardVisit === 'INTERRUPTED' ? 'Board capture interrupted. Submit this visit manually if needed.'
                  : boardVisit ? `${boardVisit} of 3 darts captured. Review, then remove them to score.` : 'Autodarts connected'
              : boardState.lastError ? (boardState.usesBrowserBoard ? boardErrorMessage(boardState.lastError, true) : boardState.lastError)
                : boardState.status === 'CONNECTING' ? 'Connecting to Autodarts…' : 'Autodarts disconnected'}
          </div> : null}
          {boardControls ? <div className="scoringInlineBoardTools">{boardControls}</div> : null}
          <DartKeypad darts={darts} revision={revision} onDartChange={(index, dart) => {
            const draft = dartsRef.current.slice()
            draft[index] = dart
            editDarts(draft)
          }} />
          <button className="btn btnPrimary entrySubmit" onClick={submitManualVisit}>Submit visit</button>
        </fieldset> : null}
      </div>

      <ScoringMenu>
        {boardControls ? <div className="scoringBoardTools" data-inline="true">
          <ScoringMenuSection title="Autodarts">{boardControls}</ScoringMenuSection>
        </div> : null}
        <ScoringMenuSection title="Run settings">
          <div className="row">
            <button className="btn" onClick={resetRun} disabled={busy || view == null}>Reset run</button>
            <button className="btn" onClick={() => void refresh()} disabled={busy || view == null}>Refresh leaderboards</button>
            {remaining === 0 && !submitted ? <button className="btn btnPrimary" disabled={busy} onClick={() => void submitResult(turns.reduce((sum, t) => sum + t.dartsThrown, 0))}>Retry result</button> : null}
          </div>
        </ScoringMenuSection>
        <ScoringMenuSection title="Visit history" hint={`${turns.length} this run`}>
        <div className="col">
          {turns.length < 1 ? <span className="pill">No visits yet</span> : null}
          {turns.map((t) => (
            <div key={t.visit} className="row">
              <span className="pill">Visit {t.visit}</span>
              <span className="pill">Darts: {t.darts.map((d) => dartLabel(d, 'S')).join(', ')}</span>
              <span className="pill">Entered: {t.entered}</span>
              <span className="pill">Applied: {t.applied}</span>
              <span className="pill">Thrown: {t.dartsThrown}</span>
              {t.checkedOutOnDart ? <span className="pill">Checkout dart: {t.checkedOutOnDart}</span> : null}
              {t.bust ? <span className="pill">Bust</span> : null}
              <span className="pill">Remaining: {t.remainingAfter}</span>
            </div>
          ))}
        </div>
        </ScoringMenuSection>

      <ScoringMenuSection title="Leaderboards">
      <div className="col">
        <div className="card" style={{ padding: 16 }}>
          <div style={{ fontSize: 16, marginBottom: 8 }}>Day leaderboard (Top 10)</div>
          <div className="col">
            {(view?.dayLeaderboardTop10 ?? []).length < 1 ? <span className="pill">No day results yet</span> : null}
            {(view?.dayLeaderboardTop10 ?? []).map((row) => (
              <div key={`d-${row.userId}-${row.rank}`} className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <span className="pill">#{row.rank}</span>
                <span className="pill">{row.displayName}</span>
                <span className="pill">{row.dartsUsed} darts</span>
              </div>
            ))}
            <span className="pill">You: {view?.yourDayStanding ? `#${view.yourDayStanding.rank} (${view.yourDayStanding.dartsUsed})` : '-'}</span>
          </div>
        </div>
        <div className="card" style={{ padding: 16 }}>
          <div style={{ fontSize: 16, marginBottom: 8 }}>Permanent best leaderboard (Top 10)</div>
          <div className="col">
            {(view?.bestLeaderboardTop10 ?? []).length < 1 ? <span className="pill">No best results yet</span> : null}
            {(view?.bestLeaderboardTop10 ?? []).map((row) => (
              <div key={`b-${row.userId}-${row.rank}`} className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <span className="pill">#{row.rank}</span>
                <span className="pill">{row.displayName}</span>
                <span className="pill">{row.dartsUsed} darts</span>
              </div>
            ))}
            <span className="pill">You: {view?.yourBestStanding ? `#${view.yourBestStanding.rank} (${view.yourBestStanding.dartsUsed})` : '-'}</span>
          </div>
        </div>
      </div>
      </ScoringMenuSection>
      </ScoringMenu>

      {error ? <div className="toast" role="alert">{error}</div> : null}
    </main>
  )
}

function dartPoints(d: Dart): number {
  if (!d || d.multiplier === 0) return 0
  return d.segment === 25 ? (d.multiplier === 2 ? 50 : 25) : d.segment * d.multiplier
}

function applyDailyVisit(remainingBefore: number, darts: Dart[]) {
  const applied = applyX01Turn({
    settings: {
      gameType: 'X01', startScore: remainingBefore, legsToWin: 1, setsEnabled: false, setsToWin: 0,
      doubleIn: false, doubleOut: true, masterOut: false,
    },
    remainingBefore,
    isInBefore: true,
    input: { mode: 'PER_DART', darts },
  })
  return {
    ...applied,
    dartsThrown: applied.checkoutDartIndex === null ? darts.length : applied.checkoutDartIndex + 1,
  }
}

async function loadView(
  serverUrl: string,
  dateKey: string,
  setView: (v: DailyView | null) => void,
  setRemaining: (v: number | null) => void,
  setError: (v: string | null) => void,
  signal?: AbortSignal,
) {
  const token = typeof window !== 'undefined' ? localStorage.getItem('dc_authToken') : null
  const res = await fetch(`${serverUrl}/api/daily-checkout?dateKey=${encodeURIComponent(dateKey)}`, {
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
    signal,
  })
  const data = await res.json().catch(() => null)
  if (signal?.aborted) return
  if (!res.ok || !data?.ok) {
    setView(null)
    setRemaining(null)
    setError(data?.message ?? 'Could not load daily checkout day')
    return
  }
  const target = Number(data.target)
  setView({
    dateKey: String(data.dateKey),
    target,
    dayLeaderboardTop10: Array.isArray(data.dayLeaderboardTop10) ? data.dayLeaderboardTop10 : [],
    bestLeaderboardTop10: Array.isArray(data.bestLeaderboardTop10) ? data.bestLeaderboardTop10 : [],
    yourDayStanding: data.yourDayStanding ?? null,
    yourBestStanding: data.yourBestStanding ?? null,
    dayEntriesCount: Number(data.dayEntriesCount ?? 0),
    bestEntriesCount: Number(data.bestEntriesCount ?? 0),
  })
  setRemaining(target)
  setError(null)
}
