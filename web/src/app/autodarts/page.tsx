export default function AutodartsGuidePage() {
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card" style={{ padding: 16 }}>
        <h1 className="title">Autodarts Setup Guide</h1>
        <p className="subtitle">How to connect a real autodarts board to Dartcounter</p>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div style={{ fontSize: 16, marginBottom: 8 }}>1) Start detection in Autodarts</div>
        <div className="help">Calibrate your cameras and start detection in Autodarts Desktop or Board Manager. If it runs on another computer on your network, sign in at <a href="https://play.autodarts.com">play.autodarts.com</a>, open Profile → Devices, and click the Board Manager grid icon on your running board. Copy the address shown in the new tab, including the port, into BRIDGE_BOARD_URL below.</div>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div style={{ fontSize: 16, marginBottom: 8 }}>2) Start the Dartcounter bridge</div>
        <div className="help">Run these commands from the Dartcounter repo in PowerShell. For local development, set NEXT_PUBLIC_SERVER_URL=http://localhost:3001 in web/.env.local.</div>
        <pre className="pill" style={{ whiteSpace: 'pre-wrap' }}>{`$env:ENABLE_NEXT = 'false'
$env:AUTODARTS_MODE = 'REAL'
$env:BRIDGE_MODE = 'REAL'
$env:BRIDGE_BOARD_URL = 'http://127.0.0.1:3180'
$env:BRIDGE_BOARD_KEY = [guid]::NewGuid().ToString('N')
Write-Output $env:BRIDGE_BOARD_KEY
npm run dev:all:bridge`}</pre>
        <div className="help">Keep the same pairing key across restarts by saving it in the server&apos;s .env file. For production, run npm run start:bridge alongside Dartcounter after building.</div>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div style={{ fontSize: 16, marginBottom: 8 }}>3) Pair your Dartcounter account</div>
        <div className="help">Sign in and open <a href="/account#boards">Account → Boards</a>. Save <code>local-board</code> as the Board ID. Under Advanced Autodarts credentials, paste the generated pairing key into Access token and click Save credentials. You don&apos;t need to enter your Autodarts email or password in Dartcounter.</div>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div style={{ fontSize: 16, marginBottom: 8 }}>4) Start an X01 match</div>
        <div className="help">Wait for Autodarts connected on your turn. Throw your visit, remove your darts, then review and score it in Dartcounter. A partial visit becomes editable when you remove the detected darts.</div>
      </div>
    </div>
  )
}
