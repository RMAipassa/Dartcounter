'use client'

import { useState } from 'react'

type RecoveryStatus = {
  isAdmin: boolean
  request: { code: string; expiresAt: number } | null
  adminUntil: number | null
  permanentAdmin: boolean
}

export default function AdminRecovery({ serverUrl }: { serverUrl: string }) {
  const [status, setStatus] = useState<RecoveryStatus | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function load(method: 'GET' | 'POST') {
    setBusy(true)
    setError(null)
    try {
      const token = localStorage.getItem('dc_authToken')
      if (!token) throw new Error('Not signed in.')

      const res = await fetch(`${serverUrl}/api/auth/admin-recovery`, {
        method,
        headers: { authorization: `Bearer ${token}` },
      })
      const data = await res.json().catch(() => null)
      if (!res.ok || !data?.ok) throw new Error(data?.message ?? 'Could not check admin recovery.')
      setStatus(data)
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="card sectionCard sectionFold" onToggle={(event) => {
      if (event.currentTarget.open && !busy) void load('GET')
    }}>
      <summary>Admin recovery</summary>
      <div className="col">
        {status?.isAdmin ? (
          <p className="help" role="status">
            {status.adminUntil
              ? `Temporary admin access is active until ${new Date(status.adminUntil).toLocaleString()}.`
              : status.permanentAdmin ? 'Permanent admin access is active.' : 'Your account already has admin access.'}
          </p>
        ) : (
          <p className="help">If you control this Dartcounter deployment, you can request admin access and approve it through a deployment update.</p>
        )}
        {status?.request && !status.isAdmin ? (
          <div className="col">
            <label className="settingsField">Recovery request code
              <input className="input" readOnly value={status.request.code} onFocus={(event) => event.currentTarget.select()} />
            </label>
            <p className="help">Include this code in the deployment’s <code>admin-recovery.json</code> before {new Date(status.request.expiresAt).toLocaleString()}.</p>
          </div>
        ) : null}
        <div className="row">
          {status && !status.isAdmin && !status.request ? (
            <button className="btn btnPrimary" disabled={busy} onClick={() => void load('POST')}>Create recovery request</button>
          ) : null}
          <button className="btn" disabled={busy} onClick={() => void load('GET')}>Check access</button>
        </div>
        {error ? <p className="formError" role="alert">{error}</p> : null}
      </div>
    </details>
  )
}
