import type { PracticeMode } from '@/lib/types'
import { isTargetPractice, scaledRate, type PracticePerformance } from '../../../src/game/practice-stats'
import FactTiles from './FactTiles'

export function practiceTargetLabel(mode: PracticeMode, segment: number): string {
  return segment === 25 ? '50 (double bull)' : `${mode === 'DOUBLES' ? 'D' : 'T'}${segment}`
}

export default function PracticeStatTiles({ mode, performance, sessions }: {
  mode: PracticeMode
  performance: PracticePerformance
  sessions?: number
}) {
  const targetPractice = isTargetPractice(mode)
  const { totals, targets } = performance
  const facts: Array<[string, string | number]> = []
  if (sessions !== undefined) facts.push(['Sessions', sessions])
  if (mode === 'X01') facts.push(['Completed legs', totals.completed])
  if (mode === 'RANDOM_CHECKOUT') facts.push(['Completed checkouts', totals.completed])
  if (targetPractice && sessions !== undefined) facts.push(['Completed runs', totals.completed])
  facts.push(['Visits', totals.visits], ['Darts thrown', totals.dartsThrown])
  if (targetPractice) {
    facts.push(['Targets hit', totals.targetHits], ['Hit rate', percent(totals.hitRate)])
  } else {
    facts.push(
      ['3-dart average', totals.threeDartAvg ?? '–'],
      ['Highest visit', totals.highestVisit ?? '–'],
      ['Highest checkout', totals.highestFinish ?? '–'],
    )
  }

  return <>
    <FactTiles facts={facts} />
    {targets.length > 0 ? <div className="col">
      <h3 className="sectionSubheading">Hit rate by target</h3>
      <FactTiles facts={targets.map(({ segment, hits, attempts }) => [
        practiceTargetLabel(mode, segment), `${hits}/${attempts} · ${percent(scaledRate(hits, attempts, 100))}`,
      ])} />
    </div> : null}
  </>
}

function percent(value: number | null): string {
  return value === null ? '–' : `${value}%`
}
