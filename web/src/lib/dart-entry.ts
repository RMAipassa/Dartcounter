import type { Dart } from './types'

export function toEditorDarts(darts: Dart[]): Dart[] {
  const slots = darts.slice(0, 3)
  while (slots.length < 3) slots.push({ segment: 0, multiplier: 0 })
  return slots
}

export function reviewedVisit(darts: Dart[], detectedCount: number): Dart[] {
  // Untouched empty slots aren't throws. Include an extra dart if the player entered it.
  let count = darts.length
  while (count > detectedCount && darts[count - 1].multiplier === 0) count--
  return darts.slice(0, count)
}
