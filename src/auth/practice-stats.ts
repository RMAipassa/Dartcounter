import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { computePracticeResults, isTargetPractice, scaledRate, summarizePracticeResults, type PracticeLegResult, type PracticePerformance } from '../game/practice-stats'
import type { PracticeMode, X01MatchState } from '../game/types'
import { writeJsonAtomically } from '../store/json-file'

const directory = path.join(process.cwd(), 'data', 'practice-stats')
const accountId = z.string().regex(/^[A-Za-z0-9_-]+$/)
const sessionName = /^\d+-[A-Z0-9]{6}\.json$/
const count = z.number().int().nonnegative()
const targetSchema = z.object({ segment: count, attempts: count, hits: count })
const legSchema: z.ZodType<PracticeLegResult> = z.object({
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

type PracticeSession = z.infer<typeof sessionSchema>

type PracticeModeStats = {
  allTime: PracticePerformance['totals'] & { sessions: number }
  targets: PracticePerformance['targets']
  recent: Array<Omit<PracticeLegResult, 'targets'> & {
    id: string
    threeDartAvg: number | null
    targetHits: number
    hitRate: number | null
  }>
}

export type PracticeStatsView = Record<PracticeMode, PracticeModeStats>

export function savePracticeStats(userId: string, roomCode: string, createdAt: number, match: X01MatchState): void {
  const session = computePracticeResults(match)
  if (!session) return

  const sessionId = `${createdAt}-${roomCode}.json`
  if (!sessionName.test(sessionId)) throw new Error('Invalid practice session ID')
  const file = path.join(directory, accountId.parse(userId), sessionId)

  // Each save replaces the same session, so undo, reconnects and later legs don't duplicate totals.
  if (session.legs.length === 0) rmSync(file, { force: true })
  else writeJsonAtomically(file, session)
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
    X01: summarizeMode(byMode.X01, 'X01'),
    RANDOM_CHECKOUT: summarizeMode(byMode.RANDOM_CHECKOUT, 'RANDOM_CHECKOUT'),
    DOUBLES: summarizeMode(byMode.DOUBLES, 'DOUBLES'),
    TRIPLES: summarizeMode(byMode.TRIPLES, 'TRIPLES'),
  }
}

function summarizeMode(sessions: Array<PracticeSession & { id: string }>, mode: PracticeMode): PracticeModeStats {
  const targetPractice = isTargetPractice(mode)
  const legs = sessions.flatMap((session) => session.legs.map((leg) => ({ ...leg, id: `${session.id}:${leg.legNumber}` })))
  const { totals, targets } = summarizePracticeResults(legs, mode)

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
    allTime: { sessions: sessions.length, ...totals },
    targets,
    recent,
  }
}
