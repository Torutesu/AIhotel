"use client"

import * as DialogPrimitive from "@radix-ui/react-dialog"
import type React from "react"

import { useState, useRef, useEffect, useCallback } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { RotateCcw, Send, X } from "lucide-react"
import { useAuth } from "@/components/auth-provider"
import { api, ApiClientError } from "@/lib/api"
import { cn } from "@/lib/utils"
import { ChatMarkdown } from "@/components/chat-markdown"
import { APP_NAME } from "@/lib/brand"
import type { Message } from "@shared/types"
import { trackUsage } from "@/lib/api/usage"

const GREETING_ID = "greeting"

type ChatInterfaceProps = {
  isOpen: boolean
  onClose: () => void
  triggerRef?: React.RefObject<HTMLButtonElement | null>
  /** 開いている画面と月（質問に日付・月が無いとき、AI はこの月の日ごとの材料を見る） */
  context?: { tab?: string; year?: number; month?: number }
  onRestoreFocus?: () => void
}

/** API に送る会話の上限（サーバーの上限と同じ） */
export const MAX_CHAT_TURNS = 20

const greeting = (): Message => ({
  id: GREETING_ID,
  role: "assistant",
  content: `こんにちは！${APP_NAME}のAIアシスタントです。このホテルの予約・予算・予測・推奨ランク・アラートのデータをもとにお答えします。日付や月を入れると、その日の残室や推奨料金まで見ます。`,
  timestamp: new Date(),
})

// レベニュー担当が毎日聞くこと。押したらすぐ送る
const SUGGESTED_QUESTIONS = [
  "今日の予約と残室",
  "今月は予算に届きそう？",
  "この先2週間で価格を上げるべき日は？",
  "明日の残室と推奨ランク",
  "直近7日で予約が伸びた日は？",
  "来月の見通しと気をつける日は？",
]

/** 挨拶を除き、直近 MAX_CHAT_TURNS 件まで。先頭が AI の答えにならないようにする（サーバーは質問で始まる会話を前提にする） */
export function toConversation(history: Message[]): Array<{ role: "user" | "assistant"; content: string }> {
  const list = history.filter((m) => m.id !== GREETING_ID).slice(-MAX_CHAT_TURNS)
  while (list.length > 0 && list[0].role !== "user") list.shift()
  return list.map((m) => ({ role: m.role, content: m.content }))
}

export function ChatInterface({ isOpen, onClose, triggerRef, context, onRestoreFocus }: ChatInterfaceProps) {
  const [mobile, setMobile] = useState(false)
  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)")
    const update = () => setMobile(query.matches)
    update(); query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  const { hotelId } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>(() => [greeting()])
  const [input, setInput] = useState("")
  const [isTyping, setIsTyping] = useState(false)
  // 送った時点の会話の世代。新しい会話・ホテルの切り替えのあとに届いた古い答えは捨てる
  const generation = useRef(0)

  const reset = () => {
    generation.current += 1
    setMessages([greeting()])
    setError(null)
    setIsTyping(false)
    setInput("")
  }

  // ホテルを切り替えたら会話を消す（前のホテルの数字の話を続けない）
  const lastHotel = useRef(hotelId)
  useEffect(() => {
    if (lastHotel.current !== hotelId) {
      lastHotel.current = hotelId
      reset()
    }
  }, [hotelId])
  const scrollAreaRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (isOpen && inputRef.current) {
      inputRef.current.focus()
    }
  }, [isOpen])

  useEffect(() => {
    if (scrollAreaRef.current) {
      const viewport = scrollAreaRef.current.querySelector("[data-slot=scroll-area-viewport]")
      if (viewport) viewport.scrollTop = viewport.scrollHeight
    }
  }, [messages])

  const resizeObserverRef = useRef<ResizeObserver | null>(null)
  const attachScrollArea = useCallback((root: HTMLDivElement | null) => {
    scrollAreaRef.current = root
    resizeObserverRef.current?.disconnect()
    if (!root || typeof ResizeObserver === "undefined") return
    const viewport = () => root.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")
    let previousHeight = viewport()?.clientHeight ?? 0
    const observer = new ResizeObserver(() => {
      const current = viewport()
      if (!current) return
      // 末尾を読んでいた場合は、モバイルのキーボードやアドレスバーで高さが変わっても最新回答を見失わない。
      const wasAtBottom = current.scrollHeight - current.scrollTop - previousHeight <= 48
      previousHeight = current.clientHeight
      if (wasAtBottom) current.scrollTop = current.scrollHeight
    })
    resizeObserverRef.current = observer
    observer.observe(root)
  }, [])
  useEffect(() => () => resizeObserverRef.current?.disconnect(), [])

  // 会話のうち、挨拶（最初の固定文）を除いたものを API に送る
  const send = async (history: Message[], retry = false) => {
    if (!hotelId) return
    const gen = generation.current
    void trackUsage(retry ? "chat_retried" : "chat_sent", hotelId)
    setIsTyping(true)
    setError(null)
    try {
      const { reply } = await api.chat(hotelId, toConversation(history), context)
      void trackUsage("chat_completed", hotelId)
      if (gen !== generation.current) return
      setMessages((prev) => [...prev, { id: `${Date.now()}-a`, role: "assistant", content: reply, timestamp: new Date() }])
    } catch (err) {
      void trackUsage("chat_failed", hotelId)
      if (gen !== generation.current) return
      setError(err instanceof ApiClientError && err.message ? err.message : "AI の答えを取得できませんでした")
    } finally {
      if (gen === generation.current) setIsTyping(false)
    }
  }

  const ask = async (raw: string) => {
    const text = raw.trim()
    if (!text || isTyping) return
    const userMessage: Message = { id: Date.now().toString(), role: "user", content: text, timestamp: new Date() }
    const next = [...messages, userMessage]
    setMessages(next)
    setInput("")
    await send(next)
  }

  const handleSend = () => ask(input)

  // onKeyPress は非推奨（React 17+ / DOM 仕様）のため onKeyDown を使う
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault()
      handleSend()
    }
  }

  if (!isOpen) return null

  return (
    <DialogPrimitive.Root open={isOpen} modal={mobile} onOpenChange={open => { if (!open) onClose() }}>
    <DialogPrimitive.Portal>
    <DialogPrimitive.Content aria-describedby="chat-scope" onCloseAutoFocus={event => { event.preventDefault(); if (onRestoreFocus) onRestoreFocus(); else triggerRef?.current?.focus() }} onInteractOutside={event => { if (!mobile) event.preventDefault() }} className="fixed inset-0 md:inset-auto md:bottom-24 md:right-6 w-full md:w-[420px] h-dvh md:h-[min(600px,calc(100dvh-7rem))] bg-card border-0 md:border border-border rounded-none md:rounded-2xl shadow-xl outline-none flex flex-col overflow-hidden z-50">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border bg-muted/50 p-4 [@media(max-height:480px)]:p-2">
        <div className="flex items-center gap-3">
          <div>
            <DialogPrimitive.Title className="font-heading font-semibold tracking-tight">AIアシスタント</DialogPrimitive.Title>
            <p className="text-xs text-muted-foreground">予約・料金・売上について質問</p>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={reset} disabled={messages.length === 1 && !error} aria-label="新しい会話を始める" className="gap-1 text-xs">
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            新しい会話
          </Button>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="AIアシスタントを閉じる">
            <X className="w-5 h-5" aria-hidden />
          </Button>
        </div>
      </div>

      <p id="chat-scope" className="border-b border-border px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        AI がこのホテルのデータ（予約室数・残室・予算と着地・予測と推奨ランク・団体・アラート・イベント・分析の集計）だけをもとに答えます。価格の変更はできません。
      </p>

      {/* Messages */}
      <ScrollArea className="min-h-0 flex-1 p-4 [@media(max-height:480px)]:p-2" ref={attachScrollArea}>
        <div className="space-y-4" role="log" aria-label="AIアシスタントとの会話" aria-live="polite">
          {messages.map((message) => (
            <div key={message.id} className={cn("flex", message.role === "user" ? "justify-end" : "justify-start")}>
              <div
                className={cn(
                  "max-w-[85%] break-words rounded-lg px-4 py-3 text-sm leading-relaxed",
                  message.role === "user" ? "whitespace-pre-wrap bg-primary text-primary-foreground" : "bg-muted text-foreground",
                )}
              >
                {message.role === "assistant" ? <ChatMarkdown text={message.content} /> : message.content}
              </div>
            </div>
          ))}

          {isTyping && (
            <div className="flex justify-start">
              <div className="bg-muted rounded-lg px-4 py-3">
                <div className="flex gap-1">
                  <div
                    className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce"
                    style={{ animationDelay: "0ms" }}
                  />
                  <div
                    className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce"
                    style={{ animationDelay: "150ms" }}
                  />
                  <div
                    className="w-2 h-2 rounded-full bg-muted-foreground/50 animate-bounce"
                    style={{ animationDelay: "300ms" }}
                  />
                </div>
              </div>
            </div>
          )}
          {error && (
            <div className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm" role="alert">
              <p>{error}</p>
              {(error.includes("Claude API のキーが未設定") || error.includes("登録データから照会できます")) ? (
                <Button size="sm" variant="outline" onClick={() => ask("明日の残室と推奨ランク")} disabled={isTyping}>
                  明日の残室と推奨ランクを照会
                </Button>
              ) : (
              <Button size="sm" variant="outline" onClick={() => send(messages, true)} disabled={isTyping}>
                もう一度送る
              </Button>
              )}
            </div>
          )}
        </div>
      </ScrollArea>

      {/* Suggested Questions */}
      {messages.length === 1 && (
        <div className="px-4 pb-3 [@media(max-height:480px)]:hidden">
          <p className="text-xs text-muted-foreground mb-2">よくある質問:</p>
          <div className="flex flex-wrap gap-2">
            {SUGGESTED_QUESTIONS.map((question) => (
              <button
                key={question}
                type="button"
                disabled={isTyping}
                onClick={() => ask(question)}
                className="rounded-lg border bg-card px-3 py-2 text-left text-xs leading-relaxed transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                {question}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Input */}
      <div className="border-t border-border bg-background p-4 [@media(max-height:480px)]:p-2">
        <div className="flex gap-2">
          <Input
            ref={inputRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            aria-label="AIアシスタントへの質問"
            placeholder="質問を入力してください..."
            className="flex-1"
          />
          <Button
            onClick={handleSend}
            size="icon"
            disabled={!input.trim() || isTyping}
            aria-label="メッセージを送信"
          >
            <Send className="w-4 h-4" />
          </Button>
        </div>
        {/* 質問は外部の AI（Claude API）に送る。AI リスクシート No.2 の約束（個人情報を AI に入力しない）を利用者にも伝える */}
        <p className="mt-2 text-[11px] text-muted-foreground" data-testid="chat-privacy-note">
          質問は外部の AI サービスに送られます（学習には使われません）。お客様の氏名・連絡先などの個人情報は入力しないでください。
        </p>
      </div>
    </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
