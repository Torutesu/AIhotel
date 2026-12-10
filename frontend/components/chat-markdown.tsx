// AI チャットの答えの表示（D-13）。Claude の答えに含まれる簡単な Markdown だけを、React の要素として描く。
// HTML としては扱わない（dangerouslySetInnerHTML を使わない）ので、答えに HTML やスクリプトが混じっても文字のまま出る。
// 対応: 段落・改行、箇条書き（- * ・ ●）、番号付き（1. 1)）、見出し（# 〜 ###。太字の1行にする）、**太字**、`コード`、
// 表（| a | b | の形。2行目の区切り行 |---| があるもの）。リンク・画像は描かない（文字のまま）。

import { Fragment, type ReactNode } from "react"

type Block =
  | { type: "p"; lines: string[] }
  | { type: "ul"; items: string[] }
  | { type: "ol"; items: string[]; start: number }
  | { type: "h"; text: string }
  | { type: "table"; header: string[]; rows: string[][] }

// 「- 」「* 」は空白が要る（* だけの強調と区別する）。「・」「●」「•」は日本語の書き方どおり空白なしでもよい
const BULLET = /^\s*(?:[-*]\s+|[・●\u2022]\s*)(.+)$/
const ORDERED = /^\s*(\d{1,3})[.)．]\s+(.*)$/
const HEADING = /^\s*#{1,6}\s+(.*)$/
const TABLE_ROW = /^\s*\|.*\|\s*$/
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((c) => c.trim())

/** 答えの文を塊（段落・箇条書き・表など）に分ける（純粋関数） */
export function parseChatMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n")
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) {
      i++
      continue
    }
    if (TABLE_ROW.test(line) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) {
      const header = cells(line)
      const rows: string[][] = []
      i += 2
      while (i < lines.length && TABLE_ROW.test(lines[i])) rows.push(cells(lines[i++]))
      blocks.push({ type: "table", header, rows })
      continue
    }
    const heading = HEADING.exec(line)
    if (heading) {
      blocks.push({ type: "h", text: heading[1].replace(/\s*#+\s*$/, "") })
      i++
      continue
    }
    if (BULLET.test(line)) {
      const items: string[] = []
      while (i < lines.length && BULLET.test(lines[i])) items.push((BULLET.exec(lines[i++]) as RegExpExecArray)[1])
      blocks.push({ type: "ul", items })
      continue
    }
    const ordered = ORDERED.exec(line)
    if (ordered) {
      const items: string[] = []
      while (i < lines.length && ORDERED.test(lines[i])) items.push((ORDERED.exec(lines[i++]) as RegExpExecArray)[2])
      blocks.push({ type: "ol", items, start: Number(ordered[1]) })
      continue
    }
    const para: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() &&
      !BULLET.test(lines[i]) &&
      !ORDERED.test(lines[i]) &&
      !HEADING.test(lines[i]) &&
      !(TABLE_ROW.test(lines[i]) && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))
    ) {
      para.push(lines[i++])
    }
    blocks.push({ type: "p", lines: para })
  }
  return blocks
}

/** 行の中の **太字** と `コード` */
function inline(text: string): ReactNode[] {
  const out: ReactNode[] = []
  const re = /\*\*([^*]+)\*\*|`([^`]+)`/g
  let last = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index))
    if (m[1] != null) out.push(<strong key={m.index} className="font-semibold">{m[1]}</strong>)
    else out.push(<code key={m.index} className="rounded bg-background/60 px-1 text-[0.85em]">{m[2]}</code>)
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

export function ChatMarkdown({ text }: { text: string }) {
  const blocks = parseChatMarkdown(text)
  return (
    <div className="space-y-2 break-words">
      {blocks.map((b, i) => {
        switch (b.type) {
          case "h":
            return <p key={i} className="font-semibold">{inline(b.text)}</p>
          case "ul":
            return (
              <ul key={i} className="list-disc space-y-0.5 pl-5">
                {b.items.map((item, j) => <li key={j}>{inline(item)}</li>)}
              </ul>
            )
          case "ol":
            return (
              <ol key={i} start={b.start} className="list-decimal space-y-0.5 pl-5">
                {b.items.map((item, j) => <li key={j}>{inline(item)}</li>)}
              </ol>
            )
          case "table":
            return (
              <div key={i} className="overflow-x-auto">
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr>{b.header.map((h, j) => <th key={j} className="border-b px-1.5 py-1 text-left font-semibold">{inline(h)}</th>)}</tr>
                  </thead>
                  <tbody>
                    {b.rows.map((row, r) => (
                      <tr key={r}>{row.map((c, j) => <td key={j} className="border-b border-border/50 px-1.5 py-1 tabular-nums">{inline(c)}</td>)}</tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          default:
            return (
              <p key={i}>
                {b.lines.map((l, j) => (
                  <Fragment key={j}>
                    {j > 0 && <br />}
                    {inline(l)}
                  </Fragment>
                ))}
              </p>
            )
        }
      })}
    </div>
  )
}
