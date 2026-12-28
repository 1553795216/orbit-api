// 由 public/catalog.js 的腾讯云 TokenHub 官方目录价生成网关费率。
// 对外售价 = 官方目录价 5 折，基础成本 = 官方目录价 4 折（腾讯系渠道价）。
//   node rates.mjs            输出到终端（可重定向为正式环境 rates.json）
//   node rates.mjs --write    重新生成 rates.example.json
import {writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {offers,orderedOffers} from './public/catalog.js'

export const priceRatio=0.5
export const costRatio=0.4
// 费率保留三位小数（0.001 元 / 百万 Tokens）。
const round = value => Math.round(value * 1000) / 1000
const scale = (rates, ratio) => rates.map(value => round(value * ratio))

/** 由官方目录价生成网关费率：price 为五折对外售价，cost 为四折基础成本；平价模型的高低谷相同。 */
export function ratesFor(offer) {
  const off = offer.official.off
  const peak = offer.official.peak || off
  return {
    off: { price: scale(off, priceRatio), cost: scale(off, costRatio) },
    peak: { price: scale(peak, priceRatio), cost: scale(peak, costRatio) },
  }
}

export function buildRates(holidays=[]){
  return {holidays,models:Object.fromEntries(orderedOffers.map(offer=>[offer.id,ratesFor(offer)]))}
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  const text=JSON.stringify(buildRates(),null,2)+'\n'
  if(process.argv.includes('--write')){
    writeFileSync(fileURLToPath(new URL('./rates.example.json',import.meta.url)),text)
    console.log('已写入 rates.example.json：'+offers.length+' 个模型')
  }else process.stdout.write(text)
}
