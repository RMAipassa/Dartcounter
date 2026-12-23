import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { applyPracticeTurn, computePracticeLegSnapshot } from '../game/practice'
import type { PracticeMode, PracticeSettings, X01LegSnapshot, X01MatchState } from '../game/types'
import { writeJsonAtomically } from '../store/json-file'

const directory = path.join(process.cwd(), 'data', 'practice-stats')
const accountId = z.string().regex(/^[A-Za-z0-9_-]+$/)
const sessionName = /^\d+-[A-Z0-9]{6}\.json$/
const count = z.number().int().nonnegative()
const targetSchema = z.object({ segment: count, attempts: count, hits: count })
const legSchema = z.object({
  legNumber: count,
  updatedAt: count,
  startScore: count,
  remaining: count,
  completed: z.boolean(),
  visits: count,
  dartsThrown: count,
  pointsScored: count,
  highestVisit: count,
  finish: count.nullable(),
  targets: z.array(targetSchema),
})
const sessionSchema = z.object({
  mode: z.enum(['X01', 'RANDOM_CHECKOUT', 'DOUBLES', 'TRIPLES']),
  legs: z.array(legSchema),
})

type PracticeLeg = z.infer<typeof legSchema>
type TargetStats = z.infer<typeof targetSchema>
type PracticeSession = z.infer<typeof sessionSchema>

type PracticeModeStats = {
  allTime: {
    sessions: number
    visits: number
    completed: number
    dartsThrown: number
    threeDartAvg: number | null
    highestVisit: number | null
    highestFinish: number | null
    targetHits: number
    hitRate: number | null
  }
  targets: TargetStats[]
  recent: Array<Omit<PracticeLeg, 'targets'> & {
    id: string
    threeDartAvg: number | null
    targetHits: number
    hitRate: number | null
  }>
}

export type PracticeStatsView = Record<PracticeMode, PracticeModeStats>

function isTargetPractice(mode: PracticeMode): boolean {
  return mode === 'DOUBLES' || mode === 'TRIPLES'
}

export function savePracticeStats(userId: string, roomCode: string, createdAt: number, match: X01MatchState): void {
  const { settings, players } = match
  if (settings.gameType !== 'PRACTICE' || players.length !== 1) return

  const sessionId = `${createdAt}-${roomCode}.json`
  if (!sessionName.test(sessionId)) throw new Error('Invalid practice session ID')
  const file = path.join(directory, accountId.parse(userId), sessionId)
  const legs = match.legs.filter((leg) => leg.turns.length > 0).map((leg) => {
    const snapshot = computePracticeLegSnapshot({ ...leg, settings, players })
    return summarizeLeg(snapshot, settings)
  })

  // Each save replaces the same session, so undo, reconnects and later legs don't duplicate totals.
  if (legs.length === 0) rmSync(file, { force: true })
  else writeJsonAtomically(file, { mode: settings.practiceMode, legs } satisfies PracticeSession)
}

function summarizeLeg(leg: X01LegSnapshot, settings: PracticeSettings): PracticeLeg {
  const targetPractice = isTargetPractice(settings.practiceMode)
  const targets = new Map<number, TargetStats>()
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

export function getPracticeStats(userId: string): PracticeStatsView {
  const folder = path.join(directory, accountId.parse(userId))
  const byMode: Record<PracticeMode, Array<PracticeSession & { id: string }>> = {
    X01: [], RANDOM_CHECKOUT: [], DOUBLES: [], TRIPLES: [],
  }
  if (existsSync(folder)) {
    for (const file of readdirSync(folder, { withFileTypes: true })) {
      if (!file.isFile() || !sessionName.test(file.name)) continue
      try {
        const session = sessionSchema.parse(JSON.parse(readFileSync(path.join(folder, file.name), 'utf8')))
        byMode[session.mode].push({ ...session, id: file.name })
      } catch {
        console.warn(`[practice] Could not read practice stats ${file.name}`)
      }
    }
  }

  return {
    X01: summarizeMode(byMode.X01, false),
    RANDOM_CHECKOUT: summarizeMode(byMode.RANDOM_CHECKOUT, false),
    DOUBLES: summarizeMode(byMode.DOUBLES, true),
    TRIPLES: summarizeMode(byMode.TRIPLES, true),
  }
}

function summarizeMode(sessions: Array<PracticeSession & { id: string }>, targetPractice: boolean): PracticeModeStats {
  const targets = new Map<number, TargetStats>()
  const legs = sessions.flatMap((session) => session.legs.map((leg) => ({ ...leg, id: `${session.id}:${leg.legNumber}` })))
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

  const recent = legs.sort((a, b) => b.updatedAt - a.updatedAt || b.legNumber - a.legNumber).slice(0, 10)
    .map(({ targets, ...leg }) => {
      const hits = targets.reduce((sum, target) => sum + target.hits, 0)
      return {
        ...leg,
        threeDartAvg: targetPractice ? null : scaledRate(leg.pointsScored, leg.dartsThrown, 3),
        targetHits: hits,
        hitRate: targetPractice ? scaledRate(hits, leg.dartsThrown, 100) : null,
      }
    })

  return {
    allTime: {
      sessions: sessions.length,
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
    recent,
  }
}

function scaledRate(value: number, total: number, scale: number): number | null {
  return total > 0 ? Number((value / total * scale).toFixed(2)) : null
}
