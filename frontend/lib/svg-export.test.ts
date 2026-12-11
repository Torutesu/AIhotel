import { describe, it, expect } from 'vitest'
import { cloneSvgWithResolvedColors, chartToPngBlob } from './svg-export'

describe('画像出力の防御', () => {
  it('凡例だけなら小さな画像を保存せずエラーにする', async () => {
    const wrapper = document.createElement('div')
    wrapper.innerHTML = '<div class="recharts-wrapper"><div class="recharts-legend-wrapper"><svg class="recharts-surface" width="14" height="14"></svg></div></div>'
    await expect(chartToPngBlob(wrapper, {title:'推移', subtitle:'宿泊日'})).rejects.toThrow('描画が完了')
  })
  it('SVGの文字色とフォントを取り込み、元のSVGを変更しない', () => {
    const source = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    source.innerHTML = '<text style="fill: rgb(240, 240, 240); font-size: 13px">宿泊日</text>'
    document.body.append(source)
    const before = source.outerHTML
    const clone = cloneSvgWithResolvedColors(source)
    expect(clone.querySelector('text')?.style.fill).toBe('rgb(240, 240, 240)')
    expect(clone.querySelector('text')?.style.fontSize).toBe('13px')
    expect(source.outerHTML).toBe(before)
    source.remove()
  })
})
