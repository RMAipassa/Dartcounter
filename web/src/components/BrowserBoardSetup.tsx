'use client'

import { useEffect, useState } from 'react'
import { boardErrorMessage } from '../../../src/integrations/autodarts-board-messages'
import { testLocalBoard } from '../../../src/integrations/autodarts-local'
import { getBrowserBoard, parseBrowserBoardUrl, removeBrowserBoard, saveBrowserBoard } from '@/lib/autodarts-browser'
import AutodartsBoardControls from './AutodartsBoardControls'

export default function BrowserBoardSetup({ userId }: { userId: string }) {
  const [address, setAddress] = useState('')
  const [saved, setSaved] = useState('')
  const [testing, setTesting] = useState(false)
  const [feedback, setFeedback] = useState<{ message: string; error: boolean } | null>(null)

  useEffect(() => {
    const board = getBrowserBoard()
    if (board?.userId !== userId) return
    setAddress(board.url)
    setSaved(board.url)
  }, [userId])

  const boardUrl = parseBrowserBoardUrl(address)

  function save() {
    if (!boardUrl) {
      setFeedback({ message: 'Enter the local Board Manager address, including its port.', error: true })
      return
    }
    saveBrowserBoard({ userId, url: boardUrl.origin })
    setSaved(boardUrl.origin)
    setAddress(boardUrl.origin)
    setFeedback({ message: 'Board saved on this browser. Use Test connection to check local network access.', error: false })
  }

  async function test() {
    if (!boardUrl) return
    setTesting(true)
    setFeedback(null)
    try {
      await testLocalBoard(boardUrl, 20_000)
      setFeedback({ message: 'This browser can reach the board, and detection is running.', error: false })
    } catch (error) {
      setFeedback({ message: boardErrorMessage(error instanceof Error ? error.message : '', true), error: true })
    } finally {
      setTesting(false)
    }
  }

  function remove() {
    removeBrowserBoard(userId)
    setSaved('')
    setAddress('')
    setFeedback(null)
  }

  return (
    <section className="card sectionCard col">
      <div className="row spread">
        <h2 className="sectionTitle">Connect from this browser</h2>
        <span className="pill">{saved ? 'Board saved' : 'No board saved'}</span>
      </div>
      <p className="help sectionMuted">Use this to play from different homes. Each player opens Dartcounter in Chrome or Edge on their own board’s Wi-Fi and allows local network access when asked. Keep the scoring page open while playing.</p>
      <label className="settingsField">Local Board Manager address
        <input type="url" className="input" placeholder="http://192.168.1.50:3180" value={address} disabled={testing}
          onChange={(event) => { setAddress(event.target.value); setFeedback(null) }} />
      </label>
      <div className="row">
        <button type="button" className="btn btnPrimary" disabled={testing || !address.trim()} onClick={save}>Save on this browser</button>
        <button type="button" className="btn" disabled={testing || !boardUrl} onClick={() => void test()}>{testing ? 'Testing…' : 'Test connection'}</button>
        {saved ? <button type="button" className="btn" disabled={testing} onClick={remove}>Remove browser board</button> : null}
      </div>
      {saved ? <AutodartsBoardControls browserBoardUrl={saved} disabled={testing || boardUrl?.origin !== saved} /> : null}
      {feedback ? <p className={feedback.error ? 'formError' : 'help'} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p> : null}
    </section>
  )
}
