import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { computePracticeResults, isTargetPractice, scaledRate, summarizePracticeResults, type PracticeLegResult, type PracticePerformance } from '../game/practice-stats'
import type { PracticeMode } from '../game/types'
import type { SavedMatch } from '../store/saved-matches'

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

export function getPracticeStats(userId: string, rooms: ReadonlyArray<Pick<SavedMatch, 'code' | 'createdAt' | 'match'>>): PracticeStatsView {
  const folder = path.join(directory, accountId.parse(userId))
  const sessions = new Map<string, PracticeSession>()
  // Sessions from before practice rooms were saved only have a stats file.
  if (existsSync(folder)) {
    for (const file of readdirSync(folder, { withFileTypes: true })) {
      if (!file.isFile() || !sessionName.test(file.name)) continue
      try {
        const session = sessionSchema.parse(JSON.parse(readFileSync(path.join(folder, file.name), 'utf8')))
        sessions.set(file.name, session)
      } catch {
        console.warn(`[practice] Could not read practice stats ${file.name}`)
      }
    }
  }

  // Build stats from the same saved turns used to restore the room, including undos.
  for (const room of rooms) {
    const id = `${room.createdAt}-${room.code}.json`
    const session = computePracticeResults(room.match)
    if (session?.legs.length) sessions.set(id, session)
    else sessions.delete(id)
  }

  const byMode: Record<PracticeMode, Array<PracticeSession & { id: string }>> = {
    X01: [], RANDOM_CHECKOUT: [], DOUBLES: [], TRIPLES: [],
  }
  for (const [id, session] of sessions) byMode[session.mode].push({ ...session, id })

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
