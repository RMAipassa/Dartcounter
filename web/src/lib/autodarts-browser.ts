import type { Socket } from 'socket.io-client'

const storageKey = 'dc_browserBoard'
type BrowserBoard = { userId: string; url: string }

export function parseBrowserBoardUrl(address: string): URL | null {
  const text = address.trim()
  if (!URL.canParse(text)) return null
  const url = new URL(text)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null

  const host = url.hostname
  if (host === 'localhost' || host.endsWith('.local') || host === '[::1]' ||
      /^\[(?:f[cd]|fe[89ab])[0-9a-f]*:/i.test(host)) return new URL(url.origin)
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null
  const [first, second] = host.split('.').map(Number)
  const local = first === 10 || first === 127 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) || (first === 169 && second === 254)
  return local ? new URL(url.origin) : null
}

export function getBrowserBoard(): BrowserBoard | null {
  if (typeof window === 'undefined') return null
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (typeof saved?.userId !== 'string' || typeof saved?.url !== 'string') return null
    const url = parseBrowserBoardUrl(saved.url)
    return url ? { userId: saved.userId, url: url.origin } : null
  } catch {
    return null
  }
}

export function saveBrowserBoard(board: BrowserBoard) {
  localStorage.setItem(storageKey, JSON.stringify(board))
}

export function removeBrowserBoard(userId: string) {
  if (getBrowserBoard()?.userId === userId) localStorage.removeItem(storageKey)
}

export function attachBrowserBoard(socket: Socket) {
  type Capture = { id: string; stop?: () => void; retry?: ReturnType<typeof setTimeout>; error?: string }
  let active: Capture | null = null

  function stopCapture() {
    active?.stop?.()
    clearTimeout(active?.retry)
    active = null
  }

  socket.on('disconnect', stopCapture)
  socket.on('autodarts:browserStop', ({ captureId }: { captureId: string }) => {
    if (active?.id === captureId) stopCapture()
  })

  socket.on('autodarts:browserWatch', ({ captureId, userId }: { captureId: string; userId: string }) => {
    stopCapture()
    const board = getBrowserBoard()
    if (!board || board.userId !== userId || !localStorage.getItem('dc_authToken')) {
      socket.emit('autodarts:browserStatus', { captureId, status: 'ERROR', error: 'BROWSER_BOARD_NOT_CONFIGURED' })
      return
    }

    const capture: Capture = { id: captureId }
    active = capture
    const boardUrl = new URL(board.url)
    const isCurrent = () => active === capture && socket.connected

    function retryAfterError(error: string) {
      if (!isCurrent()) return
      if (capture.error !== error) socket.emit('autodarts:browserStatus', { captureId, status: 'ERROR', error })
      capture.error = error
      capture.retry = setTimeout(connect, 2000)
    }

    async function connect() {
      if (!isCurrent()) return
      try {
        const { watchLocalBoard } = await import('../../../src/integrations/autodarts-local')
        if (!isCurrent()) return
        const stop = await watchLocalBoard(boardUrl, (input) => {
          if (isCurrent()) socket.emit('autodarts:browserInput', { captureId, input: 'type' in input ? input.type : input })
        }, retryAfterError)
        if (!isCurrent()) {
          stop()
          return
        }
        capture.stop = stop
        capture.error = undefined
        socket.emit('autodarts:browserStatus', { captureId, status: 'CONNECTED' })
      } catch (error) {
        retryAfterError(error instanceof Error ? error.message : 'BRIDGE_BOARD_UNREACHABLE')
      }
    }

    void connect()
  })
}
