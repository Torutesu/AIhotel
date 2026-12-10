"use client"

import { useEffect, useState } from "react"

export function jstDate(now = new Date()): string {
  return new Date(now.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/** 開いたままの日付変更と、休止後の復帰の両方で日本時間を更新する。 */
export function useJstDate(): string {
  const [today, setToday] = useState(() => jstDate())
  useEffect(() => {
    const refresh = () => setToday(jstDate())
    const timer = window.setInterval(refresh, 30_000)
    window.addEventListener("focus", refresh)
    document.addEventListener("visibilitychange", refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("focus", refresh)
      document.removeEventListener("visibilitychange", refresh)
    }
  }, [])
  return today
}
