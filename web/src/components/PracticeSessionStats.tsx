'use client'

import { useId, useRef } from 'react'
import type { PracticeMode, PracticeSessionStats as SessionStats } from '@/lib/types'
import FactTiles from './FactTiles'
import Icon from './Icon'
import PracticeStatTiles from './PracticeStatTiles'

export default function PracticeSessionStats({ mode, stats }: {
  mode: PracticeMode
  stats: SessionStats
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const headingId = useId()

  return <>
    <button type="button" className="btn" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
      Session stats
    </button>
    <dialog className="menuPanel" ref={dialog} aria-labelledby={headingId} onClick={(event) => {
      if (event.target === event.currentTarget) event.currentTarget.close()
    }}>
      <div className="menuContent col">
        <div className="row spread">
          <h2 className="sectionTitle" id={headingId}>Practice session stats</h2>
          <button type="button" className="btn iconButton" aria-label="Close session stats" onClick={() => dialog.current?.close()}><Icon name="close" /></button>
        </div>
        <p className="help sectionMuted">{stats.totals.visits
          ? 'Confirmed visits in this session.'
          : 'Submit your first visit to see your session stats.'}</p>
        <PracticeStatTiles mode={mode} performance={stats} />
        {stats.legs?.length ? <div className="col">
          <h3 className="sectionSubheading">Stats by leg</h3>
          {stats.legs.slice().reverse().map((leg) => (
            <details className="card scoringMenuSection" key={leg.legNumber}>
              <summary>Leg {leg.legNumber} <small>
                {leg.completed ? 'Completed' : 'In progress'} · {leg.threeDartAvg ?? '–'} avg
              </small></summary>
              <div className="scoringMenuBody">
                <FactTiles facts={[
                  ['3-dart average', leg.threeDartAvg ?? '–'],
                  ['Visits', leg.visits],
                  ['Darts thrown', leg.dartsThrown],
                  ['Highest visit', leg.highestVisit],
                  leg.completed ? ['Checkout', leg.finish ?? '–'] : ['Points left', leg.remaining],
                ]} />
              </div>
            </details>
          ))}
        </div> : null}
      </div>
    </dialog>
  </>
}
