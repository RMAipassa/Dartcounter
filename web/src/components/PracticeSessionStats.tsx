'use client'

import { useId, useRef } from 'react'
import type { PracticeMode, PracticePerformance } from '@/lib/types'
import Icon from './Icon'
import PracticeStatTiles from './PracticeStatTiles'

export default function PracticeSessionStats({ mode, stats }: {
  mode: PracticeMode
  stats: PracticePerformance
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
      </div>
    </dialog>
  </>
}
