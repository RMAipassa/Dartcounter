import { applyAroundTurn } from './around'
import { applyPracticeTurn } from './practice'
import { applyX01Turn } from './x01'
import type { GameSettings, TurnInput } from './types'

export function applyMatchTurn(args: {
  settings: GameSettings
  remainingBefore: number
  isInBefore: boolean
  input: TurnInput
  legMeta: { setNumber: number; legNumber: number }
}) {
  const { settings, remainingBefore, isInBefore, input, legMeta } = args
  if (settings.gameType === 'PRACTICE') {
    return applyPracticeTurn({ settings, stateBefore: { remaining: remainingBefore, isIn: isInBefore }, input, legMeta })
  }
  if (settings.gameType === 'AROUND') {
    return applyAroundTurn({ settings, targetBefore: remainingBefore, input })
  }
  return applyX01Turn({ settings, remainingBefore, isInBefore, input })
}
