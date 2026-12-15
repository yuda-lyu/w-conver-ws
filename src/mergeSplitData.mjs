import str2obj from 'wsemi/src/str2obj.mjs'
import isPlainObj from 'wsemi/src/isPlainObj.mjs'


//預設值, 與選項opt.maxMessageBytes、opt.maxPending之預設相同
const DEF_MAX_MESSAGE_BYTES = 104857600
const DEF_MAX_PENDING = 16

//每片之固定成本, 使大量空片亦計入累計長度而受maxMessageBytes限制
const PIECE_COST = 64

//十進位非負整數, 0或不以0起頭
const RE_INT = /^(0|[1-9][0-9]*)$/

//回傳值, 為固定物件
const R_WAIT = Object.freeze({ type: 'wait' })
const R_INVALID = Object.freeze({ type: 'invalid' })


//toStr, ws於Node.js端給Buffer(Uint8Array之子類), 瀏覽器端文字框給string
//  文字框之UTF-8由ws驗證(無效者以1007關閉); 二進位框不經ws驗證, 故以fatal解碼, 無效UTF-8視為違規而非以U+FFFD取代後分派
let decoder = null
function toStr(msg) {
    if (typeof msg === 'string') {
        return msg
    }
    if (msg instanceof Uint8Array || msg instanceof ArrayBuffer) {
        try {
            if (decoder === null) {
                decoder = new TextDecoder('utf-8', { ignoreBOM: true, fatal: true }) //同Buffer.toString不去除BOM, 無效位元組拋錯(下方回傳null)
            }
            return decoder.decode(msg)
        }
        catch (err) {
            return null
        }
    }
    return null
}


//toInt, 標頭內之整數欄位, 0或不以0起頭之十進位數字且為安全整數, 其餘(空字串, 負數, 小數, 指數, 前後空白, Infinity)回傳null
function toInt(s) {
    if (s.length > 16) { //Number.MAX_SAFE_INTEGER為16位數, 過長者直接拒絕, 不做後續判斷
        return null
    }
    if (!RE_INT.test(s)) {
        return null
    }
    let n = Number(s)
    if (!Number.isSafeInteger(n)) {
        return null
    }
    return n
}


//toLimit, 上限值須為正安全整數, 否則用預設
function toLimit(v, def) {
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 1) {
        return v
    }
    return def
}


/**
 * 建立封包合併器，每條連線各建一份，連線關閉即呼叫clear釋放
 *
 * 線上格式為`pkid|pki|pkn|字串`，pkid為封包id(非空)，pki為本片序號，pkn為總片數，字串為本片內容(可再含「|」)。
 * WebSocket資料傳輸是循序的且送端依序送出，故合法流量必連續：pki須等於該pkid目前已收片數。
 * 合併器之狀態(以Map為表，陣列為片序)僅屬於本次呼叫所建立之實例，不同連線、不同實例之間不共用。
 *
 * 違規(回傳{ type: 'invalid' })之判定(已辨識出pkid者，違規一律連同該pkid之暫存清除)：
 * 1. 標頭不是`非空pkid|整數|整數|`之形式，整數須為0或不以0起頭之十進位數字且為安全整數；二進位框之內容不是有效UTF-8
 * 2. pkn小於1，或pki大於等於pkn
 * 3. pki不等於該pkid目前已收片數(缺片、重複、亂序)
 * 4. 同一pkid之pkn與前片不同
 * 5. 累計長度超過maxMessageBytes，或接收中之訊息數超過maxPending
 * 6. 收滿合併後之字串解析失敗，或結果不是一般物件，或合併時字串長度超過執行環境之上限
 *
 * 累計長度以各片字串長度計，每片另加pkid長度與固定成本64；累計範圍為本合併器內全部接收中之訊息(合法送端一次只送完一則才送下一則)。
 *
 * @private
 * @param {Object} [opt={}] 輸入設定物件，預設{}
 * @param {Integer} [opt.maxMessageBytes=104857600] 輸入累計長度上限整數，預設104857600
 * @param {Integer} [opt.maxPending=16] 輸入接收中之訊息數上限整數，預設16
 * @returns {Object} 回傳物件，含函數merge(msg)、clear()、stat()，merge回傳{ type: 'wait' }(尚未收滿)、{ type: 'data', data }(收滿合併且解析成功)、{ type: 'invalid' }(違規)
 */
function createMergeSplitData(opt = {}) {

    //limit
    let maxMessageBytes = DEF_MAX_MESSAGE_BYTES
    let maxPending = DEF_MAX_PENDING
    if (opt !== null && typeof opt === 'object') {
        maxMessageBytes = toLimit(opt.maxMessageBytes, DEF_MAX_MESSAGE_BYTES)
        maxPending = toLimit(opt.maxPending, DEF_MAX_PENDING)
    }

    //pending, pkid -> { pkn, pieces, cost }, 以Map為表, pkid為任意遠端字串亦不影響任何原型
    let pending = new Map()

    //total, 接收中之累計長度
    let total = 0

    //drop, 清除該pkid之暫存
    function drop(pkid) {
        let e = pending.get(pkid)
        if (e !== undefined) {
            total -= e.cost
            pending.delete(pkid)
        }
    }

    //parse, 合併後之字串解析為一般物件
    function parse(str) {
        let r = str2obj(str, 'Uint8Array', { returnWithStateAndMsg: true })
        if (!r || r.state !== 'success' || !isPlainObj(r.msg)) {
            return R_INVALID
        }
        return { type: 'data', data: r.msg }
    }

    //invalid, 違規並清除該pkid之暫存
    function invalid(pkid) {
        if (pkid !== null) {
            drop(pkid)
        }
        return R_INVALID
    }

    function merge(msg) {

        //s
        let s = toStr(msg)
        if (s === null) {
            return R_INVALID
        }

        //標頭: pkid|pki|pkn|字串, 只找前三個「|」, 不分割整個字串
        let i1 = s.indexOf('|')
        if (i1 < 1) { //找不到或pkid為空字串
            return R_INVALID
        }
        let pkid = s.slice(0, i1)

        //自此pkid已知, 違規一律連同該pkid之暫存清除
        let i2 = s.indexOf('|', i1 + 1)
        if (i2 < 0) {
            return invalid(pkid)
        }
        let i3 = s.indexOf('|', i2 + 1)
        if (i3 < 0) {
            return invalid(pkid)
        }
        let pki = toInt(s.slice(i1 + 1, i2))
        let pkn = toInt(s.slice(i2 + 1, i3))
        if (pki === null || pkn === null) {
            return invalid(pkid)
        }
        if (pkn < 1 || pki >= pkn) {
            return invalid(pkid)
        }

        //pki須等於已收片數
        let e = pending.get(pkid)
        let have = e === undefined ? 0 : e.pieces.length
        if (pki !== have) {
            return invalid(pkid)
        }

        //pkn須同前片
        if (e !== undefined && e.pkn !== pkn) {
            return invalid(pkid)
        }

        //累計長度
        let cost = (s.length - i3 - 1) + pkid.length + PIECE_COST
        if (total + cost > maxMessageBytes) {
            return invalid(pkid)
        }

        //str
        let str = s.slice(i3 + 1)

        //單片即完整, 不存入
        if (pkn === 1) {
            return parse(str)
        }

        //新訊息, 接收中之訊息數
        if (e === undefined) {
            if (pending.size >= maxPending) {
                return R_INVALID //該pkid尚未存入, 無暫存可清
            }
            e = { pkn, pieces: [], cost: 0 }
            pending.set(pkid, e)
        }

        //save
        e.pieces.push(str)
        e.cost += cost
        total += cost

        //收滿即合併, 清除, 解析
        if (e.pieces.length === pkn) {
            let strAll = null
            try {
                strAll = e.pieces.join('')
            }
            catch (err) {
                //合併後之長度超過執行環境之字串上限(maxMessageBytes被設得高於該上限時才可能)而拋錯, 視為違規, 不使行程結束
                return invalid(pkid)
            }
            drop(pkid)
            return parse(strAll)
        }

        return R_WAIT
    }

    //clear, 釋放全部暫存
    function clear() {
        pending.clear()
        total = 0
    }

    //stat, 目前接收中之訊息數與累計長度
    function stat() {
        return { pending: pending.size, total }
    }

    return { merge, clear, stat }
}


export default createMergeSplitData
