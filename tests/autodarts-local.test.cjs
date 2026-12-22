const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { on, once } = require('node:events')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { createServer } = require('node:http')
const { createRequire } = require('node:module')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

const root = path.resolve(__dirname, '..')
const { io } = createRequire(path.join(root, 'web', 'package.json'))('socket.io-client')

test('captures real-board visits through an external bridge', { timeout: 15_000 }, (t) => exerciseBoard(t, 'bridge'))
test('a player requests a board through the public URL and scores after host approval', { timeout: 15_000 }, (t) => exerciseBoard(t, 'settings'))

async function exerciseBoard(t, source) {
  const cwd = await mkdtemp(path.join(process.env.DARTCOUNTER_TEST_TMPDIR || os.tmpdir(), 'dartcounter-autodarts-'))
  const processes = []
  let board
  let socket
  t.after(async () => {
    socket?.close()
    await Promise.all(processes.map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return
      const exited = once(child, 'exit')
      child.kill()
      await exited
    }))
    if (board) await new Promise((resolve) => board.close(resolve))
    await rm(cwd, { recursive: true, force: true })
  })

  async function start(file, env) {
    const child = spawn(process.execPath, [path.join(root, 'dist', file)], {
      cwd, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'],
    })
    processes.push(child)
    let output = ''
    for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
      output += chunk
      const port = output.match(/listening on :(\d+)/)?.[1]
      if (port) return `http://127.0.0.1:${port}`
    }
    throw new Error(`${file} exited before listening`)
  }

  const dart = { segment: { number: 20, multiplier: 3 } }
  let state = { running: true, numThrows: 1, throws: [dart] }
  board = createServer((req, res) => {
    assert.equal(req.method, 'GET')
    assert.equal(req.url, '/api/state')
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(state))
  }).listen(0, '127.0.0.1')
  await once(board, 'listening')

  const boardUrl = `http://127.0.0.1:${board.address().port}`
  const bridgeUrl = source === 'bridge'
    ? await start('bridge/autodarts-bridge.js', {
        BRIDGE_PORT: '0',
        BRIDGE_HOST: '127.0.0.1',
        BRIDGE_TOKEN: '',
        BRIDGE_MODE: 'REAL',
        BRIDGE_BOARD_URL: boardUrl,
        BRIDGE_BOARD_ID: 'local-board',
        BRIDGE_BOARD_KEY: 'test-pairing-key',
      })
    : null
  const serverUrl = await start('server.js', {
    PORT: '0', ENABLE_NEXT: 'false', SMTP_HOST: '', ADMIN_USER_IDS: '', ADMIN_EMAILS: '',
    AUTODARTS_ENABLED: 'true', AUTODARTS_MODE: bridgeUrl ? 'REAL' : 'MOCK',
    AUTODARTS_BRIDGE_BASE: bridgeUrl ?? 'http://127.0.0.1:1', AUTODARTS_BRIDGE_TOKEN: '', AUTODARTS_BRIDGE_POLL_MS: '50',
  })

  async function post(url, body, token, additionalHeaders) {
    const headers = { 'content-type': 'application/json', ...additionalHeaders }
    if (token) headers.authorization = `Bearer ${token}`
    const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
    return response.json()
  }

  const login = await post(`${serverUrl}/api/auth/register`, { email: 'player@example.test', password: 'autodarts-test-01' })
  assert.equal(login.ok, true)
  const boardSettings = `${serverUrl}/api/auth/autodarts-board`
  if (bridgeUrl) {
    const rejected = await post(`${bridgeUrl}/api/session/connect`, { deviceId: 'local-board', token: 'wrong-key' })
    assert.equal(rejected.message, 'BRIDGE_BOARD_PAIRING_MISMATCH')
    assert.equal((await post(`${serverUrl}/api/auth/autodarts`, { deviceId: 'local-board' }, login.token)).ok, true)
    assert.equal((await post(`${serverUrl}/api/auth/autodarts-credentials`, { token: 'test-pairing-key' }, login.token)).ok, true)
  } else {
    assert.equal((await post(boardSettings, { boardUrl })).message, 'Not authenticated')
    assert.equal((await post(boardSettings, { boardUrl: 'file:///tmp/board' }, login.token)).ok, false)

    const forwarded = { 'x-forwarded-host': 'dartcounter.example' }
    const requested = await post(boardSettings, { boardUrl: `${boardUrl}/` }, login.token, forwarded)
    assert.equal(requested.ok, true, requested.message)
    assert.equal(requested.user.autodartsBoardUrl, null)
    assert.equal(requested.user.autodartsPendingBoardUrl, boardUrl)
    assert.match((await post(`${boardSettings}/test`, {}, login.token)).message, /waiting for host approval/)

    const reviews = `${boardSettings}/requests`
    const review = `${reviews}/${login.user.id}`
    assert.equal((await fetch(reviews, { headers: { authorization: `Bearer ${login.token}`, ...forwarded } })).status, 403)
    assert.equal((await post(review, { boardUrl, approve: true }, login.token, forwarded)).ok, false)

    const operator = await post(`${serverUrl}/api/auth/register`, { email: 'operator@example.test', password: 'autodarts-test-01' })
    assert.equal(operator.ok, true)
    const headers = { authorization: `Bearer ${operator.token}`, origin: 'http://localhost:3000' }
    const list = await fetch(reviews, { headers }).then((response) => response.json())
    assert.equal(list.requests[0].boardUrl, boardUrl)
    assert.equal(list.requests[0].userId, login.user.id)
    const stale = await post(review, { boardUrl: `${boardUrl}/wrong`, approve: true }, operator.token)
    assert.equal(stale.ok, false)
    assert.equal((await post(review, { boardUrl, approve: true }, operator.token)).ok, true)

    const data = JSON.parse(await readFile(path.join(cwd, 'data', 'auth-store.json'), 'utf8'))
    const stored = data.users.find((user) => user.id === login.user.id)
    assert.equal(stored.autodartsBoardUrl, boardUrl)
    assert.equal(stored.autodartsPendingBoardUrl, null)
    assert.equal(data.users.find((user) => user.id === operator.user.id).autodartsBoardUrl, undefined)

    state.running = false
    const stopped = await post(`${boardSettings}/test`, {}, login.token)
    assert.equal(stopped.ok, false)
    assert.match(stopped.message, /Start detection/)
    state.running = true
    assert.equal((await post(`${boardSettings}/test`, {}, login.token)).ok, true)
  }

  socket = io(serverUrl, { transports: ['websocket'], reconnection: false })
  await once(socket, 'connect', { signal: AbortSignal.timeout(3000) })

  async function emit(event, payload) {
    const result = await socket.timeout(3000).emitWithAck(event, payload)
    assert.equal(result?.ok, true, `${event}: ${result?.message}`)
    return result
  }

  async function snapshotWhere(predicate) {
    const stream = on(socket, 'room:snapshot', { signal: AbortSignal.timeout(4000) })
    for await (const [snapshot] of stream) {
      if (predicate(snapshot)) return snapshot
    }
  }

  const room = await emit('room:create', {
    name: 'Board player', authToken: login.token,
    settings: { gameType: 'X01', startScore: 301, legsToWin: 1, setsEnabled: false, setsToWin: 0, doubleOut: true, doubleIn: false, masterOut: false },
  })
  const connected = snapshotWhere((s) => s.room.autodarts.status === 'CONNECTED')
  await emit('lobby:startGame', { hostSecret: room.hostSecret, startingPlayerIndex: 0 })
  assert.equal((await connected).room.autodartsPending, null)

  state = { running: true, numThrows: 0 }
  // Wait for Dartcounter's board reader to observe the empty board.
  await once(board, 'request', { signal: AbortSignal.timeout(3000) })
  const captured = snapshotWhere((s) => s.room.autodartsPending?.darts.length === 2)
  state = { running: true, status: 'throw', event: 'throwDetected', throws: [
    { segmentName: 'T20', segmentNumber: 20, multiplier: 3 },
    { segmentName: '50', segmentNumber: 50, multiplier: 1 },
  ] }
  const pending = (await captured).room.autodartsPending
  assert.deepEqual(pending.darts, [{ segment: 20, multiplier: 3 }, { segment: 25, multiplier: 2 }])
  assert.equal(pending.ready, false)

  const takeout = snapshotWhere((s) => s.room.autodartsPending?.ready)
  state = { running: true, status: 'throw', event: 'takeoutFinished', throws: [] }
  assert.equal((await takeout).room.autodartsPending.reason, 'TAKEOUT')

  const submitted = snapshotWhere((s) => s.match.leg.turns.length === 1)
  await emit('game:submitTurn', { darts: [...pending.darts, { segment: 0, multiplier: 0 }] })
  assert.equal((await submitted).match.leg.players[0].remaining, 191)

  const secondVisit = snapshotWhere((s) => s.room.autodartsPending?.ready)
  state = { running: true, numThrows: 3, throws: [
    dart,
    dart,
    { bouncer: true, segment: { number: 0, multiplier: 0 } },
  ] }
  const secondPending = (await secondVisit).room.autodartsPending
  assert.equal(secondPending.reason, 'THREE_DARTS')
  assert.deepEqual(secondPending.darts, [
    { segment: 20, multiplier: 3 }, { segment: 20, multiplier: 3 }, { segment: 0, multiplier: 0 },
  ])

  if (!bridgeUrl) {
    const replacement = await post(boardSettings, { boardUrl: 'http://127.0.0.1:3180' }, login.token, { 'x-forwarded-host': 'dartcounter.example' })
    assert.equal(replacement.user.autodartsBoardUrl, boardUrl)
    assert.equal(replacement.user.autodartsPendingBoardUrl, 'http://127.0.0.1:3180')
    const cancelled = await post(boardSettings, { cancelRequest: true }, login.token)
    assert.equal(cancelled.user.autodartsBoardUrl, boardUrl)
    assert.equal(cancelled.user.autodartsPendingBoardUrl, null)

    const disconnected = snapshotWhere((s) => s.room.autodarts.status === 'DISCONNECTED')
    const removed = await post(boardSettings, { boardUrl: null }, login.token)
    assert.equal(removed.user.autodartsBoardUrl, null)
    assert.equal((await disconnected).room.autodartsPending, null)
  }
}
