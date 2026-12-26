'use client'

import { useRef, useState } from 'react'
import { boardCommandMessages, boardErrorMessage } from '../../../src/integrations/autodarts-board-messages'
import { commandLocalBoard } from '../../../src/integrations/autodarts-local'

type BoardAction = 'start' | 'calibrate' | 'reset'

export default function AutodartsBoardControls({ serverUrl, browserBoardUrl, disabled = false, showHelp = true }: {
  serverUrl?: string
  browserBoardUrl?: string
  disabled?: boolean
  showHelp?: boolean
}) {
  const [action, setAction] = useState<BoardAction | null>(null)
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null)
  const sending = useRef(false)

  async function send(command: BoardAction) {
    if (disabled || sending.current) return
    sending.current = true
    setAction(command)
    setFeedback(null)
    try {
      const token = localStorage.getItem('dc_authToken')
      if (!token) throw new Error('Sign in to control your Autodarts board.')
      if (browserBoardUrl) {
        const outcome = await commandLocalBoard(new URL(browserBoardUrl), command).catch((error: unknown) => {
          throw new Error(boardErrorMessage(error instanceof Error ? error.message : '', true))
        })
        setFeedback({ message: boardCommandMessages[outcome], error: false })
        return
      }
      const response = await fetch(`${serverUrl}/api/auth/autodarts-board/command`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ action: command }),
      })
      const data = await response.json().catch(() => null)
      if (!response.ok || !data?.ok) throw new Error(data?.message ?? 'Could not send the board command.')
      setFeedback({ message: data.message, error: false })
    } catch (error) {
      setFeedback({ message: error instanceof Error ? error.message : 'Could not send the board command.', error: true })
    } finally {
      sending.current = false
      setAction(null)
    }
  }

  return (
    <div className="col" role="group" aria-label="Autodarts board controls">
      <div className="row">
        <button type="button" className="btn btnPrimary" disabled={disabled || action !== null} onClick={() => void send('start')}>
          {action === 'start' ? 'Starting…' : 'Start board'}
        </button>
        <button type="button" className="btn" disabled={disabled || action !== null} onClick={() => void send('calibrate')}>
          {action === 'calibrate' ? 'Calibrating…' : 'Calibrate board'}
        </button>
        <button type="button" className="btn" disabled={disabled || action !== null} onClick={() => void send('reset')}>
          {action === 'reset' ? 'Resetting…' : 'Reset detection'}
        </button>
      </div>
      {showHelp ? <p className="help">Remove all darts first. Use Reset detection if Autodarts misses their removal.</p> : null}
      {action === 'calibrate' ? <p className="help" role="status">Waiting for Board Manager to finish calibrating…</p> : null}
      {feedback ? <p className={feedback.error ? 'formError' : 'help'} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p> : null}
    </div>
  )
}
