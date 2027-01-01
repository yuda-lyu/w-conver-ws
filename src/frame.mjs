import isPlainObj from 'wsemi/src/isPlainObj.mjs'
import isstr from 'wsemi/src/isstr.mjs'


//本檔為線上格式之編解碼(兩端共用同一份, 內部使用, 非建置入口): 資料片、ack、控制訊框與關閉碼之對照.
//協定與會期(封套、分片、握手、請求與回覆、推送、取消、逾時、資源上限、違規處置)一律由w-conver-core負責, 本檔只決定一片或一個控制訊息如何裝進一個WebSocket二進位框;
//解碼只做訊框本身之格式檢查, 其內容之合法性(id格式、seq與total之範圍、酬載長度、ack之code是否屬表)由核心驗證, 此處不重複.
//另放兩端共用之傳輸小工具(unref、safeCode).
//規則帳本見sgud/rule/rulebook.md〈線上格式〉


//KIND, 訊框種類(第1個位元組)
let KIND_CHUNK = 1
let KIND_ACK = 2
let KIND_CONTROL = 3


//MAX_CONTROL_BYTES, 控制訊框之長度上限(含種類位元組)
let MAX_CONTROL_BYTES = 16384


//MAX_FRAME_EXTRA, 資料片之標頭上限: 種類1 + ackId 4 + idLen 1 + id至多255 + seq 4 + total 4 = 269; 核心之id至多64字元, 故取128供maxPayload之計算(chunkBytes + 128 ≥ 控制訊框上限, 亦涵蓋標頭)
let MAX_FRAME_EXTRA = 128


//CODE_OTHER, 關閉碼表以外之原因(如'disconnected'、'getToken failed'、'timeout')所用之固定碼
let CODE_OTHER = 4000


//CLOSE_CODES, ERR_CODES之原因 → 關閉碼(其餘原因一律CODE_OTHER)
let CLOSE_CODES = new Map([
    ['closed', 1000], //用戶端close()
    ['disconnected by server', 4001], //伺服端stop()
    ['permission denied', 4002], //握手驗證不過
    ['protocol error', 4003], //任一端協定錯誤
    ['protocol version mismatch', 4004], //任一端版本不合
])


//CLOSE_REASONS, 關閉碼 → 原因(用戶端收到之關閉碼; 表外之碼無對應)
let CLOSE_REASONS = new Map([...CLOSE_CODES].map(([reason, code]) => [code, reason]))


//closeCodeOf, 核心交來之conn.close(reason)之原因 → 關閉碼
function closeCodeOf(reason) {
    let c = CLOSE_CODES.get(reason)
    return c === undefined ? CODE_OTHER : c
}


//reasonOfCode, 對端之關閉碼 → 原因(表外回傳null)
function reasonOfCode(code) {
    let r = CLOSE_REASONS.get(code)
    return r === undefined ? null : r
}


let encoder = new TextEncoder()
let decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })


//isU32, 是否為0～4294967295之整數; 每片執行, 自寫: 改用wsemi之chkValue、u8arr2bs(latin1同)後小片之編碼慢1.6～4.7倍、解碼慢約1.3倍
function isU32(v) {
    return Number.isInteger(v) && v >= 0 && v <= 4294967295
}


//isAscii, 字串是否皆為ASCII字元(0～127)
function isAscii(s) {
    for (let i = 0; i < s.length; i++) {
        if (s.charCodeAt(i) > 0x7f) {
            return false
        }
    }
    return true
}


//latin1, 位元組 → 字串(每個位元組一個字元, 不解碼; 合法性由核心驗證); 自寫之理由同isU32
function latin1(u8, from, to) {
    let s = ''
    for (let i = from; i < to; i++) {
        s += String.fromCharCode(u8[i])
    }
    return s
}


//unref, 計時器不阻止行程結束(Node; 瀏覽器之計時器無此方法); 回傳原計時器
function unref(t) {
    try {
        if (t && typeof t.unref === 'function') {
            t.unref()
        }
    }
    catch (err) {}
    return t
}


//safeCode, 錯誤碼(如ws之WS_ERR_*、ECONNREFUSED)只取大寫英數底線之短字串, 其餘(含讀取拋錯)為'unknown'
function safeCode(err) {
    try {
        let c = err !== null && typeof err === 'object' ? err.code : undefined
        return typeof c === 'string' && /^[A-Z0-9_]{1,40}$/.test(c) ? c : 'unknown'
    }
    catch (e) {
        return 'unknown'
    }
}


/**
 * 轉為Uint8Array(不複製; Buffer、ArrayBuffer與其他TypedArray、DataView皆取其位元組範圍)
 *
 * @param {*} data 輸入ws之message資料
 * @returns {Uint8Array|null} 回傳Uint8Array, 其他型別(字串、Blob、陣列等)回傳null
 */
function toU8(data) {
    if (data instanceof Uint8Array) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    }
    if (data instanceof ArrayBuffer) {
        return new Uint8Array(data)
    }
    if (ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    }
    return null
}


/**
 * 編碼資料片: [1][ackId u32][idLen u8][id][seq u32][total u32][payload], 整數皆big-endian
 *
 * @param {Integer} ackId 輸入請求序號(0～4294967295, 對端以同序號回ack)
 * @param {Object} meta 輸入{ id, seq, total }(id為1～255個ASCII字元之字串)
 * @param {Uint8Array} bytes 輸入酬載
 * @returns {Uint8Array} 回傳訊框; 輸入不合者拋錯(呼叫端視為未送出)
 */
function encodeChunk(ackId, meta, bytes) {
    let id = meta.id
    if (typeof id !== 'string' || id.length < 1 || id.length > 255 || !isU32(ackId) || !isU32(meta.seq) || !isU32(meta.total)) {
        throw new Error('invalid chunk')
    }
    let n = id.length
    let out = new Uint8Array(1 + 4 + 1 + n + 4 + 4 + bytes.byteLength)
    let dv = new DataView(out.buffer)
    out[0] = KIND_CHUNK
    dv.setUint32(1, ackId)
    out[5] = n
    for (let i = 0; i < n; i++) {
        let c = id.charCodeAt(i)
        if (c > 0x7f) {
            throw new Error('invalid chunk')
        }
        out[6 + i] = c
    }
    dv.setUint32(6 + n, meta.seq)
    dv.setUint32(10 + n, meta.total)
    out.set(bytes, 14 + n)
    return out
}


/**
 * 編碼ack: [2][ackId u32][ok u8][codeLen u8][code], 成功者codeLen為0; 不拋錯(拒收碼非字串、為空、過長或含非ASCII字元者取固定代用值'protocol error')
 *
 * @param {Integer} ackId 輸入請求序號(取自收到之資料片)
 * @param {Boolean} ok 輸入是否成功
 * @param {String} [code] 輸入拒收碼(ok為false時; 核心給之ACK_CODES詞彙)
 * @returns {Uint8Array} 回傳訊框
 */
function encodeAck(ackId, ok, code) {
    let s = ''
    if (ok !== true) {
        s = typeof code === 'string' && code.length >= 1 && code.length <= 255 && isAscii(code) ? code : 'protocol error'
    }
    let out = new Uint8Array(7 + s.length)
    let dv = new DataView(out.buffer)
    out[0] = KIND_ACK
    dv.setUint32(1, ackId >>> 0)
    out[5] = ok === true ? 1 : 0
    out[6] = s.length
    for (let i = 0; i < s.length; i++) {
        out[7 + i] = s.charCodeAt(i)
    }
    return out
}


/**
 * 編碼控制訊息: [3][UTF-8 JSON], 整框(含種類位元組)不超過MAX_CONTROL_BYTES
 *
 * @param {Object} obj 輸入控制訊息(一般物件, 含字串欄位t)
 * @returns {Uint8Array} 回傳訊框; 不是含字串t之一般物件、無法序列化或過長者拋錯(呼叫端視為未送出)
 */
function encodeControl(obj) {
    if (!isPlainObj(obj) || !isstr(obj.t)) {
        throw new Error('invalid control')
    }
    let bytes = encoder.encode(JSON.stringify(obj))
    if (1 + bytes.byteLength > MAX_CONTROL_BYTES) {
        throw new Error('invalid control')
    }
    let out = new Uint8Array(1 + bytes.byteLength)
    out[0] = KIND_CONTROL
    out.set(bytes, 1)
    return out
}


/**
 * 解碼一個二進位框; 格式不合者回傳null(呼叫端視為一次協定違規, 由核心計數), 不拋錯
 *
 * 回傳 { kind: 'chunk', ackId, meta: { id, seq, total }, bytes }、{ kind: 'ack', ackId, ok, code }、{ kind: 'control', obj }.
 * 格式不合: 空框、未知種類、資料片之標頭不完整或idLen為0、ack之長度不等於7 + codeLen或ok不為0或1或成功者codeLen不為0或拒收者codeLen為0或code含非ASCII位元組、
 * 控制訊框過長或不是UTF-8之JSON或不是一般物件或缺字串欄位t.
 *
 * @param {Uint8Array} u8 輸入一個訊框
 * @returns {Object|null} 回傳解碼結果或null
 */
function decodeFrame(u8) {
    let n = u8.byteLength
    if (n < 1) {
        return null
    }
    let kind = u8[0]
    if (kind === KIND_CHUNK) {
        if (n < 6) {
            return null
        }
        let idLen = u8[5]
        let head = 14 + idLen
        if (idLen === 0 || n < head) {
            return null
        }
        let dv = new DataView(u8.buffer, u8.byteOffset, n)
        return {
            kind: 'chunk',
            ackId: dv.getUint32(1),
            meta: { id: latin1(u8, 6, 6 + idLen), seq: dv.getUint32(6 + idLen), total: dv.getUint32(10 + idLen) },
            bytes: u8.subarray(head),
        }
    }
    if (kind === KIND_ACK) {
        if (n < 7) {
            return null
        }
        let ok = u8[5]
        let codeLen = u8[6]
        if (n !== 7 + codeLen || ok > 1 || (ok === 1 && codeLen !== 0) || (ok === 0 && codeLen === 0)) {
            return null
        }
        for (let i = 7; i < n; i++) {
            if (u8[i] > 0x7f) {
                return null //拒收碼為ASCII詞彙, 含高位元組者非本協定之發送者所為
            }
        }
        let dv = new DataView(u8.buffer, u8.byteOffset, n)
        return { kind: 'ack', ackId: dv.getUint32(1), ok: ok === 1, code: latin1(u8, 7, n) }
    }
    if (kind === KIND_CONTROL) {
        if (n > MAX_CONTROL_BYTES) {
            return null
        }
        let obj = null
        try {
            obj = JSON.parse(decoder.decode(u8.subarray(1)))
        }
        catch (err) {
            return null
        }
        if (!isPlainObj(obj) || !isstr(obj.t)) {
            return null
        }
        return { kind: 'control', obj }
    }
    return null
}


export {
    KIND_CHUNK,
    KIND_ACK,
    KIND_CONTROL,
    MAX_CONTROL_BYTES,
    MAX_FRAME_EXTRA,
    CODE_OTHER,
    CLOSE_CODES,
    closeCodeOf,
    reasonOfCode,
    unref,
    safeCode,
    toU8,
    encodeChunk,
    encodeAck,
    encodeControl,
    decodeFrame
}
