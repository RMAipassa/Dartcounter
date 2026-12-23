'use client'

import { useEffect, useState } from 'react'
import type { Dart } from '@/lib/types'
import { dartLabel, type DartSlot } from '@/lib/dart-entry'

export default function DartKeypad({ darts, dartCursor: controlledCursor, setDartCursor: setControlledCursor, onDartChange, revision }: {
  darts: DartSlot[]
  dartCursor?: number
  setDartCursor?: (index: number) => void
  onDartChange: (index: number, dart: DartSlot) => void
  revision: number
}) {
  const [multiplier, setMultiplier] = useState<1 | 2 | 3>(1)
  const [localCursor, setLocalCursor] = useState(0)
  const cursor = controlledCursor ?? localCursor
  const setCursor = setControlledCursor ?? setLocalCursor

  useEffect(() => {
    if (!setControlledCursor) setLocalCursor(0)
    setMultiplier(1)
  }, [revision, setControlledCursor])

  function record(dart: Dart) {
    if (cursor >= darts.length) return
    onDartChange(cursor, dart)
    setCursor(cursor + 1)
    setMultiplier(1)
  }

  const full = cursor >= darts.length

  return (
    <div className="dartKeypad">
      {!setControlledCursor ? <div className="dartSlots" role="group" aria-label="Select a dart to edit">
        {darts.map((dart, index) => <button key={index} type="button" className="btn" aria-pressed={cursor === index} onClick={() => setCursor(index)}>Dart {index + 1}: {dart ? dartLabel(dart) : '–'}</button>)}
      </div> : null}
      <div className="multTabs" role="group" aria-label="Dart multiplier">
        {([[1, 'Single'], [2, 'Double'], [3, 'Treble']] as const).map(([value, label]) => (
          <button key={value} type="button" className="multTab" aria-pressed={multiplier === value} onClick={() => setMultiplier(value)}>{label}</button>
        ))}
      </div>
      <div className="segGrid" role="group" aria-label="Dart segment">
        {Array.from({ length: 20 }, (_, i) => i + 1).map((segment) => (
          <button key={segment} type="button" className="padKey" disabled={full} onClick={() => record({ segment, multiplier })}>{segment}</button>
        ))}
      </div>
      <div className="dartActions">
        <button className="btn" type="button" disabled={full} onClick={() => record({ segment: 25, multiplier: 2 })}>Bull 50</button>
        <button className="btn" type="button" disabled={full} onClick={() => record({ segment: 25, multiplier: 1 })}>Outer 25</button>
        <button className="btn" type="button" disabled={full} onClick={() => record({ segment: 0, multiplier: 0 })}>Miss</button>
        <button className="btn" type="button" disabled={cursor === 0} onClick={() => {
          const previous = cursor - 1
          onDartChange(previous, null)
          setCursor(previous)
        }}>Undo dart</button>
      </div>
    </div>
  )
}
