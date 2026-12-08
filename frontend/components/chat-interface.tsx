"use client"

import * as DialogPrimitive from "@radix-ui/react-dialog"
import type React from "react"

import { useState, useRef, useEffect, useCallback } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Send, X, Sparkles } from "lucide-react"
import { useAuth } from "@/components/auth-provider"
import { api, ApiClientError } from "@/lib/api"
import { cn } from "@/lib/utils"
import { APP_NAME } from "@/lib/brand"
import type { Message } from "@shared/types"

const GREETING_ID = "greeting"

type ChatInterfaceProps = {
  isOpen: boolean
  onClose: () => void
  triggerRef?: React.RefObject<HTMLButtonElement | null>
}

export function ChatInterface({ isOpen, onClose, triggerRef }: ChatInterfaceProps) {
  const [mobile, setMobile] = useState(false)
  useEffect(() => {
    const query = window.matchMedia("(max-width: 767px)")
    const update = () => setMobile(query.matches)
    update(); query.addEventListener("change", update)
    return () => query.removeEventListener("change", update)
  }, [])
  const { hotelId } = useAuth()
  const [error, setError] = useState<string | null>(null)
  const [messages, setMessages] = useState<Message[]>([
    {
      id: GREETING_ID,
      role: "assistant",
      content:
        `こんにちは！${APP_NAME}のAIアシスタントです。このホテルの予算・予測・アラート・分析の集計をもとにお答えします。`,
      timestamp: new Date(),
    },
  ])
  const [input, setInput] = useState("")
  const [isTyping, setIsTyping] = useState(false)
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

  // 会話のうち、挨拶（最初の固定文）を除いたものを API に送る。長すぎる会話は直近の20件まで
  const send = async (history: Message[]) => {
    if (!hotelId) return
    setIsTyping(true)
    setError(null)
    try {
      const conversation = history
        .filter((m) => m.id !== GREETING_ID)
        .slice(-20)
        .map((m) => ({ role: m.role, content: m.content }))
      const { reply } = await api.chat(hotelId, conversation)
      setMessages((prev) => [...prev, { id: `${Date.now()}-a`, role: "assistant", content: reply, timestamp: new Date() }])
    } catch (err) {
      setError(err instanceof ApiClientError && err.message ? err.message : "AI の答えを取得できませんでした")
    } finally {
      setIsTyping(false)
    }
  }

  const handleSend = async () => {
    const text = input.trim()
    if (!text || isTyping) return
    const userMessage: Message = { id: Date.now().toString(), role: "user", content: text, timestamp: new Date() }
    const next = [...messages, userMessage]
    setMessages(next)
    setInput("")
    await send(next)
  }

  // onKeyPress は非推奨（React 17+ / DOM 仕様）のため onKeyDown を使う
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
      e.preventDefault()
      handleSend()
    }
  }

  const suggestedQuestions = [
    "今月は予算に届きそう？",
    "価格を上げるべき日は？",
    "売上の大きいチャネルは？",
    "来月の見通しを教えて",
  ]

  if (!isOpen) return null

  return (
    <DialogPrimitive.Root open={isOpen} modal={mobile} onOpenChange={open => { if (!open) onClose() }}>
    <DialogPrimitive.Portal>
    <DialogPrimitive.Content aria-describedby="chat-scope" onCloseAutoFocus={event => { event.preventDefault(); triggerRef?.current?.focus() }} onInteractOutside={event => { if (!mobile) event.preventDefault() }} className="fixed inset-0 md:inset-auto md:bottom-24 md:right-6 w-full md:w-[420px] h-dvh md:h-[min(600px,calc(100dvh-7rem))] bg-card border-0 md:border border-border rounded-none md:rounded-2xl shadow-xl outline-none flex flex-col overflow-hidden z-50">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border bg-muted/50 p-4 [@media(max-height:480px)]:p-2">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-primary/5 flex items-center justify-center">
            <Sparkles className="w-5 h-5 text-foreground" />
          </div>
          <div>
            <DialogPrimitive.Title className="font-heading font-semibold tracking-tight">AIアシスタント</DialogPrimitive.Title>
            <p className="text-xs text-muted-foreground">収益管理をサポート</p>
          </div>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="AIアシスタントを閉じる">
          <X className="w-5 h-5" aria-hidden />
        </Button>
      </div>

      <p id="chat-scope" className="border-b border-border px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        AI がこのホテルのデータ（予算と着地・30日の推奨・アラート・イベント・分析の集計）だけをもとに答えます。価格の変更はできません。
      </p>

      {/* Messages */}
      <ScrollArea className="min-h-0 flex-1 p-4 [@media(max-height:480px)]:p-2" ref={attachScrollArea}>
        <div className="space-y-4" role="log" aria-label="AIアシスタントとの会話" aria-live="polite">
          {messages.map((message) => (
            <div key={message.id} className={cn("flex", message.role === "user" ? "justify-end" : "justify-start")}>
              <div
                className={cn(
                  "max-w-[85%] rounded-lg px-4 py-3 text-sm leading-relaxed",
                  message.role === "user" ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
                )}
              >
                {message.content}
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
              <Button size="sm" variant="outline" onClick={() => send(messages)} disabled={isTyping}>
                もう一度送る
              </Button>
            </div>
          )}
        </div>
      </ScrollArea>

      {/* Suggested Questions */}
      {messages.length === 1 && (
        <div className="px-4 pb-3 [@media(max-height:480px)]:hidden">
          <p className="text-xs text-muted-foreground mb-2">よくある質問:</p>
          <div className="flex flex-wrap gap-2">
            {suggestedQuestions.map((question, index) => (
              <button
                key={index}
                onClick={() => setInput(question)}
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
      </div>
    </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
