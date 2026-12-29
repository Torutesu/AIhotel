import assert from 'node:assert/strict'

const compact=s=>s.replace(/<[^>]*>|&nbsp;|\s/g,'').normalize('NFKC')
const clean=s=>s.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'')
const next=d=>new Date(Date.parse(d)+86400000).toISOString().slice(0,10)
const excluded=/会員|限定|クーポン|連泊|早割|早期|朝食付|夕食付|セール|SALE|OFF|％|%|割引|日帰り|デイユース|航空券|アップグレード|愛犬|ペット/i
function conditions(id,date){
  assert(/^\d{1,8}$/.test(id))
  const [y,m,d]=date.split('-'),[Y,M,D]=next(date).split('-')
  return {f_no:String(id),f_otona_su:'2',f_heya_su:'1',f_nen1:y,f_tuki1:m,f_hi1:d,f_nen2:Y,f_tuki2:M,f_hi2:D}
}
export function rakutenUrl(id,date){
  const {f_no,...q}=conditions(id,date)
  return 'https://hotel.travel.rakuten.co.jp/hotelinfo/plan/'+f_no+'?'+new URLSearchParams(q)
}
export function rakutenRoom(html,t,date,mealType="room"){
  assert(mealType==="room"||mealType==="breakfast")
  const withBreakfast=mealType==="breakfast"
  const s=clean(html), title=compact(s.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]||'')
  const expected=t.rakuten==='1973' && t.code==='8724004' ? t.title+'byIHG' : t.title
  if(title.split('<')[0].split('宿泊プラン一覧')[0]!==expected)return null
  const form=s.match(/<form id="dh-form-squeezes"[^>]*>([\s\S]*?)<\/form>/)?.[1]??''
  const fields=new Map([...form.matchAll(/value="(\d+)" name="(f_\w+)"/g)].map(m=>[m[2],Number(m[1])]))
  for(const [k,v] of Object.entries(conditions(t.rakuten,date)))if(fields.get(k)!==Number(v))return null
  for(const k of ['s1','s2','y1','y2','y3','y4'])if(fields.get('f_'+k)!==0)return null
  const prices=[]
  for(const plan of s.split('<h4>').slice(1)){
    const name=compact(plan.split('</h4>')[0])
    if(withBreakfast ? name!=="スタンダード(朝食付)" : !name||excluded.test(name))continue
    for(const room of plan.split('<dd class="htlPlnTypTxt"').slice(1)){
      const meal=room.match(/data-locate="roomType-option-meal">([\s\S]*?)<\/span>/)?.[1]
      const label=room.match(/data-locate="plan-price-detail">([\s\S]*?)<\/span>/)?.[1]
      if(compact(meal??'')!==(withBreakfast?'食事朝食あり夕食なし':'食事朝食なし夕食なし')||compact(label??'')!=='大人2人/1泊の料金(税込)')continue
      const sum=room.match(/class="ndPrice">合計<strong>([\d,]+)<\/strong>円<\/span>/)?.[1]
      const price=Number(sum?.replaceAll(',',''))
      const check=room.match(/id="totalPrice-(\d+)-[^"]+" value="(\d+)"/)
      if(check?.[1]===String(t.rakuten)&&price===Number(check[2])&&price>0&&price<2147483648)prices.push(price)
    }
  }
  return prices.length?Math.min(...prices):null
}
export function officialRoom(html,t,date){
  const s=clean(html),text=compact(s)
  const logo=s.match(/<img\b[^>]*\balt="([^"]+)"/i)?.[1]
  if(!logo||compact(logo)!==t.title||!text.includes((date+'-'+next(date)).replace(/(\d{4})-(\d\d)-(\d\d)/g,'$1/$2/$3'))||
      !text.includes('一部屋あたりのご利用人数大人2名'))return null
  const prices=[]
  for(const plan of s.split(/<h2 [^>]*data-testid="plan-card"[^>]*>/).slice(1)){
    const name=compact(plan.split('</h2>')[0])
    if(excluded.test(name)||!/素泊|食事なし|食事無し/.test(name))continue
    const details=compact(plan)
    if(!/食事:(食事なし|なし|食事無し|素泊まり)/.test(details)||/食事:(朝食|夕食|2食)/.test(details)||!details.includes('合計金額大人×2名1泊の料金'))continue
    const n=Number(details.match(/通常価格([\d,]+)円1泊の料金消費税・サービス料込/)?.[1]?.replaceAll(',',''))
    if(n>0&&n<2147483648)prices.push(n)
  }
  return prices.length?Math.min(...prices):null
}
