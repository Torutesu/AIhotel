import { notFound } from "next/navigation"
import { OperatorSetupForm } from "@/components/operator-setup-form"

export const dynamic = "force-dynamic"
export const metadata = { title: "運営アカウントの設定", robots: { index: false, follow: false } }
export default function OperatorSetupPage() {
  if (process.env.NEXT_PUBLIC_DEMO_MODE !== "true" || process.env.NEXT_PUBLIC_DEMO_ADMIN_CONSOLE !== "true") notFound()
  return <OperatorSetupForm />
}
