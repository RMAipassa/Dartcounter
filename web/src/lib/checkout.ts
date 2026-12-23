import type { Dart } from './types'
import { DOUBLE_OUT_CHART } from './double-out-chart'
import { dartLabel } from './dart-entry'

export type OutRule = 'ANY' | 'DOUBLE' | 'MASTER'

export type CheckoutSuggestion = {
  darts: Dart[]
  labels: string[]
}

function dartPoints(d: Dart): number {
  if (d.multiplier === 0) return 0
  if (d.segment === 25) return d.multiplier === 2 ? 50 : 25
  return d.segment * d.multiplier
}

function isFinishingDart(d: Dart, outRule: OutRule): boolean {
  if (outRule === 'DOUBLE') return d.multiplier === 2
  if (outRule === 'MASTER') return d.multiplier === 2 || d.multiplier === 3
  return true
}

function allDarts(): Dart[] {
  const out: Dart[] = []
  for (let seg = 1; seg <= 20; seg++) {
    out.push({ segment: seg, multiplier: 1 })
    out.push({ segment: seg, multiplier: 2 })
    out.push({ segment: seg, multiplier: 3 })
  }
  out.push({ segment: 25, multiplier: 1 })
  out.push({ segment: 25, multiplier: 2 })
  return out
}

const DARTS = allDarts()
const DARTS_BY_LABEL = new Map(DARTS.map((dart) => [dartLabel(dart, 'S'), dart]))
const DARTS_BY_POINTS = new Map<number, Dart[]>()
for (const dart of DARTS) {
  const points = dartPoints(dart)
  const hits = DARTS_BY_POINTS.get(points) ?? []
  hits.push(dart)
  DARTS_BY_POINTS.set(points, hits)
}

const FINISH_PREF: Dart[] = [
  { segment: 20, multiplier: 2 },
  { segment: 16, multiplier: 2 },
  { segment: 18, multiplier: 2 },
  { segment: 12, multiplier: 2 },
  { segment: 10, multiplier: 2 },
  { segment: 8, multiplier: 2 },
  { segment: 6, multiplier: 2 },
  { segment: 4, multiplier: 2 },
  { segment: 2, multiplier: 2 },
  { segment: 25, multiplier: 2 },
]

function finishPrefIndex(d: Dart): number {
  const idx = FINISH_PREF.findIndex((x) => x.segment === d.segment && x.multiplier === d.multiplier)
  return idx === -1 ? 999 : idx
}

function preFinishDartPenalty(path: Dart[]): number {
  if (path.length <= 1) return 0
  let penalty = 0
  for (let i = 0; i < path.length - 1; i++) {
    const d = path[i]
    if (d.multiplier === 3) penalty += 0
    else if (d.multiplier === 1) penalty += 2
    else if (d.multiplier === 2) penalty += 5
    else penalty += 3
  }
  return penalty
}

function chartCheckout(remaining: number, outRule: OutRule): CheckoutSuggestion | null {
  const route = outRule === 'DOUBLE' ? DOUBLE_OUT_CHART[remaining] : undefined
  if (!route) return null

  const labels = route.split(' ')
  const darts = labels.map((label) => DARTS_BY_LABEL.get(label))
  return darts.every((dart) => dart !== undefined) ? { darts, labels } : null
}

export function suggestCheckout(args: {
  remaining: number
  outRule: OutRule
  maxDarts?: number
}): CheckoutSuggestion | null {
  const remaining = args.remaining
  if (!Number.isFinite(remaining) || remaining <= 0 || remaining > checkoutLimit(args.outRule) ||
      (remaining === 1 && args.outRule !== 'ANY')) return null

  const maxDarts = Math.min(3, args.maxDarts ?? 3)
  const outRule = args.outRule
  const chart = chartCheckout(remaining, outRule)
  if (chart && chart.darts.length <= maxDarts) return chart

  const results: Dart[][] = []

  function dfs(need: number, left: number, path: Dart[]) {
    if (left === 1) {
      for (const dart of DARTS_BY_POINTS.get(need) ?? []) {
        if (isFinishingDart(dart, outRule)) results.push([...path, dart])
      }
      return
    }
    for (const d of DARTS) {
      const pts = dartPoints(d)
      if (pts < need) dfs(need - pts, left - 1, [...path, d])
    }
  }

  for (let n = 1; n <= maxDarts && results.length === 0; n++) dfs(remaining, n, [])
  if (results.length === 0) return null

  results.sort((a, b) => {
    // Prefer not using doubles before the finishing dart
    // (e.g. prefer T16 D12 over D16 D20 on 72)
    const aPenalty = preFinishDartPenalty(a)
    const bPenalty = preFinishDartPenalty(b)
    if (aPenalty !== bPenalty) return aPenalty - bPenalty

    // Prefer good doubles
    const af = a[a.length - 1]
    const bf = b[b.length - 1]
    const ap = finishPrefIndex(af)
    const bp = finishPrefIndex(bf)
    if (ap !== bp) return ap - bp

    // Prefer higher early scoring
    const av0 = dartPoints(a[0])
    const bv0 = dartPoints(b[0])
    if (av0 !== bv0) return bv0 - av0
    const av1 = a[1] ? dartPoints(a[1]) : 0
    const bv1 = b[1] ? dartPoints(b[1]) : 0
    if (av1 !== bv1) return bv1 - av1

    return 0
  })

  const best = results[0]
  return {
    darts: best,
    labels: best.map((dart) => dartLabel(dart, 'S')),
  }
}

function checkoutLimit(outRule: OutRule): number {
  return outRule === 'DOUBLE' ? 170 : 180
}

export function visitCheckoutHint(remainingBefore: number, outRule: OutRule, darts: Dart[], isInBefore = true): string | null {
  const dartsLeft = 3 - darts.length
  if (dartsLeft <= 0) return null

  let remaining = remainingBefore
  let isIn = isInBefore
  let route: Dart[] = []

  // Replay the draft so editing or undoing an earlier dart restores the route it would have shown.
  for (const [index, dart] of darts.entries()) {
    if (!isIn && dart.multiplier !== 2) continue
    if (isIn && route.length === 0) {
      route = suggestCheckout({ remaining, outRule, maxDarts: 3 - index })?.darts ?? []
    }

    isIn = true
    remaining -= dartPoints(dart)
    const [target, ...rest] = route
    route = target?.segment === dart.segment && target.multiplier === dart.multiplier ? rest : []
  }

  if (!isIn || remaining <= 0) return null
  return route.length
    ? `Checkout: ${route.map((dart) => dartLabel(dart, 'S')).join(' → ')}`
    : checkoutHint(remaining, outRule, dartsLeft)
}

export function checkoutHint(remaining: number, outRule: OutRule, dartsLeft: number): string | null {
  if (!dartsLeft || remaining <= 0 || remaining > checkoutLimit(outRule) + 60) return null
  const finish = suggestCheckout({ remaining, outRule, maxDarts: dartsLeft })
  if (finish) return `Checkout: ${finish.labels.join(' → ')}`

  const chart = chartCheckout(remaining, outRule)
  if (chart) {
    const leave = remaining - dartPoints(chart.darts[0])
    return `Setup: ${chart.labels[0]} → ${leave} left`
  }

  // For scores that aren't on the chart, try to leave a finish for the next visit.
  const setups = DARTS.flatMap((dart) => {
    const leave = remaining - dartPoints(dart)
    const nextFinish = suggestCheckout({ remaining: leave, outRule })
    return nextFinish ? [{ dart, leave, nextFinish: nextFinish.darts }] : []
  })
  setups.sort((a, b) =>
    a.nextFinish.length - b.nextFinish.length ||
    Number(a.dart.multiplier !== 1) - Number(b.dart.multiplier !== 1) ||
    finishPrefIndex(a.nextFinish[a.nextFinish.length - 1]) - finishPrefIndex(b.nextFinish[b.nextFinish.length - 1]) ||
    a.leave - b.leave,
  )
  const setup = setups[0]
  return setup ? `Setup: ${dartLabel(setup.dart, 'S')} → ${setup.leave} left` : null
}
