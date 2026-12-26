'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import Icon from './Icon'

export default function ResumeMatch() {
  const [rooms, setRooms] = useState<Array<{ code: string; label: string }>>([])

  useEffect(() => {
    const savedRooms = [
      { code: localStorage.getItem('dc_activeMatch'), label: 'Resume match' },
      { code: localStorage.getItem('dc_activePractice'), label: 'Resume practice' },
    ]
    setRooms(savedRooms.flatMap(({ code, label }) => code && /^[A-Z0-9]{6}$/.test(code) ? [{ code, label }] : []))
  }, [])

  return rooms.map(({ code, label }) => <Link key={label} className="btn" href={`/room/${code}/game`}><Icon name="arrow" /> {label} · {code}</Link>)
}
