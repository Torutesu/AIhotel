import { publicTrialAccess } from "@/lib/demo-trials/server/public-entry"
import { Suspense } from "react"
import { AuthProvider } from "@/components/auth-provider"
import { AppStateProvider } from "@/components/app-state-provider"
import { RankDraftProvider } from "@/components/pricing/rank-draft-provider"
import { MainLayout } from "@/components/main-layout"

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const initialTrialAccess = publicTrialAccess(process.env, params.trial)
  return (
    // AppStateProvider は useSearchParams を使うため Suspense 境界が必要（Next.js 15）
    <Suspense fallback={null}>
      <AppStateProvider>
        <AuthProvider initialTrialAccess={initialTrialAccess}>
          <RankDraftProvider><MainLayout /></RankDraftProvider>
        </AuthProvider>
      </AppStateProvider>
    </Suspense>
  )
}
