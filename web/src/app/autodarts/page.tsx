export default function AutodartsGuidePage() {
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="card" style={{ padding: 16 }}>
        <h1 className="title">Autodarts Setup Guide</h1>
        <p className="subtitle">How to connect a real autodarts board to Dartcounter</p>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div style={{ fontSize: 16, marginBottom: 8 }}>1) Start detection in Autodarts</div>
        <div className="help">Calibrate your cameras and start detection in Autodarts Desktop or Board Manager. To find the address, sign in at <a href="https://play.autodarts.com">play.autodarts.com</a>, open Profile → Devices, and click the Board Manager grid icon on your running board. Copy the address shown in the new tab, including the port.</div>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div style={{ fontSize: 16, marginBottom: 8 }}>2) Save and test the board address</div>
        <div className="help">Sign in and open <a href="/account#boards">Account → Boards</a>. Paste the Board Manager address and click <strong>Save board</strong>. If it needs approval, the host can approve it under <strong>Board requests</strong> while signed in on localhost or as a server admin. Click <strong>Check approval</strong>, then <strong>Test connection</strong>. Dartcounter itself needs to be able to reach the address.</div>
      </div>

      <div className="card" style={{ padding: 16 }}>
        <div style={{ fontSize: 16, marginBottom: 8 }}>3) Start a game or practice session</div>
        <div className="help">Autodarts works in X01, Around the Board, every Practice mode, and Daily Checkout. Wait for Autodarts connected, then throw and review your darts. Correct any detections before removing the darts. Dartcounter scores the reviewed visit automatically when the board reports removal. If it doesn't, you can score the visit manually.</div>
      </div>
    </div>
  )
}
