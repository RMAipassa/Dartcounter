require('tsx/cjs')

const assert = require('node:assert/strict')
const { test } = require('node:test')
const { checkoutHint, suggestCheckout, visitCheckoutHint } = require('../web/src/lib/checkout.ts')
const { DOUBLE_OUT_CHART } = require('../web/src/lib/double-out-chart.ts')

test('double-out hints use standard chart routes when they fit the darts in hand', () => {
  assert.equal(checkoutHint(5, 'DOUBLE', 3), 'Checkout: S1 → D2')
  assert.equal(checkoutHint(60, 'DOUBLE', 2), 'Checkout: S20 → D20')
  assert.equal(checkoutHint(65, 'DOUBLE', 2), 'Checkout: 25 → D20')
  assert.equal(checkoutHint(50, 'DOUBLE', 1), 'Checkout: 50')
  assert.equal(checkoutHint(72, 'DOUBLE', 3), 'Checkout: T16 → D12')
  assert.equal(checkoutHint(72, 'DOUBLE', 2), 'Checkout: T16 → D12')
  assert.equal(checkoutHint(72, 'DOUBLE', 1), 'Setup: T16 → 24 left')
  assert.equal(checkoutHint(24, 'DOUBLE', 3), 'Checkout: D12')
  assert.equal(checkoutHint(110, 'DOUBLE', 3), 'Checkout: T20 → S18 → D16')
  assert.equal(checkoutHint(110, 'DOUBLE', 2), 'Checkout: T20 → 50')
  assert.equal(checkoutHint(5, 'DOUBLE', 1), 'Setup: S1 → 4 left')
  assert.equal(checkoutHint(5, 'DOUBLE', 0), null)
  assert.equal(checkoutHint(5, 'ANY', 1), 'Checkout: S5')
  assert.equal(checkoutHint(180, 'MASTER', 3), 'Checkout: T20 → T20 → T20')
})

test('the chart covers all legal double-outs and every route scores exactly the target', () => {
  const bogeys = new Set([159, 162, 163, 165, 166, 168, 169])
  for (let remaining = 2; remaining <= 170; remaining++) {
    const route = suggestCheckout({ remaining, outRule: 'DOUBLE' })
    if (bogeys.has(remaining)) {
      assert.equal(route, null, String(remaining))
      continue
    }

    assert.ok(route, String(remaining))
    assert.equal(route.labels.join(' '), DOUBLE_OUT_CHART[remaining], String(remaining))
    assert.ok(route.darts.length >= 1 && route.darts.length <= 3, String(remaining))
    assert.equal(route.darts.at(-1).multiplier, 2, String(remaining))
    const points = route.darts.reduce((sum, dart) => sum + dart.segment * dart.multiplier, 0)
    assert.equal(points, remaining)
  }
})

test('checkout hints follow the chosen route until a dart misses its target', () => {
  const treble19 = { segment: 19, multiplier: 3 }
  const single19 = { segment: 19, multiplier: 1 }
  const miss = { segment: 0, multiplier: 0 }

  assert.equal(visitCheckoutHint(126, 'DOUBLE', []), 'Checkout: T19 → T19 → D6')
  assert.equal(visitCheckoutHint(126, 'DOUBLE', [treble19]), 'Checkout: T19 → D6')
  assert.equal(visitCheckoutHint(126, 'DOUBLE', [treble19, treble19]), 'Checkout: D6')
  assert.equal(visitCheckoutHint(126, 'DOUBLE', [treble19, miss]), 'Setup: T15 → 24 left')
  assert.equal(visitCheckoutHint(126, 'DOUBLE', [single19]), 'Checkout: T19 → 50')
  assert.equal(visitCheckoutHint(126, 'DOUBLE', [single19, treble19]), 'Checkout: 50')
})

test('double-in visits only get a checkout route after opening on a double', () => {
  const treble20 = { segment: 20, multiplier: 3 }
  const double16 = { segment: 16, multiplier: 2 }
  assert.equal(visitCheckoutHint(92, 'DOUBLE', [treble20], false), null)
  assert.equal(visitCheckoutHint(92, 'DOUBLE', [treble20, double16], false), 'Setup: S20 → 40 left')
})
