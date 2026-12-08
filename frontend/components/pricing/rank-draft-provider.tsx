"use client"

import { createContext, useCallback, useContext, useEffect, useState, type ReactNode, type SetStateAction } from "react"
import type { RankChange } from "@shared/types"
import { useAuth } from "@/components/auth-provider"

type Drafts = Record<string, RankChange>
type Store = Record<string, Drafts>
const DraftContext = createContext<{ store: Store; update: (key: string, action: SetStateAction<Drafts>) => void } | null>(null)

/** Keep unapproved edits across tabs/months in memory only; clear on logout or identity change. */
export function RankDraftProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth()
  return <DraftSession key={user?.id ?? "signed-out"}>{children}</DraftSession>
}
function DraftSession({ children }: { children: ReactNode }) {
  const [store, setStore] = useState<Store>({})
  const update = useCallback((key: string, action: SetStateAction<Drafts>) => {
    setStore(previous => {
      const next = typeof action === "function" ? action(previous[key] ?? {}) : action
      return { ...previous, [key]: next }
    })
  }, [])
  const dirty = Object.values(store).some(drafts => Object.keys(drafts).length > 0)
  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = "" }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [dirty])
  return <DraftContext.Provider value={{ store, update }}>{children}</DraftContext.Provider>
}
export function useRankDrafts(hotelId: string, year: number, month: number) {
  const context = useContext(DraftContext)
  if (!context) throw new Error("RankDraftProvider is required")
  const key = `${hotelId}:${year}-${month}`
  const update = context.update
  const setDrafts = useCallback((action: SetStateAction<Drafts>) => update(key, action), [key, update])
  return [context.store[key] ?? {}, setDrafts] as const
}
