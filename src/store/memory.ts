import { randomBytes } from 'crypto'
import { GameRuleError } from '../game/errors'
import type { GameSettings, Player, PlayerId, X01MatchState } from '../game/types'
import type { z } from 'zod'
import { readSavedMatches, removeSavedMatch, writeSavedMatch, type SavedMatch } from './saved-matches'

export type RoomCode = string

export type ClientInfo = {
  socketId: string
  name: string
  userId?: string
  deviceHash?: string
  isHost: boolean
  role: 'PLAYER' | 'SPECTATOR'
}

export type RoomState = {
  code: RoomCode
  title: string
  isPublic: boolean
  createdAt: number
  clients: Map<string, ClientInfo>
  hostSecret: string
  hostUserId: string | null
  controllerSocketIdByPlayerId: Record<string, string>
  playerUserIdByPlayerId: Record<string, string>
  guestDevicesByPlayerId: Record<string, string>
  localOwnerByPlayerId: Record<string, string>
  autodartsBoundUserId: string | null
  statsRecorded: boolean
  match: X01MatchState
  emptyDeleteTimer: NodeJS.Timeout | null
}

const rooms = new Map<RoomCode, RoomState>()

const ROOM_DELETE_DELAY_MS = 120_000

export function restoreRooms(settings: z.ZodType<GameSettings>): RoomState[] {
  return readSavedMatches(settings).map((saved) => {
    const room: RoomState = {
      ...saved, clients: new Map(), controllerSocketIdByPlayerId: {}, autodartsBoundUserId: null, emptyDeleteTimer: null,
    }
    rooms.set(room.code, room)
    return room
  })
}

function savedFields(room: RoomState): SavedMatch {
  const { code, title, isPublic, createdAt, hostSecret, hostUserId, playerUserIdByPlayerId, guestDevicesByPlayerId, localOwnerByPlayerId, statsRecorded, match } = room
  return { code, title, isPublic, createdAt, hostSecret, hostUserId, playerUserIdByPlayerId, guestDevicesByPlayerId, localOwnerByPlayerId, statsRecorded, match }
}

export function persistRoom(room: RoomState, wasSaved = false): void {
  try {
    if (room.match.settings.gameType !== 'PRACTICE') writeSavedMatch(savedFields(room))
    else if (wasSaved) removeSavedMatch(room.code)
  } catch (error) {
    console.error(`[matches] Could not save room ${room.code}`, error instanceof Error ? error.message : error)
    throw new GameRuleError('MATCH_SAVE_FAILED', 'Could not save this match. The change was not applied.')
  }
}

export function updateSavedRoom<T>(room: RoomState, update: () => T): T {
  const previous = structuredClone(savedFields(room))
  const controllers = { ...room.controllerSocketIdByPlayerId }
  try {
    const result = update()
    persistRoom(room, previous.match.settings.gameType !== 'PRACTICE')
    return result
  } catch (error) {
    Object.assign(room, previous, { controllerSocketIdByPlayerId: controllers })
    throw error
  }
}

function randomId(bytes: number): string {
  // URL-safe, no padding
  return randomBytes(bytes).toString('base64url')
}

function randomRoomCode(): RoomCode {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let out = ''
  for (let i = 0; i < 6; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)]
  return out
}

export function createRoom(args: { hostName: string; settings: GameSettings }): RoomState {
  const now = Date.now()
  let code = randomRoomCode()
  while (rooms.has(code)) code = randomRoomCode()

  const hostSecret = randomId(18)

  const match: X01MatchState = {
    status: 'LOBBY',
    settings: args.settings,
    lockedAt: null,
    players: [],
    currentLegIndex: 0,
    legs: [
      {
        setNumber: 1,
        legNumber: 1,
        startingPlayerIndex: 0,
        turns: [],
        winnerPlayerId: null,
      },
    ],
    legsWonByPlayerId: {},
    legsWonInCurrentSetByPlayerId: {},
    setsWonByPlayerId: {},
    currentSetNumber: 1,
  }

  const room: RoomState = {
    code,
    title: '',
    isPublic: false,
    createdAt: now,
    clients: new Map(),
    hostSecret,
    hostUserId: null,
    controllerSocketIdByPlayerId: {},
    playerUserIdByPlayerId: {},
    guestDevicesByPlayerId: {},
    localOwnerByPlayerId: {},
    autodartsBoundUserId: null,
    statsRecorded: false,
    match,
    emptyDeleteTimer: null,
  }
  rooms.set(code, room)
  return room
}

export function listPublicRooms() {
  const out: Array<{
    code: RoomCode
    title: string
    createdAt: number
    isPublic: boolean
    status: X01MatchState['status']
    playersCount: number
    clientsCount: number
  }> = []

  for (const room of rooms.values()) {
    if (!room.isPublic || room.clients.size === 0) continue
    out.push({
      code: room.code,
      title: room.title,
      createdAt: room.createdAt,
      isPublic: room.isPublic,
      status: room.match.status,
      playersCount: room.match.players.length,
      clientsCount: room.clients.size,
    })
  }

  out.sort((a, b) => b.createdAt - a.createdAt)
  return out
}

export function getRoom(code: RoomCode): RoomState {
  const room = rooms.get(code)
  if (!room) throw new GameRuleError('ROOM_NOT_FOUND', 'Room not found', { code })
  return room
}

export function listLiveX01RoomsForUser(userId: string): RoomState[] {
  return [...rooms.values()].filter((room) =>
    room.match.status === 'LIVE' &&
    room.match.settings.gameType === 'X01' &&
    room.clients.size > 0 &&
    Object.values(room.playerUserIdByPlayerId).includes(userId),
  )
}

export function canHostRoom(room: RoomState, userId?: string, hostSecret?: string) {
  return Boolean((userId && room.hostUserId === userId) || (hostSecret && room.hostSecret === hostSecret))
}

export function listMyOpenMatches(args: { userId?: string; deviceHash?: string; hostProofs: Map<string, string> }) {
  const matches = []
  for (const room of rooms.values()) {
    const { gameType } = room.match.settings
    if (gameType === 'PRACTICE' || room.match.status === 'FINISHED') continue
    const host = canHostRoom(room, args.userId, args.hostProofs.get(room.code))
    const participant = room.match.players.some(({ id }) =>
      (args.userId && room.playerUserIdByPlayerId[id] === args.userId) ||
      (args.deviceHash && room.guestDevicesByPlayerId[id] === args.deviceHash),
    )
    if (!host && !participant) continue
    let lastPlayedAt = room.createdAt
    for (const leg of room.match.legs) lastPlayedAt = Math.max(lastPlayedAt, leg.turns.at(-1)?.createdAt ?? 0)
    matches.push({
      code: room.code,
      title: room.title,
      gameType,
      startScore: room.match.settings.gameType === 'X01' ? room.match.settings.startScore : undefined,
      status: room.match.status,
      role: host ? 'HOST' : 'PLAYER',
      players: room.match.players.map((p) => p.name),
      lastPlayedAt,
    })
  }
  return matches.sort((a, b) => b.lastPlayedAt - a.lastPlayedAt)
}

export function deleteRoom(code: RoomCode): void {
  const room = rooms.get(code)
  if (room?.emptyDeleteTimer) {
    clearTimeout(room.emptyDeleteTimer)
    room.emptyDeleteTimer = null
  }
  rooms.delete(code)
}

export function addClient(room: RoomState, client: ClientInfo): void {
  if (room.emptyDeleteTimer) {
    clearTimeout(room.emptyDeleteTimer)
    room.emptyDeleteTimer = null
  }
  room.clients.set(client.socketId, client)
}

export function getClient(room: RoomState, socketId: string): ClientInfo | null {
  return room.clients.get(socketId) ?? null
}

export function removeClient(room: RoomState, socketId: string): void {
  room.clients.delete(socketId)

  if (room.match.settings.gameType === 'PRACTICE' && room.clients.size === 0 && !room.emptyDeleteTimer) {
    room.emptyDeleteTimer = setTimeout(() => {
      // if the room still exists and still empty, delete
      const r = rooms.get(room.code)
      if (!r) return
      if (r.clients.size !== 0) return
      rooms.delete(room.code)
    }, ROOM_DELETE_DELAY_MS)
  }
}

export function isRoomEmpty(room: RoomState): boolean {
  return room.clients.size === 0
}

export function assertHost(room: RoomState, hostSecret?: string): void {
  if (!hostSecret || hostSecret !== room.hostSecret) {
    throw new GameRuleError('NOT_HOST', 'Host privileges required')
  }
}

export function addPlayer(room: RoomState, name: string): Player {
  const trimmed = name.trim()
  if (!trimmed) throw new GameRuleError('INVALID_PLAYER', 'Player name is required')
  if (trimmed.length > 32) throw new GameRuleError('INVALID_PLAYER', 'Player name is too long')

  const existingNames = new Set(room.match.players.map((p) => p.name.toLowerCase()))
  if (existingNames.has(trimmed.toLowerCase())) {
    throw new GameRuleError('INVALID_PLAYER', 'Player name already exists')
  }

  const id: PlayerId = randomId(8)
  const player: Player = {
    id,
    name: trimmed,
    orderIndex: room.match.players.length,
  }

  room.match.players.push(player)
  room.match.legsWonByPlayerId[player.id] = 0
  room.match.legsWonInCurrentSetByPlayerId[player.id] = 0
  room.match.setsWonByPlayerId[player.id] = 0
  return player
}

export function reorderPlayers(room: RoomState, playerIdsInOrder: PlayerId[]): void {
  const existing = new Map(room.match.players.map((p) => [p.id, p] as const))
  if (playerIdsInOrder.length !== room.match.players.length) {
    throw new GameRuleError('INVALID_PLAYER_ORDER', 'Order list length mismatch')
  }
  for (const id of playerIdsInOrder) {
    if (!existing.has(id)) throw new GameRuleError('INVALID_PLAYER_ORDER', 'Unknown player in order', { id })
  }
  const seen = new Set<PlayerId>()
  for (const id of playerIdsInOrder) {
    if (seen.has(id)) throw new GameRuleError('INVALID_PLAYER_ORDER', 'Duplicate player in order', { id })
    seen.add(id)
  }

  room.match.players = playerIdsInOrder.map((id, idx) => ({ ...existing.get(id)!, orderIndex: idx }))
}
