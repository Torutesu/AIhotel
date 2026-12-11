"use client"

// 描画済みSVGのPNG書き出し（U-10）
//
// グラフの線色は `var(--chart-N)` や `currentColor` で指定されているが、
// SVGを単体の画像として書き出すと参照元のCSS変数が存在せず、線が黒く出たり
// 消えたりする。書き出し前に計算済みの実色へ置き換えてから直列化する。

const VAR_PATTERN = /var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g

/** 色を持つSVGの表示属性 */
const COLOR_ATTRIBUTES = [
  "fill",
  "stroke",
  "color",
  "stop-color",
  "flood-color",
  "lighting-color",
] as const

/** `var(--x)` を :root の計算済みの値へ置き換える（入れ子のフォールバックにも対応） */
function resolveCssVars(value: string, rootStyles: CSSStyleDeclaration): string {
  let result = value
  // フォールバックが入れ子になっている場合に備えて、変化が止まるまで繰り返す
  for (let i = 0; i < 5 && result.includes("var("); i++) {
    result = result.replace(VAR_PATTERN, (_match, name: string, fallback?: string) => {
      const resolved = rootStyles.getPropertyValue(name).trim()
      if (resolved) return resolved
      return (fallback ?? "").trim()
    })
  }
  return result
}

/**
 * SVGを複製し、CSS変数・currentColor を実色に解決した複製を返す。
 * 元のSVGは変更しない。
 */
export function cloneSvgWithResolvedColors(source: SVGSVGElement): SVGSVGElement {
  const clone = source.cloneNode(true) as SVGSVGElement
  const rootStyles = window.getComputedStyle(document.documentElement)

  const sourceElements: Element[] = [source, ...Array.from(source.querySelectorAll("*"))]
  const cloneElements: Element[] = [clone, ...Array.from(clone.querySelectorAll("*"))]

  cloneElements.forEach((element, index) => {
    const original = sourceElements[index]
    const computed = window.getComputedStyle(original)
    for (const property of ["fill", "stroke", "color", "font-family", "font-size", "font-weight", "letter-spacing", "text-anchor"]) {
      const value = computed.getPropertyValue(property)
      if (value) (element as SVGElement).style.setProperty(property, value)
    }
    const currentColor = original
      ? window.getComputedStyle(original).color || "#000000"
      : "#000000"

    for (const attribute of COLOR_ATTRIBUTES) {
      const raw = element.getAttribute(attribute)
      if (!raw) continue
      let next = raw.includes("var(") ? resolveCssVars(raw, rootStyles) : raw
      if (next.trim() === "currentColor") next = currentColor
      if (!next.trim()) next = currentColor
      if (next !== raw) element.setAttribute(attribute, next)
    }

    const style = element.getAttribute("style")
    if (style && (style.includes("var(") || style.includes("currentColor"))) {
      element.setAttribute(
        "style",
        resolveCssVars(style, rootStyles).split("currentColor").join(currentColor),
      )
    }
  })

  return clone
}

/**
 * 描画済みSVGをPNGのBlobに変換する。
 * 透過だと貼り付け先で見えなくなるため白地を敷き、資料用に2倍解像度で書き出す。
 */
export function svgToPngBlob(source: SVGSVGElement, scale = 2, background = "#ffffff"): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const { width, height } = source.getBoundingClientRect()
    if (width === 0 || height === 0) {
      reject(new Error("グラフが描画されていません"))
      return
    }

    const clone = cloneSvgWithResolvedColors(source)
    clone.setAttribute("width", String(width))
    clone.setAttribute("height", String(height))
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg")
    clone.style.background = background

    const serialized = new XMLSerializer().serializeToString(clone)
    const url = URL.createObjectURL(new Blob([serialized], { type: "image/svg+xml;charset=utf-8" }))

    const image = new Image()
    image.onload = () => {
      const canvas = document.createElement("canvas")
      canvas.width = width * scale
      canvas.height = height * scale
      const ctx = canvas.getContext("2d")
      if (!ctx) {
        URL.revokeObjectURL(url)
        reject(new Error("canvas を初期化できません"))
        return
      }
      ctx.fillStyle = background
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
      URL.revokeObjectURL(url)
      canvas.toBlob((blob) => {
        if (blob) resolve(blob)
        else reject(new Error("PNGへの変換に失敗しました"))
      }, "image/png")
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error("SVGの読み込みに失敗しました"))
    }
    image.src = url
  })
}


/** Rechartsは凡例にもSVGを持つ。本体はwrapper直下のsurfaceのみ。 */
export async function chartToPngBlob(wrapper: HTMLElement, heading: {title: string; subtitle: string}): Promise<Blob> {
  const source = wrapper.querySelector<SVGSVGElement>(".recharts-wrapper > svg.recharts-surface")
  if (!source) throw new Error("グラフの描画が完了していません。少し待って再度お試しください")
  const width = source.getBoundingClientRect().width
  if (width < 100) throw new Error("グラフの表示幅が不足しています")
  const foreground = getComputedStyle(wrapper).color
  let background = "#ffffff"
  for (let parent: HTMLElement | null = wrapper; parent; parent = parent.parentElement) {
    const color = getComputedStyle(parent).backgroundColor
    if (color !== "transparent" && color !== "rgba(0, 0, 0, 0)") { background = color; break }
  }
  // await前に複製して選択条件・描画を固定する。
  const graph = svgToPngBlob(source, 2, background)
  const legend = Array.from(wrapper.querySelectorAll<HTMLElement>(".recharts-legend-item-text")).map(el => ({
    text: el.textContent ?? "", color: getComputedStyle(el).color,
  }))
  const blob = await graph
  const bitmap = await createImageBitmap(blob)
  try {
    const canvas = document.createElement("canvas")
    const ctx = canvas.getContext("2d")
    if (!ctx) throw new Error("画像を作成できません")
    const outputWidth = Math.max(720, width + 48)
    ctx.font = '13px sans-serif'
    let x = 24, line = 0
    const items = legend.map(item => {
      const itemWidth = ctx.measureText(item.text).width + 42
      if (x + itemWidth > outputWidth - 24) { x = 24; line++ }
      const position = { ...item, x, y: line * 26 }
      x += itemWidth
      return position
    })
    const graphHeight = bitmap.height / 2
    canvas.width = Math.ceil(outputWidth * 2)
    canvas.height = Math.ceil((100 + graphHeight + (line + 1) * 26 + 24) * 2)
    ctx.scale(2, 2)
    ctx.fillStyle = background
    ctx.fillRect(0, 0, canvas.width / 2, canvas.height / 2)
    ctx.fillStyle = foreground
    ctx.font = '600 22px sans-serif'
    ctx.fillText(heading.title, 24, 36)
    ctx.font = '13px sans-serif'
    ctx.fillText(heading.subtitle, 24, 64)
    ctx.drawImage(bitmap, 24, 88, width, graphHeight)
    for (const item of items) {
      ctx.fillStyle = item.color
      ctx.fillRect(item.x, 105 + graphHeight + item.y, 18, 3)
      ctx.fillStyle = foreground
      ctx.fillText(item.text, item.x + 24, 111 + graphHeight + item.y)
    }
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(result => result ? resolve(result) : reject(new Error("画像の保存に失敗しました")), "image/png"))
  } finally { bitmap.close() }
}
