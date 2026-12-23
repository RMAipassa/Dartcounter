import type { Dart } from './types'

export type DartSlot = Dart | null

export function dartLabel(dart: Dart, singlePrefix: '' | 'S' = ''): string {
  if (dart.multiplier === 0) return 'Miss'
  if (dart.segment === 25) return dart.multiplier === 2 ? '50' : '25'
  const prefix = dart.multiplier === 3 ? 'T' : dart.multiplier === 2 ? 'D' : singlePrefix
  return `${prefix}${dart.segment}`
}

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
