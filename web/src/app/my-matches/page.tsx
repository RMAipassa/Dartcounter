'use client'

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import Icon from '@/components/Icon'
import { getServerUrl } from '@/lib/config'
import { getSocket } from '@/lib/socket'
import { hostProofsForBrowser, rememberRoomRole, roomDeviceKey } from '@/lib/room-session'
import type { PracticeMode } from '@/lib/types'

type OpenMatch = {
  code: string
  title: string
  gameType: 'X01' | 'AROUND' | 'PRACTICE'
  practiceMode?: PracticeMode
  startScore?: number
  status: 'LOBBY' | 'LIVE'
  role: 'HOST' | 'PLAYER'
  players: string[]
  lastPlayedAt: number
}

const practiceFormats: Record<PracticeMode, string> = {
  X01: 'X01 practice',
  RANDOM_CHECKOUT: 'Random checkout practice',
  DOUBLES: 'Doubles practice',
  TRIPLES: 'Trebles practice',
}

function matchFormat(match: OpenMatch): string {
  if (match.gameType === 'PRACTICE') {
    if (match.practiceMode === 'X01' && match.startScore) return `${match.startScore} X01 practice`
    return match.practiceMode ? practiceFormats[match.practiceMode] : 'Practice'
  }
  if (match.gameType === 'AROUND') return 'Around the Board'
  return match.startScore ? `${match.startScore} X01` : 'X01'
}

export default function MyMatchesPage() {
  const [matches, setMatches] = useState<OpenMatch[]>([])
  const [loading, setLoading] = useState(true)
  const [signedIn, setSignedIn] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const authToken = localStorage.getItem('dc_authToken') || undefined
      const socket = getSocket(getServerUrl())
      const credentials = { deviceKey: roomDeviceKey(), hostProofs: hostProofsForBrowser() }
      let result = await socket.emitWithAck('rooms:listMine', { ...credentials, authToken })
      if (result?.code === 'AUTH_INVALID') result = await socket.emitWithAck('rooms:listMine', credentials)
      if (!result?.ok) throw new Error(result?.message ?? 'Could not load your matches.')
      setSignedIn(Boolean(localStorage.getItem('dc_authToken')))
      setMatches(result.matches)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your matches.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  return (
    <main className="col overviewPage">
      <header className="card overviewHero">
        <div className="overviewIdentity">
          <span className="eyebrow">Pick up where you left off</span>
          <h1 className="title">My matches</h1>
          <p className="subtitle">Open matches and practice sessions from this browser or linked to your account.</p>
        </div>
        <Link className="btn btnPrimary" href="/create"><Icon name="plus" /> New match</Link>
      </header>

      <div className="row spread">
        <h2 className="sectionTitle">Open matches</h2>
        <button type="button" className="btn" disabled={loading} onClick={() => void refresh()}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>
      {error ? <p className="formError" role="status">{error}</p> : null}
      {!loading && !error && matches.length === 0 ? <section className="card col lobbyEmpty">
        <h3 className="sectionTitle">No open matches yet</h3>
        <p className="help sectionMuted">Start a match or join one with a room code. Saved matches will appear here.</p>
        <div className="row"><Link className="btn" href="/join">Join with code</Link>{!signedIn ? <Link className="btn" href="/account">Sign in</Link> : null}</div>
      </section> : null}

      <div className="grid2" aria-busy={loading}>
        {matches.map((match) => {
          const live = match.status === 'LIVE'
          const format = matchFormat(match)
          const resumeLabel = match.gameType === 'PRACTICE' ? 'Resume practice' : 'Resume match'
          return <article className="card col sectionCard" key={match.code}>
            <div className="row"><span className="pill">{live ? 'In progress' : 'In lobby'}</span><span className="pill">{match.role === 'HOST' ? 'Host' : 'Player'}</span></div>
            <h3 className="sectionTitle">{match.title || format}</h3>
            <div className="row"><span className="help">{format} · {match.code}</span></div>
            <p className="help sectionMuted">{match.players.join(' · ') || 'No players yet'}</p>
            <div className="row spread">
              <time className="help" dateTime={new Date(match.lastPlayedAt).toISOString()}>{new Date(match.lastPlayedAt).toLocaleDateString()}</time>
              <Link className={live ? 'btn btnPrimary' : 'btn'} href={`/room/${match.code}/${live ? 'game' : 'lobby'}`} onClick={() => rememberRoomRole(match.code, 'PLAYER')}>{live ? resumeLabel : 'Open lobby'} <Icon name="arrow" /></Link>
            </div>
          </article>
        })}
      </div>
    </main>
  )
}
