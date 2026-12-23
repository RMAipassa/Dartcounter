import { applyPracticeTurn, computePracticeLegSnapshot } from './practice'
import type { PracticeMode, PracticeSettings, X01LegSnapshot, X01MatchState } from './types'

export type PracticeTargetStats = { segment: number; attempts: number; hits: number }

export type PracticeLegResult = {
  legNumber: number
  updatedAt: number
  startScore: number
  remaining: number
  completed: boolean
  visits: number
  dartsThrown: number
  pointsScored: number
  highestVisit: number
  finish: number | null
  targets: PracticeTargetStats[]
}

export type PracticePerformance = {
  totals: {
    visits: number
    completed: number
    dartsThrown: number
    threeDartAvg: number | null
    highestVisit: number | null
    highestFinish: number | null
    targetHits: number
    hitRate: number | null
  }
  targets: PracticeTargetStats[]
}

type PracticeLegStats = Pick<PracticeLegResult,
  'legNumber' | 'remaining' | 'completed' | 'visits' | 'dartsThrown' | 'highestVisit' | 'finish'
> & { threeDartAvg: number | null }

export type PracticeSessionStats = PracticePerformance & { legs: PracticeLegStats[] }

export function isTargetPractice(mode: PracticeMode): boolean {
  return mode === 'DOUBLES' || mode === 'TRIPLES'
}

export function computePracticeResults(match: X01MatchState, currentLeg?: X01LegSnapshot) {
  const { settings, players } = match
  if (settings.gameType !== 'PRACTICE' || players.length !== 1) return null

  const legs = match.legs.flatMap((leg, index) => {
    if (leg.turns.length === 0) return []
    const snapshot = index === match.currentLegIndex && currentLeg
      ? currentLeg
      : computePracticeLegSnapshot({ ...leg, settings, players })
    return [summarizeLeg(snapshot, settings)]
  })
  return { mode: settings.practiceMode, legs }
}

function summarizeLeg(leg: X01LegSnapshot, settings: PracticeSettings): PracticeLegResult {
  const targetPractice = isTargetPractice(settings.practiceMode)
  const targets = new Map<number, PracticeTargetStats>()
  let dartsThrown = 0
  let pointsScored = 0
  let highestVisit = 0

  for (const turn of leg.turns) {
    const darts = turn.input.darts
    const thrown = turn.checkoutDartIndex === null ? darts?.length ?? 3 : turn.checkoutDartIndex + 1
    dartsThrown += thrown
    pointsScored += turn.scoreTotal
    highestVisit = Math.max(highestVisit, turn.scoreTotal)

    if (targetPractice && darts) {
      let segment = turn.remainingBefore
      for (const dart of darts.slice(0, thrown)) {
        const stats = targets.get(segment) ?? { segment, attempts: 0, hits: 0 }
        const next = applyPracticeTurn({
          settings,
          stateBefore: { remaining: segment, isIn: true },
          input: { mode: 'PER_DART', darts: [dart] },
          legMeta: leg,
        }).remainingAfter
        stats.attempts += 1
        if (next !== segment) stats.hits += 1
        targets.set(segment, stats)
        segment = next
      }
    }
  }

  const last = leg.turns[leg.turns.length - 1]
  return {
    legNumber: leg.legNumber,
    updatedAt: last.createdAt,
    startScore: leg.turns[0].remainingBefore,
    remaining: last.remainingAfter,
    completed: last.didCheckout,
    visits: leg.turns.length,
    dartsThrown,
    pointsScored,
    highestVisit,
    finish: !targetPractice && last.didCheckout ? last.remainingBefore : null,
    targets: [...targets.values()],
  }
}

export function summarizePracticeResults(legs: PracticeLegResult[], mode: PracticeMode): PracticePerformance {
  const targetPractice = isTargetPractice(mode)
  const targets = new Map<number, PracticeTargetStats>()
  let visits = 0
  let dartsThrown = 0
  let completed = 0
  let pointsScored = 0
  let highestVisit = 0
  let highestFinish = 0
  let targetHits = 0

  for (const leg of legs) {
    visits += leg.visits
    dartsThrown += leg.dartsThrown
    if (leg.completed) completed += 1
    pointsScored += leg.pointsScored
    highestVisit = Math.max(highestVisit, leg.highestVisit)
    highestFinish = Math.max(highestFinish, leg.finish ?? 0)
    for (const entry of leg.targets) {
      const current = targets.get(entry.segment) ?? { segment: entry.segment, attempts: 0, hits: 0 }
      current.attempts += entry.attempts
      current.hits += entry.hits
      targetHits += entry.hits
      targets.set(entry.segment, current)
    }
  }

  return {
    totals: {
      visits,
      completed,
      dartsThrown,
      threeDartAvg: targetPractice ? null : scaledRate(pointsScored, dartsThrown, 3),
      highestVisit: !targetPractice && visits > 0 ? highestVisit : null,
      highestFinish: highestFinish || null,
      targetHits,
      hitRate: targetPractice ? scaledRate(targetHits, dartsThrown, 100) : null,
    },
    targets: [...targets.values()].sort((a, b) => a.segment - b.segment),
  }
}

export function summarizePracticeSession(legs: PracticeLegResult[], mode: PracticeMode): PracticeSessionStats {
  const performance = summarizePracticeResults(legs, mode)
  return {
    ...performance,
    legs: mode === 'X01' ? legs.map((leg) => ({
      legNumber: leg.legNumber,
      remaining: leg.remaining,
      completed: leg.completed,
      visits: leg.visits,
      dartsThrown: leg.dartsThrown,
      highestVisit: leg.highestVisit,
      finish: leg.finish,
      threeDartAvg: scaledRate(leg.pointsScored, leg.dartsThrown, 3),
    })) : [],
  }
}

export function scaledRate(value: number, total: number, scale: number): number | null {
  return total > 0 ? Number((value / total * scale).toFixed(2)) : null
}
