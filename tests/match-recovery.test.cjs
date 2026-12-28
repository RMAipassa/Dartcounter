const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { randomBytes } = require('node:crypto')
const { once } = require('node:events')
const { mkdir, mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { createRequire } = require('node:module')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')

const root = path.resolve(__dirname, '..')
const { io } = createRequire(path.join(root, 'web', 'package.json'))('socket.io-client')

async function startServer(cwd) {
  const child = spawn(process.execPath, [path.join(root, 'dist', 'server.js')], {
    cwd,
    env: { ...process.env, PORT: '0', ENABLE_NEXT: 'false', AUTODARTS_ENABLED: 'false', SMTP_HOST: '', ADMIN_USER_IDS: '', ADMIN_EMAILS: '' },
  })
  let stdout = ''
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += chunk })
  try {
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Server did not start: ${stderr}`)), 10_000)
      child.once('error', (err) => { clearTimeout(timer); reject(err) })
      child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Server exited (${code}): ${stderr}`)) })
      child.stdout.on('data', (chunk) => {
        stdout += chunk
        const port = stdout.match(/server listening on :(\d+)/)?.[1]
        if (port) { clearTimeout(timer); resolve(`http://127.0.0.1:${port}`) }
      })
    })
    return { child, url }
  } catch (err) {
    await stopServer({ child })
    throw err
  }
}

async function stopServer(server) {
  if (!server || server.child.exitCode !== null || server.child.signalCode !== null) return
  const done = once(server.child, 'exit')
  server.child.kill('SIGKILL')
  await done
}

async function client(url, sockets) {
  const socket = io(url, { transports: ['websocket'], reconnection: false, timeout: 3000 })
  sockets.add(socket)
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('connect_error', reject)
  })
  return socket
}

async function emit(socket, event, payload) {
  const response = await socket.timeout(3000).emitWithAck(event, payload)
  assert.equal(response?.ok, true, `${event}: ${response?.message}`)
  return response
}

async function eventWithSnapshot(socket, event, payload) {
  const [[snapshot], response] = await Promise.all([once(socket, 'room:snapshot', { signal: AbortSignal.timeout(3000) }), emit(socket, event, payload)])
  return { response, snapshot }
}

const x01 = { gameType: 'X01', startScore: 301, legsToWin: 2, setsEnabled: false, setsToWin: 0, doubleOut: true, doubleIn: false, masterOut: false }
const around = { gameType: 'AROUND', legsToWin: 2, setsEnabled: false, setsToWin: 0, advanceByMultiplier: false }
const practice = { gameType: 'PRACTICE', practiceMode: 'X01', startScore: 301, legsToWin: 1, setsEnabled: false, setsToWin: 0 }

test('deployed recovery grants are account-specific, one-use, and revocable', { timeout: 60_000 }, async () => {
  const cwd = await mkdtemp(path.join(process.env.DARTCOUNTER_TEST_TMPDIR || os.tmpdir(), 'dartcounter-admin-recovery-'))
  const approvalPath = path.join(cwd, 'admin-recovery.json')
  let server
  try {
    server = await startServer(cwd)

    async function register(email) {
      const response = await fetch(`${server.url}/api/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'fixture-admin-recovery' }),
      })
      assert.equal(response.status, 200)
      return response.json()
    }

    async function recovery(token, method = 'GET', body) {
      const response = await fetch(`${server.url}/api/auth/admin-recovery`, {
        method,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: body && JSON.stringify(body),
      })
      assert.equal(response.status, 200)
      return response.json()
    }

    const owner = await register('recovery-owner@example.test')
    const other = await register('recovery-other@example.test')
    assert.equal((await fetch(`${server.url}/api/auth/admin-recovery`, { method: 'POST' })).status, 401)

    const requested = await recovery(owner.token, 'POST')
    assert.equal(requested.isAdmin, false)
    assert.match(requested.request.code, /^[A-Za-z0-9_-]{32}$/)
    assert.equal((await recovery(owner.token, 'POST')).request.code, requested.request.code)
    const otherRequest = await recovery(other.token, 'POST', { requestCode: requested.request.code, permanent: true })
    assert.equal(otherRequest.isAdmin, false)
    assert.notEqual(otherRequest.request.code, requested.request.code)

    await stopServer(server)
    await writeFile(approvalPath, JSON.stringify({ requestCode: requested.request.code }))
    server = await startServer(cwd)

    const approved = await recovery(owner.token)
    assert.equal(approved.isAdmin, true)
    assert.equal(approved.request, null)
    assert.equal(approved.permanentAdmin, false)
    assert.ok(approved.adminUntil > Date.now())
    assert.equal((await recovery(other.token)).isAdmin, false)
    const boards = await fetch(`${server.url}/api/auth/autodarts-board/requests`, {
      headers: { authorization: `Bearer ${owner.token}`, 'x-forwarded-host': 'dartcounter.example.test' },
    })
    assert.equal(boards.status, 200)

    await stopServer(server)
    const authFile = path.join(cwd, 'data', 'auth-store.json')
    const store = JSON.parse(await readFile(authFile, 'utf8'))
    store.users.find((user) => user.id === owner.user.id).recoveredAdminUntil = Date.now() - 1
    await writeFile(authFile, JSON.stringify(store))
    server = await startServer(cwd)

    const noAccess = { ok: true, isAdmin: false, request: null, adminUntil: null, permanentAdmin: false }
    assert.deepEqual(await recovery(owner.token), noAccess)

    const permanentRequest = await recovery(owner.token, 'POST')
    await stopServer(server)
    await writeFile(approvalPath, JSON.stringify({ requestCode: permanentRequest.request.code, permanent: true }))
    server = await startServer(cwd)

    const permanentAccess = { ...noAccess, isAdmin: true, permanentAdmin: true }
    assert.deepEqual(await recovery(owner.token), permanentAccess)
    assert.equal((await recovery(other.token)).isAdmin, false)

    await stopServer(server)
    await rm(approvalPath)
    server = await startServer(cwd)
    assert.deepEqual(await recovery(owner.token), permanentAccess)

    await stopServer(server)
    await writeFile(approvalPath, JSON.stringify({ revokeUserId: owner.user.id }))
    server = await startServer(cwd)
    assert.deepEqual(await recovery(owner.token), noAccess)
  } finally {
    await stopServer(server)
    await rm(cwd, { recursive: true, force: true })
  }
})

test('restores matches and controllers after refresh and a forced server restart', { timeout: 40_000 }, async () => {
  const cwd = await mkdtemp(path.join(process.env.DARTCOUNTER_TEST_TMPDIR || os.tmpdir(), 'dartcounter-recovery-'))
  const sockets = new Set()
  let server
  try {
    server = await startServer(cwd)
    const host = await client(server.url, sockets)
    const guest = await client(server.url, sockets)
    const created = await emit(host, 'room:create', { name: 'Host', settings: x01, isPublic: true })
    const { code, hostSecret } = created
    await emit(host, 'lobby:updateRoomMeta', { hostSecret, shareHostBoard: true })
    const { player: local } = await emit(host, 'lobby:addPlayer', { hostSecret, name: 'Local' })
    const remote = await emit(guest, 'room:join', { code, name: 'Remote' })
    await emit(host, 'lobby:startGame', { hostSecret, startingPlayerIndex: 0 })
    await emit(host, 'game:submitTurn', { total: 60 })

    // A refresh with another player still online must not hand the host role away.
    host.close()
    const reloadedHost = await client(server.url, sockets)
    const refreshed = await eventWithSnapshot(reloadedHost, 'room:join', { code, name: 'Host', hostSecret })
    assert.ok(refreshed.response.controlledPlayerIds.includes(local.id))
    assert.equal(refreshed.snapshot.match.leg.players[0].remaining, 241)
    assert.ok(refreshed.snapshot.clients.find((entry) => entry.socketId === reloadedHost.id)?.isHost)

    const second = await client(server.url, sockets)
    const aroundRoom = await emit(second, 'room:create', { name: 'Around', settings: around })
    await emit(second, 'lobby:startGame', { hostSecret: aroundRoom.hostSecret, startingPlayerIndex: 0 })
    await emit(second, 'game:submitTurn', { darts: [{ segment: 1, multiplier: 1 }] })
    const setHost = await client(server.url, sockets)
    const setRoom = await emit(setHost, 'room:create', {
      name: 'Set player', settings: { ...x01, startScore: 121, legsToWin: 1, setsEnabled: true, setsToWin: 2 },
    })
    await emit(setHost, 'lobby:startGame', { hostSecret: setRoom.hostSecret, startingPlayerIndex: 0 })
    await emit(setHost, 'game:submitTurn', { darts: [{ segment: 20, multiplier: 3 }, { segment: 7, multiplier: 3 }, { segment: 20, multiplier: 2 }] })
    const training = await client(server.url, sockets)
    const { response: practiceRoom, snapshot: emptyPractice } = await eventWithSnapshot(training, 'room:create', {
      name: 'Practice', settings: { ...practice, startScore: 121 },
    })
    assert.equal(emptyPractice.match.practiceStats.totals.visits, 0)
    const finish = { darts: [{ segment: 20, multiplier: 3 }, { segment: 7, multiplier: 3 }, { segment: 20, multiplier: 2 }] }
    const firstPracticeLeg = (await eventWithSnapshot(training, 'game:submitTurn', finish)).snapshot.match
    assert.equal(firstPracticeLeg.status, 'LIVE')
    assert.equal(firstPracticeLeg.leg.legNumber, 2)
    assert.equal(firstPracticeLeg.leg.players[0].remaining, 121)
    assert.equal(firstPracticeLeg.practiceStats.totals.threeDartAvg, 121)
    assert.equal(firstPracticeLeg.practiceStats.totals.highestFinish, 121)
    const finishedLegStats = {
      legNumber: 1, remaining: 0, completed: true, visits: 1, dartsThrown: 3,
      highestVisit: 121, finish: 121, threeDartAvg: 121,
    }
    assert.deepEqual(firstPracticeLeg.practiceStats.legs, [finishedLegStats])

    const undone = (await eventWithSnapshot(training, 'game:undoLastTurn', { hostSecret: practiceRoom.hostSecret })).snapshot.match
    assert.equal(undone.status, 'LIVE')
    assert.equal(undone.leg.legNumber, 1)
    assert.equal(undone.legsWonByPlayerId[practiceRoom.playerId], 0)
    assert.deepEqual(undone.practiceStats, emptyPractice.match.practiceStats)

    await eventWithSnapshot(training, 'game:submitTurn', finish)
    const secondPracticeLeg = (await eventWithSnapshot(training, 'game:submitTurn', finish)).snapshot.match
    assert.equal(secondPracticeLeg.currentLegIndex, 2)
    assert.equal(secondPracticeLeg.leg.legNumber, 3)
    assert.equal(secondPracticeLeg.leg.players[0].remaining, 121)
    assert.equal(secondPracticeLeg.legsWonByPlayerId[practiceRoom.playerId], 2)
    assert.equal(secondPracticeLeg.statsByPlayerId[practiceRoom.playerId].dartsThrown, 6)
    assert.equal(secondPracticeLeg.practiceStats.totals.completed, 2)
    assert.equal(secondPracticeLeg.practiceStats.totals.dartsThrown, 6)
    const activePracticeLeg = (await eventWithSnapshot(training, 'game:submitTurn', { total: 60 })).snapshot.match
    assert.equal(activePracticeLeg.practiceStats.totals.threeDartAvg, 100.67)
    assert.deepEqual(activePracticeLeg.practiceStats.legs, [
      finishedLegStats,
      { ...finishedLegStats, legNumber: 2 },
      {
        legNumber: 3, remaining: 61, completed: false, visits: 1, dartsThrown: 3,
        highestVisit: 60, finish: null, threeDartAvg: 60,
      },
    ])
    const removedVisit = await eventWithSnapshot(training, 'game:undoLastTurn', { hostSecret: practiceRoom.hostSecret })
    assert.deepEqual(removedVisit.snapshot.match.practiceStats, secondPracticeLeg.practiceStats)

    const spectator = await client(server.url, sockets)
    await emit(spectator, 'room:join', { code: practiceRoom.code, name: 'Spectator', asSpectator: true })
    await emit(training, 'room:leave')

    // Kill immediately after the successful acknowledgements, like the Windows updater.
    await stopServer(server)
    for (const socket of sockets) socket.close()
    server = await startServer(cwd)
    const resumedHost = await client(server.url, sockets)
    const resumed = await eventWithSnapshot(resumedHost, 'room:join', { code, name: 'Host', hostSecret })
    assert.equal(resumed.snapshot.room.shareHostBoard, true)
    assert.equal(resumed.snapshot.match.status, 'LIVE')
    assert.equal(resumed.snapshot.match.settings.startScore, 301)
    assert.equal(resumed.snapshot.match.leg.players[0].remaining, 241)
    assert.equal(resumed.snapshot.match.players[resumed.snapshot.match.leg.currentPlayerIndex].id, local.id)
    assert.deepEqual(new Set(resumed.response.controlledPlayerIds), new Set([created.playerId, local.id]))
    await emit(resumedHost, 'game:submitTurn', { total: 85 })
    const remoteBlocked = await resumedHost.timeout(3000).emitWithAck('game:submitTurn', { total: 41 })
    assert.equal(remoteBlocked.code, 'NOT_YOUR_TURN')
    const resumedGuest = await client(server.url, sockets)
    const joinedGuest = await eventWithSnapshot(resumedGuest, 'room:join', { code, name: 'Remote' })
    assert.equal(joinedGuest.response.playerId, remote.playerId)
    const { snapshot } = await eventWithSnapshot(resumedGuest, 'game:submitTurn', { total: 41 })
    assert.deepEqual(snapshot.match.leg.turns.map((turn) => turn.scoreTotal), [60, 85, 41])
    assert.deepEqual(snapshot.match.leg.players.map((player) => player.remaining), [241, 216, 260])

    const resumedAround = await client(server.url, sockets)
    const restoredAround = await eventWithSnapshot(resumedAround, 'room:join', { code: aroundRoom.code, name: 'Around', hostSecret: aroundRoom.hostSecret })
    assert.equal(restoredAround.snapshot.room.shareHostBoard, false)
    assert.equal(restoredAround.snapshot.match.leg.players[0].remaining, 2)
    const resumedTraining = await client(server.url, sockets)
    const restoredPractice = await eventWithSnapshot(resumedTraining, 'room:join', {
      code: practiceRoom.code, name: 'Practice', hostSecret: practiceRoom.hostSecret,
    })
    assert.equal(restoredPractice.response.role, 'PLAYER')
    assert.equal(restoredPractice.response.playerId, practiceRoom.playerId)
    assert.equal(restoredPractice.snapshot.match.status, 'LIVE')
    assert.equal(restoredPractice.snapshot.match.leg.legNumber, 3)
    assert.equal(restoredPractice.snapshot.match.leg.players[0].remaining, 121)
    assert.deepEqual(restoredPractice.snapshot.match.practiceStats, secondPracticeLeg.practiceStats)
    const continuedPractice = await eventWithSnapshot(resumedTraining, 'game:submitTurn', { total: 60 })
    assert.equal(continuedPractice.snapshot.match.leg.players[0].remaining, 61)
    assert.deepEqual(continuedPractice.snapshot.match.practiceStats, activePracticeLeg.practiceStats)
    const resumedSetHost = await client(server.url, sockets)
    const restoredSet = await eventWithSnapshot(resumedSetHost, 'room:join', { code: setRoom.code, name: 'Set player', hostSecret: setRoom.hostSecret })
    assert.equal(restoredSet.snapshot.match.currentSetNumber, 2)
    assert.equal(restoredSet.snapshot.match.currentLegIndex, 1)
    assert.equal(restoredSet.snapshot.match.setsWonByPlayerId[setRoom.playerId], 1)
    assert.equal(restoredSet.snapshot.match.leg.players[0].remaining, 121)
  } finally {
    for (const socket of sockets) socket.close()
    await stopServer(server)
    await rm(cwd, { recursive: true, force: true })
  }
})

test('lists only authorized open matches and restores the owner on another device', { timeout: 40_000 }, async () => {
  const cwd = await mkdtemp(path.join(process.env.DARTCOUNTER_TEST_TMPDIR || os.tmpdir(), 'dartcounter-my-matches-'))
  const sockets = new Set()
  const ownerDevice = randomBytes(32).toString('hex')
  const guestDevice = randomBytes(32).toString('hex')
  let server
  try {
    server = await startServer(cwd)
    const registration = await fetch(`${server.url}/api/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'owner@example.test', password: 'fixture-only-2026', displayName: 'Owner' }),
    })
    assert.ok(registration.ok)
    const { token } = await registration.json()
    const owner = await client(server.url, sockets)
    const guest = await client(server.url, sockets)
    const outsider = await client(server.url, sockets)
    const match = await emit(owner, 'room:create', { name: 'Owner', authToken: token, deviceKey: ownerDevice, settings: x01, title: 'Private match' })
    const joinedGuest = await emit(guest, 'room:join', { code: match.code, name: 'Guest', deviceKey: guestDevice })
    await emit(owner, 'lobby:startGame', { hostSecret: match.hostSecret, startingPlayerIndex: 0 })
    await emit(owner, 'game:submitTurn', { total: 60 })
    const lobby = await emit(owner, 'room:create', { name: 'Owner', authToken: token, deviceKey: ownerDevice, settings: around })
    const drill = await emit(owner, 'room:create', {
      name: 'Owner', authToken: token, deviceKey: ownerDevice, settings: { ...practice, practiceMode: 'DOUBLES' }, isPublic: true,
    })
    await emit(owner, 'game:submitTurn', { darts: [{ segment: 1, multiplier: 2 }] })
    assert.ok(!(await emit(outsider, 'rooms:listPublic')).rooms.some((room) => room.code === drill.code))
    const finished = await emit(owner, 'room:create', { name: 'Owner', authToken: token, settings: { ...x01, startScore: 121, legsToWin: 1 } })
    await emit(owner, 'lobby:startGame', { hostSecret: finished.hostSecret, startingPlayerIndex: 0 })
    await emit(owner, 'game:submitTurn', { darts: [{ segment: 20, multiplier: 3 }, { segment: 7, multiplier: 3 }, { segment: 20, multiplier: 2 }] })

    assert.deepEqual((await emit(outsider, 'rooms:listMine', { hostProofs: [{ code: match.code, hostSecret: 'wrong' }] })).matches, [])
    const viaProof = await emit(outsider, 'rooms:listMine', { hostProofs: [{ code: match.code, hostSecret: match.hostSecret }] })
    assert.deepEqual(viaProof.matches.map((room) => [room.code, room.role]), [[match.code, 'HOST']])
    assert.ok(!Object.hasOwn(viaProof.matches[0], 'hostSecret'))
    const forged = await emit(outsider, 'room:join', { code: match.code, name: 'Guest', deviceKey: ownerDevice })
    assert.equal(forged.role, 'SPECTATOR')

    await stopServer(server)
    for (const socket of sockets) socket.close()
    server = await startServer(cwd)
    const newDevice = await client(server.url, sockets)
    const ownRooms = await emit(newDevice, 'rooms:listMine', { authToken: token })
    assert.deepEqual(new Set(ownRooms.matches.map((room) => `${room.code}:${room.status}:${room.role}`)),
      new Set([`${match.code}:LIVE:HOST`, `${lobby.code}:LOBBY:HOST`, `${drill.code}:LIVE:HOST`]))
    assert.equal(ownRooms.matches.find((room) => room.code === drill.code).practiceMode, 'DOUBLES')
    const resumedDrill = await eventWithSnapshot(newDevice, 'room:join', { code: drill.code, name: 'Owner', authToken: token })
    assert.equal(resumedDrill.response.hostSecret, drill.hostSecret)
    assert.equal(resumedDrill.snapshot.match.leg.players[0].remaining, 2)
    const joined = await eventWithSnapshot(newDevice, 'room:join', { code: match.code, name: 'Owner', authToken: token })
    assert.equal(joined.response.hostSecret, match.hostSecret)
    assert.equal(joined.snapshot.match.leg.players[0].remaining, 241)
    assert.ok(joined.snapshot.clients.find((entry) => entry.socketId === newDevice.id)?.isHost)

    const guestBrowser = await client(server.url, sockets)
    const theirRooms = await emit(guestBrowser, 'rooms:listMine', { deviceKey: guestDevice })
    assert.deepEqual(theirRooms.matches.map((room) => [room.code, room.role]), [[match.code, 'PLAYER']])
    const resumed = await eventWithSnapshot(guestBrowser, 'room:join', { code: match.code, name: 'Different display name', deviceKey: guestDevice })
    assert.equal(resumed.response.playerId, joinedGuest.playerId)
    assert.equal(resumed.response.hostSecret, undefined)
    const scored = await eventWithSnapshot(guestBrowser, 'game:submitTurn', { total: 45 })
    assert.deepEqual(scored.snapshot.match.leg.turns.map((visit) => visit.scoreTotal), [60, 45])
  } finally {
    for (const socket of sockets) socket.close()
    await stopServer(server)
    await rm(cwd, { recursive: true, force: true })
  }
})

test('saves private practice stats for confirmed visits, including undo and server restart', { timeout: 40_000 }, async () => {
  const cwd = await mkdtemp(path.join(process.env.DARTCOUNTER_TEST_TMPDIR || os.tmpdir(), 'dartcounter-practice-stats-'))
  const sockets = new Set()
  let server
  try {
    server = await startServer(cwd)

    async function register(email, displayName) {
      const response = await fetch(`${server.url}/api/auth/register`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, displayName, password: 'fixture-practice-stats' }),
      })
      assert.equal(response.status, 200)
      return (await response.json()).token
    }

    async function getStats(token) {
      const response = await fetch(`${server.url}/api/stats/me`, { headers: { authorization: `Bearer ${token}` } })
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      return (await response.json()).stats
    }

    const token = await register('practice-owner@example.test', 'Practice owner')
    const otherToken = await register('practice-other@example.test', 'Other user')
    const initialStats = await getStats(token)
    const auth = { name: 'Practice owner', authToken: token }
    let player = await client(server.url, sockets)
    const room = await emit(player, 'room:create', { ...auth, settings: { ...practice, startScore: 121 } })
    const submit = (payload) => eventWithSnapshot(player, 'game:submitTurn', payload)
    const undo = (hostSecret) => eventWithSnapshot(player, 'game:undoLastTurn', { hostSecret })
    const finish = { darts: [{ segment: 20, multiplier: 3 }, { segment: 7, multiplier: 3 }, { segment: 20, multiplier: 2 }] }

    assert.deepEqual((await getStats(token)).practice, initialStats.practice)
    await submit({ total: 60 })
    const unfinished = (await getStats(token)).practice.X01
    assert.equal(unfinished.allTime.threeDartAvg, 60)
    assert.equal(unfinished.allTime.completed, 0)
    assert.equal(unfinished.recent[0].remaining, 61)

    const bust = await submit({ total: 100 })
    assert.equal(bust.snapshot.match.leg.turns.at(-1).isBust, true)
    assert.equal((await getStats(token)).practice.X01.allTime.threeDartAvg, 30)
    await undo(room.hostSecret)
    assert.deepEqual((await getStats(token)).practice.X01, unfinished)
    await undo(room.hostSecret)
    assert.deepEqual((await getStats(token)).practice, initialStats.practice)

    await submit(finish)
    assert.equal((await getStats(token)).practice.X01.recent.length, 1)
    await undo(room.hostSecret)
    assert.deepEqual((await getStats(token)).practice, initialStats.practice)
    await submit(finish)

    player.close()
    player = await client(server.url, sockets)
    await emit(player, 'room:join', { ...auth, code: room.code })
    await submit({ total: 60 })
    const x01Stats = (await getStats(token)).practice.X01
    assert.equal(x01Stats.allTime.sessions, 1)
    assert.equal(x01Stats.allTime.visits, 2)
    assert.equal(x01Stats.allTime.completed, 1)
    assert.equal(x01Stats.allTime.highestFinish, 121)
    assert.equal(x01Stats.allTime.threeDartAvg, 90.5)
    assert.deepEqual(x01Stats.recent.map((leg) => [leg.legNumber, leg.completed, leg.dartsThrown]), [[2, false, 3], [1, true, 3]])

    const miss = { segment: 0, multiplier: 0 }
    const random = await eventWithSnapshot(player, 'room:create', { ...auth, settings: { ...practice, practiceMode: 'RANDOM_CHECKOUT' } })
    const target = random.snapshot.match.leg.players[0].remaining
    const randomVisit = await submit({ darts: [miss] })
    const randomStats = (await getStats(token)).practice.RANDOM_CHECKOUT
    assert.equal(randomStats.recent[0].startScore, target)
    assert.equal(randomStats.allTime.threeDartAvg, 0)
    assert.equal(randomStats.allTime.dartsThrown, 1)
    assert.equal(randomVisit.snapshot.match.practiceStats.totals.threeDartAvg, 0)

    await eventWithSnapshot(player, 'room:create', { ...auth, settings: { ...practice, practiceMode: 'DOUBLES' } })
    const doublesVisit = await submit({ darts: [miss, { segment: 1, multiplier: 2 }, { segment: 1, multiplier: 2 }] })
    const doubles = (await getStats(token)).practice.DOUBLES
    assert.equal(doubles.allTime.hitRate, 33.33)
    assert.deepEqual(doubles.targets, [{ segment: 1, attempts: 2, hits: 1 }, { segment: 2, attempts: 1, hits: 0 }])
    assert.equal(doublesVisit.snapshot.match.practiceStats.totals.hitRate, doubles.allTime.hitRate)
    assert.deepEqual(doublesVisit.snapshot.match.practiceStats.targets, doubles.targets)

    const { response: trebleRoom } = await eventWithSnapshot(player, 'room:create', { ...auth, settings: { ...practice, practiceMode: 'TRIPLES' } })
    const trebles = Array.from({ length: 20 }, (_, index) => ({ segment: index + 1, multiplier: 3 }))
    for (let index = 0; index < 18; index += 3) await submit({ darts: trebles.slice(index, index + 3) })
    const lastTrebleVisit = await submit({ darts: [...trebles.slice(18), miss] })
    const completedRun = (await getStats(token)).practice.TRIPLES
    assert.equal(completedRun.allTime.completed, 1)
    assert.equal(completedRun.allTime.hitRate, 100)
    assert.equal(completedRun.allTime.dartsThrown, 20)
    assert.equal(lastTrebleVisit.snapshot.match.status, 'FINISHED')
    assert.equal(lastTrebleVisit.snapshot.match.practiceStats.totals.dartsThrown, 20)
    assert.equal((await undo(trebleRoom.hostSecret)).snapshot.match.status, 'LIVE')
    const undoneRun = (await getStats(token)).practice.TRIPLES
    assert.equal(undoneRun.allTime.completed, 0)
    assert.equal(undoneRun.allTime.dartsThrown, 18)
    assert.equal(undoneRun.recent[0].remaining, 19)

    await emit(player, 'room:create', { name: 'Anonymous player', settings: practice })
    await submit({ total: 99 })
    const saved = await getStats(token)
    assert.deepEqual(saved.practice, { X01: x01Stats, RANDOM_CHECKOUT: randomStats, DOUBLES: doubles, TRIPLES: undoneRun })
    assert.deepEqual(saved.allTime, initialStats.allTime)
    assert.deepEqual(saved.byMode, initialStats.byMode)
    assert.equal((await fetch(`${server.url}/api/stats/me`)).status, 401)
    assert.deepEqual((await getStats(otherToken)).practice, initialStats.practice)
    const global = await (await fetch(`${server.url}/api/stats/global`)).json()
    assert.deepEqual(Object.keys(global.records.byMode), ['X01', 'AROUND'])
    const friends = await (await fetch(`${server.url}/api/stats/friends`, { headers: { authorization: `Bearer ${token}` } })).json()
    assert.ok(!Object.hasOwn(friends.rows[0], 'practice'))

    await stopServer(server)
    server = await startServer(cwd)
    assert.deepEqual((await getStats(token)).practice, saved.practice)

    const { users } = JSON.parse(await readFile(path.join(cwd, 'data', 'auth-store.json'), 'utf8'))
    const legacyFolder = path.join(cwd, 'data', 'practice-stats', users.find((user) => user.email === 'practice-owner@example.test').id)
    await mkdir(legacyFolder, { recursive: true })
    await writeFile(path.join(legacyFolder, '1-LEGACY.json'), JSON.stringify({
      mode: 'X01',
      legs: [{
        legNumber: 1, updatedAt: 1, startScore: 301, remaining: 241, completed: false,
        visits: 1, dartsThrown: 3, pointsScored: 60, highestVisit: 60, finish: null, targets: [],
      }],
    }))
    const withLegacy = (await getStats(token)).practice.X01
    assert.equal(withLegacy.allTime.sessions, 2)
    assert.equal(withLegacy.allTime.visits, 3)
  } finally {
    for (const socket of sockets) socket.close()
    await stopServer(server)
    await rm(cwd, { recursive: true, force: true })
  }
})
