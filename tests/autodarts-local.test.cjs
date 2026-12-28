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
test('a player links a board and uses it in matches, practice, and Daily Checkout', { timeout: 35_000 }, (t) => exerciseBoard(t, 'settings'))
test('browser boards only score for the authenticated controller with the current capture', { timeout: 20_000 }, exerciseBrowserBoards)

test('doubles practice still requires double bull after reaching it', () => {
  const { applyPracticeTurn } = require('../dist/game/practice.js')
  const settings = { gameType: 'PRACTICE', practiceMode: 'DOUBLES', startScore: 501, legsToWin: 1, setsEnabled: false, setsToWin: 0 }
  const apply = (remaining, dart) => applyPracticeTurn({
    settings, stateBefore: { remaining, isIn: true }, input: { mode: 'PER_DART', darts: [dart] },
    legMeta: { setNumber: 1, legNumber: 1 },
  })
  assert.equal(apply(20, { segment: 20, multiplier: 2 }).remainingAfter, 25)
  assert.equal(apply(25, { segment: 25, multiplier: 1 }).didCheckout, false)
  assert.equal(apply(25, { segment: 25, multiplier: 2 }).didCheckout, true)
})

async function exerciseBrowserBoards(t) {
  const cwd = await mkdtemp(path.join(process.env.DARTCOUNTER_TEST_TMPDIR || os.tmpdir(), 'dartcounter-browser-boards-'))
  const sockets = []
  const server = spawn(process.execPath, [path.join(root, 'dist', 'server.js')], {
    cwd,
    env: { ...process.env, PORT: '0', ENABLE_NEXT: 'false', SMTP_HOST: '', AUTODARTS_ENABLED: 'true', AUTODARTS_MODE: 'MOCK' },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(async () => {
    for (const socket of sockets) socket.close()
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit')
      server.kill()
      await exited
    }
    await rm(cwd, { recursive: true, force: true })
  })

  let url
  let output = ''
  for await (const chunk of server.stdout.iterator({ destroyOnReturn: false })) {
    output += chunk
    const port = output.match(/listening on :(\d+)/)?.[1]
    if (port) {
      url = `http://127.0.0.1:${port}`
      break
    }
  }
  assert.ok(url, 'server started')

  async function player(name) {
    const response = await fetch(`${url}/api/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: `${name}@example.test`, password: 'autodarts-browser-test', displayName: name }),
    })
    const account = await response.json()
    assert.ok(account.ok)
    const socket = io(url, { transports: ['websocket'], reconnection: false })
    sockets.push(socket)
    await once(socket, 'connect', { signal: AbortSignal.timeout(3000) })
    return { socket, identity: { name, authToken: account.token, browserBoardUserId: account.user.id } }
  }

  async function emit(socket, event, payload) {
    const result = await socket.timeout(3000).emitWithAck(event, payload)
    assert.equal(result?.ok, true, `${event}: ${result?.message}`)
    return result
  }

  async function snapshotWhere(socket, predicate) {
    for await (const [snapshot] of on(socket, 'room:snapshot', { signal: AbortSignal.timeout(4000) })) {
      if (predicate(snapshot)) return snapshot
    }
  }

  async function connectCapture(player, started) {
    const [watch] = await started
    assert.equal(watch.userId, player.identity.browserBoardUserId)
    player.socket.emit('autodarts:browserStatus', { captureId: watch.captureId, status: 'CONNECTED' })
    return watch.captureId
  }

  const first = await player('First')
  const second = await player('Second')
  const settings = { gameType: 'X01', startScore: 301, legsToWin: 1, setsEnabled: false, setsToWin: 0, doubleOut: true, doubleIn: false, masterOut: false }
  const { code, hostSecret, playerId } = await emit(first.socket, 'room:create', {
    ...first.identity,
    settings,
  })
  await emit(first.socket, 'room:join', { ...first.identity, code, hostSecret })
  const { playerId: secondPlayerId } = await emit(second.socket, 'room:join', { ...second.identity, code })

  const firstWatch = once(first.socket, 'autodarts:browserWatch', { signal: AbortSignal.timeout(3000) })
  const firstConnected = snapshotWhere(first.socket, (s) => s.room.autodartsActiveUserId === first.identity.browserBoardUserId && s.room.autodarts.status === 'CONNECTED')
  await emit(first.socket, 'lobby:startGame', { hostSecret, startingPlayerIndex: 0 })
  const firstCapture = await connectCapture(first, firstWatch)
  assert.equal((await firstConnected).room.autodarts.usesBrowserBoard, true)

  // Neither another player's socket nor a malformed dart may add to this turn.
  second.socket.emit('autodarts:browserInput', { captureId: firstCapture, input: { segment: 20, multiplier: 3 } })
  await emit(second.socket, 'rooms:listPublic')
  first.socket.emit('autodarts:browserInput', { captureId: firstCapture, input: { segment: 24, multiplier: 3 } })
  const firstVisit = snapshotWhere(first.socket, (s) => s.room.autodartsPending?.boardCleared)
  const firstDart = { segment: 20, multiplier: 1 }
  first.socket.emit('autodarts:browserInput', { captureId: firstCapture, input: firstDart })
  first.socket.emit('autodarts:browserInput', { captureId: firstCapture, input: 'TAKEOUT' })
  const firstPending = (await firstVisit).room.autodartsPending
  assert.equal(firstPending.playerId, playerId)
  assert.deepEqual(firstPending.darts, [firstDart])

  const firstStop = once(first.socket, 'autodarts:browserStop', { signal: AbortSignal.timeout(3000) })
  const secondWatch = once(second.socket, 'autodarts:browserWatch', { signal: AbortSignal.timeout(3000) })
  await emit(first.socket, 'game:submitTurn', { darts: firstPending.darts, autodarts: { captureId: firstPending.id, onTakeout: true } })
  assert.equal((await firstStop)[0].captureId, firstCapture)
  const secondCapture = await connectCapture(second, secondWatch)

  const secondVisit = snapshotWhere(second.socket, (s) => s.room.autodartsPending?.boardCleared)
  const secondDart = { segment: 8, multiplier: 2 }
  second.socket.emit('autodarts:browserInput', { captureId: secondCapture, input: secondDart })
  second.socket.emit('autodarts:browserInput', { captureId: secondCapture, input: 'TAKEOUT' })
  const secondPending = (await secondVisit).room.autodartsPending
  assert.equal(secondPending.playerId, secondPlayerId)
  assert.deepEqual(secondPending.darts, [secondDart])

  const nextWatch = once(first.socket, 'autodarts:browserWatch', { signal: AbortSignal.timeout(3000) })
  await emit(second.socket, 'game:submitTurn', { darts: secondPending.darts, autodarts: { captureId: secondPending.id, onTakeout: true } })
  const nextCapture = await connectCapture(first, nextWatch)
  assert.notEqual(nextCapture, firstCapture)
  first.socket.emit('autodarts:browserInput', { captureId: firstCapture, input: firstDart })
  const nextVisit = snapshotWhere(first.socket, (s) => s.room.autodartsPending?.boardCleared)
  first.socket.emit('autodarts:browserInput', { captureId: nextCapture, input: secondDart })
  first.socket.emit('autodarts:browserInput', { captureId: nextCapture, input: 'TAKEOUT' })
  const resumed = await nextVisit
  assert.deepEqual(resumed.match.leg.players.map((p) => p.remaining), [281, 285])
  assert.deepEqual(resumed.room.autodartsPending.darts, [secondDart])

  const released = snapshotWhere(first.socket, (s) => s.room.autodarts.status === 'DISCONNECTED')
  first.socket.emit('autodarts:browserRelease', code)
  assert.equal((await released).room.autodartsPending, null)

  const dailyWatch = once(first.socket, 'autodarts:browserWatch', { signal: AbortSignal.timeout(3000) })
  await emit(first.socket, 'dailyCheckout:autodartsWatch', { ...first.identity, captureId: 'browser-daily' })
  const dailyCapture = await connectCapture(first, dailyWatch)
  const dartReceived = (async () => {
    for await (const [update] of on(first.socket, 'dailyCheckout:autodartsUpdate', { signal: AbortSignal.timeout(3000) })) {
      if (update.type === 'DART') return update
    }
  })()
  first.socket.emit('autodarts:browserInput', { captureId: dailyCapture, input: firstDart })
  assert.deepEqual(await dartReceived, { captureId: 'browser-daily', type: 'DART', dart: firstDart })

  const shared = await emit(first.socket, 'room:create', { ...first.identity, settings })
  await emit(first.socket, 'room:join', { ...first.identity, code: shared.code, hostSecret: shared.hostSecret })
  const friend = await emit(second.socket, 'room:join', { ...second.identity, code: shared.code })
  const guest = await emit(first.socket, 'lobby:addPlayer', { hostSecret: shared.hostSecret, name: 'Local guest' })
  const denied = await second.socket.timeout(3000).emitWithAck('lobby:updateRoomMeta', { hostSecret: 'wrong', shareHostBoard: true })
  assert.equal(denied.code, 'NOT_HOST')
  const modeChanged = snapshotWhere(second.socket, (s) => s.room.shareHostBoard)
  await emit(first.socket, 'lobby:updateRoomMeta', { hostSecret: shared.hostSecret, shareHostBoard: true })
  await modeChanged

  const sharedWatch = once(first.socket, 'autodarts:browserWatch', { signal: AbortSignal.timeout(3000) })
  await emit(first.socket, 'lobby:startGame', { hostSecret: shared.hostSecret, startingPlayerIndex: 1 })
  const sharedCapture = await connectCapture(first, sharedWatch)
  const friendVisit = snapshotWhere(second.socket, (s) => s.room.autodartsPending?.boardCleared)
  first.socket.emit('autodarts:browserInput', { captureId: sharedCapture, input: firstDart })
  first.socket.emit('autodarts:browserInput', { captureId: sharedCapture, input: 'TAKEOUT' })
  const sharedFriend = await friendVisit
  assert.equal(sharedFriend.room.autodarts.browserSocketId, first.socket.id)
  assert.equal(sharedFriend.room.autodartsPending.playerId, friend.playerId)
  assert.deepEqual(sharedFriend.room.autodartsPending.darts, [firstDart])
  await emit(second.socket, 'game:submitTurn', {
    darts: [firstDart], autodarts: { captureId: sharedFriend.room.autodartsPending.id, onTakeout: true },
  })

  // The host's connection stays on the same board when the next player is a local guest.
  const guestVisit = snapshotWhere(first.socket, (s) => s.room.autodartsPending?.playerId === guest.player.id)
  first.socket.emit('autodarts:browserInput', { captureId: sharedCapture, input: secondDart })
  const sharedGuest = await guestVisit
  assert.deepEqual(sharedGuest.room.autodartsPending.darts, [secondDart])
  assert.equal(sharedGuest.room.autodartsPending.boardCleared, false)

  // A manual score before takeout should rearm so still-detected darts don't count for the next player.
  const rearmed = once(first.socket, 'autodarts:browserWatch', { signal: AbortSignal.timeout(3000) })
  await emit(first.socket, 'game:submitTurn', {
    darts: [secondDart], autodarts: { captureId: sharedGuest.room.autodartsPending.id, onTakeout: false },
  })
  const rearmedCapture = await connectCapture(first, rearmed)
  assert.notEqual(rearmedCapture, sharedCapture)
  const hostVisit = snapshotWhere(first.socket, (s) => s.room.autodartsPending?.boardCleared)
  first.socket.emit('autodarts:browserInput', { captureId: sharedCapture, input: secondDart })
  first.socket.emit('autodarts:browserInput', { captureId: rearmedCapture, input: firstDart })
  first.socket.emit('autodarts:browserInput', { captureId: rearmedCapture, input: 'TAKEOUT' })
  const sharedHost = await hostVisit
  assert.equal(sharedHost.room.autodartsPending.playerId, shared.playerId)
  assert.deepEqual(sharedHost.room.autodartsPending.darts, [firstDart])
  assert.deepEqual(sharedHost.match.leg.players.map((p) => p.remaining), [301, 281, 285])
}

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
    if (board) {
      board.closeAllConnections()
      await new Promise((resolve) => board.close(resolve))
    }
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
  let resetStateReads = 0
  let applyReset = true
  const boardCommands = []
  board = createServer((req, res) => {
    if (req.method === 'PUT' && req.url === '/api/start') {
      boardCommands.push(req.url)
      state = { running: true, status: 'throw', event: 'started', throws: [] }
      res.writeHead(204).end()
      return
    }
    if (req.method === 'POST' && req.url === '/api/reset') {
      boardCommands.push(req.url)
      resetStateReads = 0
      res.writeHead(204).end()
      return
    }
    if (req.method === 'POST' && req.url === '/api/config/calibration/auto') {
      boardCommands.push(req.url)
      state = { running: false, status: 'calibrating', event: 'calibrationStarted' }
      board.emit('calibrating', res)
      return
    }
    assert.equal(req.method, 'GET')
    assert.equal(req.url, '/api/state')
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(state))
    if (boardCommands.at(-1) === '/api/reset' && resetStateReads++ === 0 && applyReset) {
      // The first state read can still show takeout after the reset was accepted.
      state = { running: true, status: 'throw', throws: [] }
    }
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
  const boardCommand = `${boardSettings}/command`
  if (bridgeUrl) {
    const rejected = await post(`${bridgeUrl}/api/session/connect`, { deviceId: 'local-board', token: 'wrong-key' })
    assert.equal(rejected.message, 'BRIDGE_BOARD_PAIRING_MISMATCH')
    assert.equal((await post(`${serverUrl}/api/auth/autodarts`, { deviceId: 'local-board' }, login.token)).ok, true)
    assert.equal((await post(`${serverUrl}/api/auth/autodarts-credentials`, { token: 'test-pairing-key' }, login.token)).ok, true)
  } else {
    assert.equal((await post(boardSettings, { boardUrl })).message, 'Not authenticated')
    assert.equal((await post(boardCommand, { action: 'reset' })).message, 'Not authenticated')
    assert.equal((await post(boardSettings, { boardUrl: 'file:///tmp/board' }, login.token)).ok, false)

    const forwarded = { 'x-forwarded-host': 'dartcounter.example' }
    const requested = await post(boardSettings, { boardUrl: `${boardUrl}/` }, login.token, forwarded)
    assert.equal(requested.ok, true, requested.message)
    assert.equal(requested.user.autodartsBoardUrl, null)
    assert.equal(requested.user.autodartsPendingBoardUrl, boardUrl)
    assert.match((await post(`${boardSettings}/test`, {}, login.token)).message, /waiting for host approval/)
    assert.match((await post(boardCommand, { action: 'reset' }, login.token)).message, /waiting for host approval/)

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
    assert.equal((await post(boardCommand, { action: 'reset', boardUrl }, login.token)).ok, false)
    assert.equal((await post(boardCommand, { action: 'reset' }, operator.token)).ok, false)
    assert.deepEqual(boardCommands, [])

    const data = JSON.parse(await readFile(path.join(cwd, 'data', 'auth-store.json'), 'utf8'))
    const stored = data.users.find((user) => user.id === login.user.id)
    assert.equal(stored.autodartsBoardUrl, boardUrl)
    assert.equal(stored.autodartsPendingBoardUrl, null)
    assert.equal(data.users.find((user) => user.id === operator.user.id).autodartsBoardUrl, undefined)

    state.running = false
    const stopped = await post(`${boardSettings}/test`, {}, login.token)
    assert.equal(stopped.ok, false)
    assert.match(stopped.message, /Start detection/)
    const started = await post(boardCommand, { action: 'start' }, login.token)
    assert.deepEqual(started, { ok: true, message: 'Board detection started. Ready to throw.' })
    assert.deepEqual(boardCommands, ['/api/start'])
    assert.deepEqual(await post(boardCommand, { action: 'start' }, login.token), {
      ok: true, message: 'Board detection is already running.',
    })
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
  const connectedRoom = (await connected).room
  assert.equal(connectedRoom.autodartsPending, null)
  assert.equal(connectedRoom.autodarts.supportsBoardControls, !bridgeUrl)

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

  const reviewed = [{ segment: 20, multiplier: 1 }, pending.darts[1]]
  const automatic = { darts: reviewed, autodarts: { captureId: pending.id, onTakeout: true } }
  const early = await socket.timeout(3000).emitWithAck('game:submitTurn', automatic)
  assert.equal(early.code, 'AUTODARTS_TAKEOUT_PENDING')

  const takeout = snapshotWhere((s) => s.room.autodartsPending?.boardCleared)
  // The completed event is authoritative even when the previous throws are still listed.
  state = { ...state, status: 'throw', event: 'takeoutFinished' }
  const removedPartial = (await takeout).room.autodartsPending
  assert.equal(removedPartial.ready, true)
  assert.equal(removedPartial.reason, 'TAKEOUT')
  assert.equal(removedPartial.id, pending.id)
  assert.deepEqual(removedPartial.darts, pending.darts)

  const submitted = snapshotWhere((s) => s.match.leg.turns.length === 1)
  await emit('game:submitTurn', automatic)
  const scoredPartial = await submitted
  assert.equal(scoredPartial.match.leg.players[0].remaining, 231)
  assert.deepEqual(scoredPartial.match.leg.turns[0].input.darts, reviewed)
  const duplicate = await socket.timeout(3000).emitWithAck('game:submitTurn', automatic)
  assert.equal(duplicate.code, 'STALE_AUTODARTS_CAPTURE')

  const secondVisit = snapshotWhere((s) => s.room.autodartsPending?.ready)
  // Board Manager 2.1 can report the first new dart with the old takeoutFinished event.
  state = { running: true, status: 'throw', event: 'takeoutFinished', throws: [dart] }
  await once(board, 'request', { signal: AbortSignal.timeout(3000) })
  state = { running: true, numThrows: 3, status: 'Takeout', event: 'Throw detected', throws: [
    dart,
    dart,
    { bouncer: true, segment: { number: 0, multiplier: 0 } },
  ] }
  const secondPending = (await secondVisit).room.autodartsPending
  assert.notEqual(secondPending.id, pending.id)
  assert.equal(secondPending.reason, 'THREE_DARTS')
  assert.equal(secondPending.boardCleared, false)
  assert.deepEqual(secondPending.darts, [
    { segment: 20, multiplier: 3 }, { segment: 20, multiplier: 3 }, { segment: 0, multiplier: 0 },
  ])

  const fullTakeout = snapshotWhere((s) => s.room.autodartsPending?.boardCleared)
  state = { ...state, numThrows: 0, status: 'Takeout in progress', event: 'Takeout started' }
  await once(board, 'request', { signal: AbortSignal.timeout(3000) })
  state = { ...state, status: 'Throw', event: 'Takeout finished' }
  const removedFull = (await fullTakeout).room.autodartsPending
  assert.equal(removedFull.reason, 'THREE_DARTS')
  assert.deepEqual(removedFull.darts, secondPending.darts)
  const staleTakeout = await socket.timeout(3000).emitWithAck('game:submitTurn', automatic)
  assert.equal(staleTakeout.code, 'STALE_AUTODARTS_CAPTURE')

  await emit('game:submitTurn', { darts: removedFull.darts, autodarts: { captureId: removedFull.id, onTakeout: true } })
  const stuckTakeout = snapshotWhere((s) => s.room.autodartsPending?.id && s.room.autodartsPending.id !== removedFull.id)
  state = { running: true, status: 'throw', event: 'throwDetected', throws: [{ segmentNumber: 1, multiplier: 1 }] }
  const stuckPending = (await stuckTakeout).room.autodartsPending
  const reset = snapshotWhere((s) => s.room.autodartsPending?.reason === 'RESET')
  if (bridgeUrl) {
    // Reset from Board Manager itself rather than from Dartcounter when using a bridge.
    state = { running: true, status: 'throw', event: 'manualReset' }
  } else {
    state = { running: true, status: 'takeout', event: 'throwDetected', throws: state.throws }
    assert.deepEqual(await post(boardCommand, { action: 'reset' }, login.token), {
      ok: true, message: 'Detection reset. Score any remaining draft manually if needed.',
    })
    assert.ok(resetStateReads >= 2, 'wait for takeout to clear before confirming reset')
    assert.deepEqual(boardCommands, ['/api/start', '/api/reset'])
  }
  const paused = await reset
  assert.equal(paused.room.autodartsPending.id, stuckPending.id)
  assert.equal(paused.room.autodartsPending.boardCleared, false)
  assert.equal(paused.room.autodartsPending.ready, true)
  assert.equal(paused.match.leg.turns.length, 2)

  const visit = { darts: [{ segment: 2, multiplier: 1 }], autodarts: { captureId: stuckPending.id, onTakeout: true } }
  assert.equal((await socket.timeout(3000).emitWithAck('game:submitTurn', visit)).code, 'AUTODARTS_TAKEOUT_PENDING')
  const recovered = snapshotWhere((s) => s.match.leg.turns.length === 3)
  await emit('game:submitTurn', { ...visit, autodarts: { ...visit.autodarts, onTakeout: false } })
  assert.equal((await recovered).match.leg.players[0].remaining, 109)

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

    assert.equal((await post(boardSettings, { boardUrl }, login.token)).user.autodartsBoardUrl, boardUrl)
    const practice = { gameType: 'PRACTICE', startScore: 301, legsToWin: 1, setsEnabled: false, setsToWin: 0 }
    const cases = [
      {
        settings: { gameType: 'AROUND', legsToWin: 1, setsEnabled: false, setsToWin: 0, advanceByMultiplier: true },
        hits: [[1, 2], [3, 1], [4, 1]], remaining: 5,
      },
      { settings: { ...practice, practiceMode: 'DOUBLES' }, hits: [[1, 2], [2, 2], [0, 0]], remaining: 3 },
      { settings: { ...practice, practiceMode: 'TRIPLES' }, hits: [[1, 3], [2, 3], [0, 0]], remaining: 3 },
      {
        settings: { ...practice, practiceMode: 'X01', startScore: 121 },
        hits: [[20, 3], [20, 3], [20, 2]], correctedFirst: { segment: 7, multiplier: 3 }, remaining: 121,
      },
      { settings: { ...practice, practiceMode: 'RANDOM_CHECKOUT' }, hits: [[19, 3], [16, 3], [12, 2]], remaining: 0 },
    ]

    for (const { settings, hits, remaining, correctedFirst } of cases) {
      state = { running: true, throws: [] }
      const current = await emit('room:create', { name: 'Board player', authToken: login.token, settings })
      const active = snapshotWhere((s) => s.code === current.code && s.room.autodarts.status === 'CONNECTED')
      if (settings.gameType === 'AROUND') await emit('lobby:startGame', { hostSecret: current.hostSecret, startingPlayerIndex: 0 })
      assert.equal((await active).match.status, 'LIVE')

      const ready = snapshotWhere((s) => s.code === current.code && s.room.autodartsPending?.darts.length === 3)
      const darts = hits.map(([segment, multiplier]) => ({ segment, multiplier }))
      state = { running: true, throws: darts.map(({ segment, multiplier }) => ({ segmentNumber: segment, multiplier })) }
      const { room: { autodartsPending } } = await ready
      assert.deepEqual(autodartsPending.darts, darts)
      assert.equal(autodartsPending.reason, correctedFirst ? 'BUST' : remaining === 0 ? 'CHECKOUT' : 'THREE_DARTS')
      if (correctedFirst) darts[0] = correctedFirst
      const cleared = snapshotWhere((s) => s.code === current.code && s.room.autodartsPending?.boardCleared)
      state = { running: true, throws: [] }
      assert.equal((await cleared).room.autodartsPending.id, autodartsPending.id)
      const scored = snapshotWhere((s) => s.code === current.code &&
        (correctedFirst ? s.match.leg.legNumber === 2 : s.match.leg.turns.length === 1))
      await emit('game:submitTurn', { darts, autodarts: { captureId: autodartsPending.id, onTakeout: true } })
      const scoredVisit = await scored
      assert.equal(scoredVisit.match.leg.players[0].remaining, remaining)
      if (correctedFirst) {
        assert.equal(scoredVisit.match.status, 'LIVE')
        assert.equal(scoredVisit.room.autodarts.status, 'CONNECTED')
        assert.equal(scoredVisit.room.autodartsPending, null)
      }
    }

    // A board without a takeout signal can still be scored with the manual button.
    state = { running: true, throws: [] }
    const manual = await emit('room:create', { name: 'Board player', authToken: login.token, settings: { ...practice, practiceMode: 'X01' } })
    await snapshotWhere((s) => s.code === manual.code && s.room.autodarts.status === 'CONNECTED')
    const manualVisit = snapshotWhere((s) => s.code === manual.code && s.room.autodartsPending?.ready)
    state = { running: true, throws: [dart, dart, dart] }
    const manualPending = (await manualVisit).room.autodartsPending
    const manuallyScored = snapshotWhere((s) => s.code === manual.code && s.match.leg.turns.length === 1)
    await emit('game:submitTurn', { darts: manualPending.darts, autodarts: { captureId: manualPending.id, onTakeout: false } })
    assert.equal((await manuallyScored).match.leg.players[0].remaining, 121)

    async function boardUpdate(captureId, predicate) {
      const stream = on(socket, 'dailyCheckout:autodartsUpdate', { signal: AbortSignal.timeout(4000) })
      for await (const [update] of stream) {
        if (update.captureId === captureId && predicate(update)) return update
      }
    }

    const unauthenticated = await socket.timeout(3000).emitWithAck('dailyCheckout:autodartsWatch', {
      authToken: 'invalid-session', captureId: 'daily-unauthenticated',
    })
    assert.equal(unauthenticated.code, 'AUTH_INVALID')

    state = { running: true, throws: [] }
    const dailyConnection = boardUpdate('day-first-visit', (update) => update.status === 'CONNECTED')
    await emit('dailyCheckout:autodartsWatch', { authToken: login.token, captureId: 'day-first-visit' })
    assert.equal((await dailyConnection).supportsBoardControls, true)

    const dailyDart = boardUpdate('day-first-visit', (update) => update.type === 'DART')
    state = { running: true, throws: [{ segmentNumber: 20, multiplier: 2 }] }
    assert.deepEqual((await dailyDart).dart, { segment: 20, multiplier: 2 })

    const dailyTakeout = boardUpdate('day-first-visit', (update) => update.type === 'TAKEOUT')
    state = { running: true, status: 'throw', event: 'takeoutFinished' }
    await dailyTakeout

    const nextDailyConnection = boardUpdate('day-next-visit', (update) => update.status === 'CONNECTED')
    await emit('dailyCheckout:autodartsWatch', { authToken: login.token, captureId: 'day-next-visit' })
    socket.emit('dailyCheckout:autodartsStop', { captureId: 'day-first-visit' })
    await nextDailyConnection
    const nextDailyDart = boardUpdate('day-next-visit', (update) => update.type === 'DART')
    state = { running: true, throws: [{ segmentNumber: 1, multiplier: 1 }] }
    assert.deepEqual((await nextDailyDart).dart, { segment: 1, multiplier: 1 })

    const calibrationUpdate = boardUpdate('day-next-visit', (update) => update.type === 'RESET' || update.type === 'TAKEOUT')
    const started = once(board, 'calibrating', { signal: AbortSignal.timeout(3000) })
    const calibration = post(boardCommand, { action: 'calibrate' }, login.token)
    const [response] = await started
    const statusCheck = once(board, 'request', { signal: AbortSignal.timeout(3000) })
    response.writeHead(204).end()
    try {
      const [request] = await statusCheck
      assert.equal(request.url, '/api/state')
      const concurrent = await post(boardCommand, { action: 'reset' }, login.token)
      assert.match(concurrent.message, /already processing/)
    } finally {
      state = { running: true, status: 'throw', event: 'calibrationFinished' }
    }
    assert.deepEqual(await calibration, { ok: true, message: 'Calibration finished. Ready to throw.' })
    assert.equal((await calibrationUpdate).type, 'RESET')
    assert.deepEqual(boardCommands, ['/api/start', '/api/reset', '/api/config/calibration/auto'])

    const afterCalibration = boardUpdate('day-next-visit', (update) => update.type === 'DART')
    state = { running: true, status: 'throw', event: 'throwDetected', throws: [{ segmentNumber: 8, multiplier: 2 }] }
    assert.deepEqual((await afterCalibration).dart, { segment: 8, multiplier: 2 })

    const stoppedCalibrationStarted = once(board, 'calibrating', { signal: AbortSignal.timeout(3000) })
    const stoppedCalibration = post(boardCommand, { action: 'calibrate' }, login.token)
    const [stoppedCalibrationResponse] = await stoppedCalibrationStarted
    state = { running: false, status: 'stopped', event: 'Calibration finished' }
    stoppedCalibrationResponse.writeHead(204).end()
    assert.deepEqual(await stoppedCalibration, {
      ok: true, message: 'Calibration finished. Use Start board before throwing.',
    })
    socket.emit('dailyCheckout:autodartsStop', { captureId: 'day-next-visit' })

    // A repeat calibration can start and finish before the command returns,
    // leaving the same event as before the request.
    state = { running: true, status: 'throw', event: 'calibrationFinished' }
    const repeatStarted = once(board, 'calibrating', { signal: AbortSignal.timeout(3000) })
    const repeated = post(boardCommand, { action: 'calibrate' }, login.token)
    const [repeatResponse] = await repeatStarted
    const [repeatObservation] = await once(board, 'request', { signal: AbortSignal.timeout(3000) })
    assert.equal(repeatObservation.url, '/api/state')
    state = { running: true, status: 'throw', event: 'calibrationFinished' }
    repeatResponse.writeHead(204).end()
    assert.deepEqual(await repeated, { ok: true, message: 'Calibration finished. Ready to throw.' })

    const failureStarted = once(board, 'calibrating', { signal: AbortSignal.timeout(3000) })
    const failed = post(boardCommand, { action: 'calibrate' }, login.token)
    const [failureResponse] = await failureStarted
    state = { running: true, status: 'error', event: 'calibrationFailed' }
    failureResponse.writeHead(204).end()
    const failure = await failed
    assert.equal(failure.ok, false)
    assert.match(failure.message, /reported that calibration failed/)

    // Even when a stalled board omits its dart list, the reset should reach it.
    // An accepted command alone does not mean takeout has cleared.
    state = { running: true, status: 'takeout' }
    applyReset = false
    const stuck = await post(boardCommand, { action: 'reset' }, login.token)
    assert.equal(boardCommands.at(-1), '/api/reset')
    assert.equal(stuck.ok, false)
    assert.match(stuck.message, /accepted the reset, but Dartcounter could not confirm/)
  }
}
