import type { Dart } from './types'

export type DartSlot = Dart | null

export function toEditorDarts(darts: Dart[]): DartSlot[] {
  const slots: DartSlot[] = darts.slice(0, 3)
  while (slots.length < 3) slots.push(null)
  return slots
}

export function visitDarts(slots: DartSlot[], minimumCount = 0): Dart[] {
  // An explicit miss still uses a dart. Ignore trailing slots that haven't been entered.
  let count = slots.length
  while (count > minimumCount && slots[count - 1] === null) count--
  return slots.slice(0, count).map((dart) => dart ?? { segment: 0, multiplier: 0 })
}
