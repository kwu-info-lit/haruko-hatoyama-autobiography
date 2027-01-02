// Full-text index over the book's base text (ruby readings excluded, so a
// search for 「学校」 matches 學校《がくかう》).
//
// Normalizes full-width alphanumerics, letter case, and Japanese Kyujitai /
// historical kanji variants to modern Shinjitai while preserving exact UTF-16
// offset maps (including surrogate pairs such as 𢌞), so both queries and
// highlights stay accurate across old and modern orthography.

import { getBlocks } from './epub.js'

const SNIPPET = 24

// Pairs of (variant / Kyujitai, canonical Shinjitai).
// Covers JIS Joyo Kyujitai plus historical variants found in this 1929 text.
const VARIANT_PAIRS = [
    // JIS Joyo Kyujitai → Shinjitai
    '亞亜', '惡悪', '壓圧', '圍囲', '醫医', '爲為', '壹壱', '稻稲', '飮飲', '隱隠',
    '營営', '榮栄', '衞衛', '驛駅', '悅悦', '閱閲', '圓円', '緣縁', '艷艶', '鹽塩',
    '奧奥', '應応', '歐欧', '毆殴', '黃黄', '溫温', '穩穏', '假仮', '價価', '畫画',
    '畵画', '會会', '壞壊', '懷懐', '繪絵', '擴拡', '殼殻', '覺覚', '學学', '嶽岳',
    '樂楽', '渴渇', '勸勧', '卷巻', '歡歓', '罐缶', '觀観', '關関', '陷陥', '顏顔',
    '氣気', '歸帰', '龜亀', '僞偽', '戲戯', '戱戯', '犧犠', '舊旧', '據拠', '擧挙',
    '虛虚', '峽峡', '狹狭', '鄕郷', '曉暁', '區区', '驅駆', '勳勲', '薰薫', '徑径',
    '惠恵', '揭掲', '溪渓', '經経', '繼継', '莖茎', '螢蛍', '輕軽', '鷄鶏', '藝芸',
    '擊撃', '缺欠', '儉倹', '劍剣', '圈圏', '檢検', '權権', '獻献', '縣県', '險険',
    '顯顕', '驗験', '嚴厳', '效効', '廣広', '恆恒', '鑛鉱', '礦鉱', '號号', '國国',
    '黑黒', '碎砕', '濟済', '齋斎', '劑剤', '櫻桜', '册冊', '雜雑', '參参', '慘惨',
    '棧桟', '蠶蚕', '贊賛', '殘残', '絲糸', '齒歯', '兒児', '辭辞', '濕湿', '實実',
    '寫写', '煑煮', '釋釈', '壽寿', '收収', '從従', '澁渋', '獸獣', '縱縦', '肅粛',
    '處処', '緖緒', '敍叙', '將将', '稱称', '證証', '奬奨', '條条', '狀状', '乘乗',
    '淨浄', '剩剰', '疊畳', '孃嬢', '讓譲', '釀醸', '囑嘱', '觸触', '寢寝', '愼慎',
    '眞真', '盡尽', '圖図', '粹粋', '醉酔', '穗穂', '隨随', '髓髄', '數数', '樞枢',
    '瀨瀬', '聲声', '靜静', '齊斉', '攝摂', '竊窃', '專専', '戰戦', '淺浅', '潛潜',
    '纖繊', '纎繊', '踐践', '錢銭', '禪禅', '曾曽', '雙双', '壯壮', '搜捜', '插挿',
    '巢巣', '爭争', '瘦痩', '總総', '莊荘', '裝装', '騷騒', '增増', '臟臓', '藏蔵',
    '卽即', '屬属', '續続', '墮堕', '體体', '對対', '帶帯', '滯滞', '臺台', '瀧滝',
    '擇択', '澤沢', '單単', '擔担', '膽胆', '團団', '彈弾', '斷断', '癡痴', '遲遅',
    '晝昼', '蟲虫', '鑄鋳', '廳庁', '徵徴', '聽聴', '鎭鎮', '遞逓', '鐵鉄', '轉転',
    '點点', '傳伝', '黨党', '盜盗', '燈灯', '當当', '鬪闘', '獨独', '讀読', '屆届',
    '繩縄', '貳弐', '惱悩', '腦脳', '霸覇', '廢廃', '癈廃', '拜拝', '賣売', '麥麦',
    '發発', '髮髪', '拔抜', '晚晩', '蠻蛮', '祕秘', '濱浜', '拂払', '佛仏', '邊辺',
    '變変', '辨弁', '辯弁', '瓣弁', '舖舗', '步歩', '寶宝', '寳宝', '豐豊', '沒没',
    '飜翻', '每毎', '萬万', '滿満', '麵麺', '默黙', '戾戻', '彌弥', '藥薬', '譯訳',
    '豫予', '餘余', '與与', '譽誉', '搖揺', '樣様', '謠謡', '來来', '賴頼', '亂乱',
    '覽覧', '龍竜', '兩両', '獵猟', '綠緑', '淚涙', '壘塁', '勵励', '禮礼', '隸隷',
    '靈霊', '齡齢', '戀恋', '爐炉', '勞労', '郞郎', '樓楼', '錄録', '灣湾', '曆暦',
    '挾挟',
    // Additional Meiji/Taisho/Showa & Jinmeiyo variants appearing in this book
    '强強', '敎教', '內内', '决決', '况況', '减減', '凖準', '刄刃', '冐冒', '吳呉',
    '呑吞', '嚙噛', '囘回', '廻回', '𢌞回', '塲場', '姊姉', '姙妊', '甞嘗', '產産',
    '硏研', '皷鼓', '篏嵌', '耻恥', '欵款', '濶闊', '淸清', '涉渉', '涌湧', '玆茲',
    '纒纏', '頽頹', '讃賛', '讚賛', '絕絶', '舍舎', '俱倶', '噓嘘', '姬姫', '娛娯', '昻昂',
    '萠萌', '遙遥', '醬醤', '羡羨', '脫脱', '銳鋭', '鍊錬', '戶戸', '尙尚', '剝剥',
    '屢屡', '說説', '靑青', '麴麹', '歲歳', '旣既', '槪概', '祿禄', '歷歴',
]

const VARIANT_MAP = new Map(VARIANT_PAIRS.map(pair => {
    const [from, to] = [...pair]
    return [from, to]
}))

function normalizeCodePoint(cp) {
    // Full-width ASCII letters and digits → half-width lowercase
    if (cp >= 0xff21 && cp <= 0xff3a) return String.fromCharCode(cp - 0xfee0 + 32)
    if (cp >= 0xff41 && cp <= 0xff5a) return String.fromCharCode(cp - 0xfee0)
    if (cp >= 0xff10 && cp <= 0xff19) return String.fromCharCode(cp - 0xfee0)
    if (cp >= 0x41 && cp <= 0x5a) return String.fromCharCode(cp + 32)
    const ch = String.fromCodePoint(cp)
    return VARIANT_MAP.get(ch) ?? ch
}

// Normalizes a string while mapping each code unit in the normalized output
// back to its [start, end) UTF-16 range in the source string.
export function normalizeWithMap(input) {
    let text = ''
    const starts = []
    const ends = []
    for (let i = 0; i < input.length;) {
        const cp = input.codePointAt(i)
        const step = cp > 0xffff ? 2 : 1
        const out = normalizeCodePoint(cp)
        for (let k = 0; k < out.length; k++) {
            starts.push(i)
            ends.push(i + step)
        }
        text += out
        i += step
    }
    return { text, starts: Int32Array.from(starts), ends: Int32Array.from(ends) }
}

export const normalize = input => normalizeWithMap(input).text

export class SearchIndex {
    sections = [] // per spine item: [{ text, norm, domStarts, domEnds, textStarts, textEnds }]

    static async build(book) {
        const index = new SearchIndex()
        for (let i = 0; i < book.spine.length; i++) {
            const doc = await book.loadSection(i)
            index.sections.push(getBlocks(doc.body ?? doc.documentElement).map(indexBlock))
            // Keep the UI responsive while indexing.
            await new Promise(resolve => setTimeout(resolve))
        }
        return index
    }

    // Length of base text per section — a good measure of reading progress.
    get lengths() {
        return this.sections.map(blocks => blocks.reduce((sum, b) => sum + b.text.length, 0))
    }

    search(query, limit = 300) {
        const needle = normalize(query.trim())
        const results = []
        if (!needle) return { results, total: 0 }
        let total = 0
        this.sections.forEach((blocks, section) => blocks.forEach((block, blockIndex) => {
            const haystack = block.norm
            for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
                total++
                if (results.length >= limit) continue
                const last = at + needle.length - 1
                const textStart = block.textStarts[at]
                const textEnd = block.textEnds[last]
                results.push({
                    section,
                    start: { block: blockIndex, offset: block.domStarts[at] },
                    end: { block: blockIndex, offset: block.domEnds[last] },
                    before: (textStart > SNIPPET ? '…' : '') + block.text.slice(Math.max(0, textStart - SNIPPET), textStart),
                    match: block.text.slice(textStart, textEnd),
                    after: block.text.slice(textEnd, textEnd + SNIPPET) + (textEnd + SNIPPET < block.text.length ? '…' : ''),
                })
            }
        }))
        return { results, total }
    }
}

function indexBlock(block) {
    let text = ''
    const baseToDom = []
    let offset = 0
    const walker = block.ownerDocument.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    for (let node; (node = walker.nextNode());) {
        const hidden = node.parentElement?.closest('rt, rp')
        if (!hidden) {
            for (let i = 0; i < node.data.length; i++) baseToDom.push(offset + i)
            text += node.data
        }
        offset += node.data.length
    }
    const { text: norm, starts: textStarts, ends: textEnds } = normalizeWithMap(text)
    const domStarts = new Int32Array(norm.length)
    const domEnds = new Int32Array(norm.length)
    for (let i = 0; i < norm.length; i++) {
        domStarts[i] = baseToDom[textStarts[i]]
        domEnds[i] = baseToDom[textEnds[i] - 1] + 1
    }
    return { text, norm, domStarts, domEnds, textStarts, textEnds }
}
