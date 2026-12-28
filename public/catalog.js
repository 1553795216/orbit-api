// 腾讯云 TokenHub 在线推理价目表（2026-12-24，以广州站为准，独占型号单列地域）。
// 官方目录价：人民币元 / 百万 Tokens，顺序为 [缓存命中输入, 未命中输入, 输出]；未单列的缓存项按普通输入计价。
// 本站对外售价 = 官方目录价 × 0.5（五折），基础成本按官方目录价 × 0.4（腾讯系四折渠道价）估算，见 rates.example.json。
// 长上下文阶梯档（minimax-m3、qwen3.5-plus 超过阈值的部分）与 Kimi 缓存写入价未纳入网关计费，均按基础档展示。
export const officialSource = { url: 'https://cloud.tencent.com/document/product/1823/130055', date: '2026-12-24' }
export const priceRatio = 0.5
export const costRatio = 0.4

// 厂商展示名与标志（标志来自 Lucide 之外的 LobeHub Icons，MIT，见 public/lobe-LICENSE.txt）。
export const vendors = {
  hunyuan: { name: '腾讯混元', logo: '/vendor-hunyuan.svg' },
  deepseek: { name: 'DeepSeek', logo: '/whale.svg' },
  zhipu: { name: '智谱 AI', logo: '/vendor-zhipu.svg' },
  moonshot: { name: '月之暗面', logo: '/vendor-kimi.svg' },
  minimax: { name: 'MiniMax', logo: '/vendor-minimax.svg' },
  xiaomi: { name: '小米 MiMo', logo: '/vendor-mimo.svg' },
  stepfun: { name: '阶跃星辰', logo: '/vendor-stepfun.svg' },
  qwen: { name: '通义千问', logo: '/vendor-qwen.svg' },
}

export const offers = [
  { id: 'hy4-flash', name: 'HY 4.1 Flash', vendor: 'hunyuan', desc: '混元轻量高速模型，适合高频问答、摘要与内容生成。', official: { off: [0.02, 0.5, 2] } },
  { id: 'hy4', name: 'HY 4', vendor: 'hunyuan', desc: '混元旗舰模型，适合复杂推理、长文写作与通用对话。', official: { off: [0.3, 6, 18] } },
  { id: 'hy3', name: 'HY 3', vendor: 'hunyuan', desc: '混元上一代通用模型，适合日常对话与文本生成。', official: { off: [0.25, 1, 4] } },
  { id: 'hy-mt3-pro', name: 'HY MT3-Pro', vendor: 'hunyuan', desc: '混元翻译 Pro 模型，适合高质量多语种互译。', official: { off: [0.5, 0.5, 2] } },
  { id: 'hy-mt2-pro', name: 'HY MT2-Pro', vendor: 'hunyuan', desc: '混元翻译 Pro 上一版 ID，兼容指向 HY MT3-Pro。', alias: 'hy-mt3-pro', official: { off: [0.5, 0.5, 2] } },
  { id: 'hy-mt3-plus', name: 'HY MT3-Plus', vendor: 'hunyuan', desc: '混元翻译 Plus 模型，适合通用文档与本地化翻译。', official: { off: [0.5, 0.5, 2] } },
  { id: 'hy-mt2-plus', name: 'HY MT2-Plus', vendor: 'hunyuan', desc: '混元翻译 Plus 上一版 ID，兼容指向 HY MT3-Plus。', alias: 'hy-mt3-plus', official: { off: [0.5, 0.5, 2] } },
  { id: 'hy-mt3-lite', name: 'HY MT3-Lite', vendor: 'hunyuan', desc: '混元轻量翻译模型，适合高并发、低成本的文本翻译。', official: { off: [0.3, 0.3, 1.2] } },
  { id: 'hy-mt2-lite', name: 'HY MT2-Lite', vendor: 'hunyuan', desc: '混元轻量翻译上一版 ID，兼容指向 HY MT3-Lite。', alias: 'hy-mt3-lite', official: { off: [0.3, 0.3, 1.2] } },
  { id: 'hunyuan-role-latest', name: 'HY Role-Latest', vendor: 'hunyuan', desc: '混元角色扮演模型，适合拟人化对话与剧情互动。', official: { off: [2.4, 2.4, 9.6] } },
  { id: 'hy-role', name: 'HY Role', vendor: 'hunyuan', desc: '混元角色扮演模型，适合拟人化对话与剧情互动。', official: { off: [2.4, 2.4, 9.6] } },
  { id: 'deepseek-v4.1-flash-economy', name: 'DeepSeek V4.1 Flash 经济版', vendor: 'deepseek', desc: 'DeepSeek 经济版模型，价格更低，适合高频调用与批量任务。', official: { off: [0.016, 0.8, 3.2], peak: [0.032, 1.6, 6.4] } },
  { id: 'deepseek/deepseek-flash', name: 'DeepSeek V4.1 Flash 1214', vendor: 'deepseek', desc: '快速响应，适合智能客服、内容生成与高频调用。', direct: true, official: { off: [0.02, 1, 4], peak: [0.04, 2, 8] } },
  { id: 'deepseek-v4-pro-202606', name: 'DeepSeek V4 Pro 0813', vendor: 'deepseek', desc: '擅长复杂推理、代码生成与多步骤任务。', direct: true, official: { off: [0.15, 4.5, 13.5], peak: [0.3, 9, 27] } },
  { id: 'deepseek/deepseek-v4-pro-0813', name: 'DeepSeek V4 Pro 0813', vendor: 'deepseek', desc: 'DeepSeek V4 Pro 0813 的兼容 ID，原厂直供通道。', alias: 'deepseek-v4-pro-202606', direct: true, official: { off: [0.15, 4.5, 13.5], peak: [0.3, 9, 27] } },
  { id: 'deepseek/deepseek-v4-pro', name: 'DeepSeek V4 Pro 0813', vendor: 'deepseek', desc: 'DeepSeek V4 Pro 0813 的兼容 ID，原厂直供通道。', alias: 'deepseek-v4-pro-202606', direct: true, official: { off: [0.15, 4.5, 13.5], peak: [0.3, 9, 27] } },
  { id: 'deepseek-v4-pro-0813', name: 'DeepSeek V4 Pro 0813', vendor: 'deepseek', desc: '擅长复杂推理、代码生成与多步骤任务。', official: { off: [0.15, 4.5, 13.5], peak: [0.3, 9, 27] } },
  { id: 'deepseek-v4.1-flash-1214', name: 'DeepSeek V4.1 Flash 1214', vendor: 'deepseek', desc: 'DeepSeek V4.1 Flash 1214 快照版，适合高频调用与内容生成。', official: { off: [0.02, 1, 4], peak: [0.04, 2, 8] } },
  { id: 'deepseek-v4.1-flash-1017', name: 'DeepSeek V4.1 Flash 1017', vendor: 'deepseek', desc: 'DeepSeek V4.1 Flash 1017 快照版，适合高频调用与内容生成。', official: { off: [0.02, 1, 4], peak: [0.04, 2, 8] } },
  { id: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash', vendor: 'deepseek', desc: '快速响应，适合智能客服、内容生成与高频调用。', official: { off: [0.02, 1, 4], peak: [0.04, 2, 8] } },
  { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', vendor: 'deepseek', desc: 'DeepSeek V4 Pro 通用版本，适合复杂推理与代码任务。', official: { off: [1, 12, 24] } },
  { id: 'glm-5.4', name: 'GLM-5.4', vendor: 'zhipu', desc: '智谱旗舰模型，适合复杂推理、代码与智能体任务。', official: { off: [2, 8, 28] } },
  { id: 'glm-5.3', name: 'GLM-5.3', vendor: 'zhipu', desc: '智谱 GLM 5.3，适合通用对话、推理与工具调用。', official: { off: [2, 8, 28] } },
  { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', vendor: 'zhipu', desc: 'GLM 轻量模型，适合高频问答与内容生成。', official: { off: [0.23, 0.8, 2.8] } },
  { id: 'glm-5.3-flashx', name: 'GLM-5.3-FlashX', vendor: 'zhipu', desc: 'GLM 增强轻量模型，在速度与推理间取得平衡。', official: { off: [0.57, 2, 7] } },
  { id: 'glm-5.2', name: 'GLM-5.2', vendor: 'zhipu', desc: '智谱 GLM 5.2，适合通用对话与文本处理。', official: { off: [2, 8, 28] } },
  { id: 'kimi-k3.1-pro-highspeed', name: 'Kimi K3.1 Pro HighSpeed', vendor: 'moonshot', desc: 'Kimi 旗舰高速版，适合长文本、代码与高并发场景。', official: { off: [1.3, 26, 136] } },
  { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', vendor: 'moonshot', desc: 'Kimi 旗舰模型，擅长长文本理解、代码与复杂推理。', official: { off: [1.3, 13, 68] } },
  { id: 'kimi-k3', name: 'Kimi K3', vendor: 'moonshot', desc: 'Kimi K3，适合长文档阅读、写作与代码任务。', official: { off: [2, 20, 100] } },
  { id: 'kimi-k2.8-preview', name: 'Kimi K2.8 Preview', vendor: 'moonshot', desc: 'Kimi K2.8 预览版，适合长文本与代码任务体验。', official: { off: [1.7, 6.5, 27] } },
  { id: 'kimi-k2.7-code-highspeed', name: 'Kimi K2.7 Code HighSpeed', vendor: 'moonshot', desc: 'Kimi 代码模型高速版，适合高频编程辅助。', official: { off: [2.6, 13, 54] } },
  { id: 'kimi-k2.7-code', name: 'Kimi K2.7 Code', vendor: 'moonshot', desc: 'Kimi 代码模型，适合代码生成、补全与重构。', official: { off: [1.3, 6.5, 27] } },
  { id: 'kimi-k2.6', name: 'Kimi K2.6', vendor: 'moonshot', desc: 'Kimi K2.6，适合长文本处理与通用对话。', official: { off: [1.1, 6.5, 27] } },
  { id: 'minimax-m4-highspeed', name: 'MiniMax M4-Highspeed', vendor: 'minimax', desc: 'MiniMax 旗舰高速版，适合高并发长文本与对话。', official: { off: [0.6, 10, 40] } },
  { id: 'minimax-m4', name: 'MiniMax M4', vendor: 'minimax', desc: 'MiniMax 旗舰模型，适合长文处理、对话与内容创作。', official: { off: [0.3, 5, 20] } },
  { id: 'minimax-m3.1-flash', name: 'MiniMax M3.1-Flash', vendor: 'minimax', desc: 'MiniMax 轻量模型，适合高频调用与通用对话。', official: { off: [0.1, 1, 4] } },
  { id: 'minimax-m3', name: 'MiniMax M3', vendor: 'minimax', desc: 'MiniMax M3，超过 512K 上下文按阶梯价计费，当前按基础档展示。', tiered: true, official: { off: [0.42, 2.1, 8.4] } },
  { id: 'mimo-v2.6-pro', name: 'MiMo V2.6-Pro', vendor: 'xiaomi', desc: '小米 MiMo Pro，适合推理、代码与通用对话。', official: { off: [0.025, 3, 6] } },
  { id: 'mimo-v2.6-flash', name: 'MiMo V2.6-Flash', vendor: 'xiaomi', desc: '小米 MiMo 轻量版，适合高频问答与内容生成。', official: { off: [0.02, 1, 2] } },
  { id: 'step-5', name: 'Step 5', vendor: 'stepfun', desc: '阶跃星辰 Step 5，适合复杂推理、多模态与智能体任务。', official: { off: [0.7, 7, 20] } },
  { id: 'step-5-preview', name: 'Step 5 Preview', vendor: 'stepfun', desc: '阶跃星辰 Step 5 预览版，适合推理与多模态体验。', official: { off: [0.35, 7, 20] } },
  { id: 'qwen3.5-plus', name: 'Qwen 3.5 Plus', vendor: 'qwen', desc: '通义千问 Qwen 3.5 Plus，适合多语言、长文本与企业应用。', region: '新加坡', tiered: true, official: { off: [0.294, 2.936, 17.614] } },
  { id: 'hy-vision-2.0-instruct', name: 'HY Vision 2.0 Instruct', vendor: 'hunyuan', desc: '混元多模态视觉模型，支持图文理解与问答。', vision: true, official: { off: [7.5, 7.5, 17.5] } },
  { id: 'hunyuan-t1-vision-20250916', name: 'HY Vision 1.5 Thinking', vendor: 'hunyuan', desc: '混元视觉推理模型，适合图文分析与复杂视觉问答。', vision: true, official: { off: [3, 3, 9] } },
  { id: 'hunyuan-turbos-vision-video-20250728', name: 'HY Vision Video', vendor: 'hunyuan', desc: '混元视觉视频模型，支持图片与视频内容理解。', vision: true, official: { off: [3, 3, 9] } },
]

// 运营推荐顺序（对应模型广场「热门推荐」与默认展示顺序）。
export const hotIds = ['hy4', 'deepseek-v4.1-flash', 'glm-5.4', 'kimi-k3.1-pro', 'minimax-m4', 'deepseek-v4-pro-0813', 'hy4-flash', 'mimo-v2.6-pro', 'step-5', 'qwen3.5-plus']

export const orderedOffers = [
  ...hotIds.map(id => offers.find(offer => offer.id === id)).filter(Boolean),
  ...offers.filter(offer => !hotIds.includes(offer.id)),
]

export const byId = new Map(offers.map(offer => [offer.id, offer]))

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
