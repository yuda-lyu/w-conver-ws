import http from 'http'
import WebSocket, { WebSocketServer } from 'ws'
import Evem from 'wsemi/src/evem.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getDiag from 'wsemi/src/getDiag.mjs'
import getTrace from 'wsemi/src/getTrace.mjs'
import genID from 'wsemi/src/genID.mjs'
import iseint from 'wsemi/src/iseint.mjs'
import cint from 'wsemi/src/cint.mjs'
import { readSessionOpt, SESSION_OPT_KEYS, createServerSession } from 'w-conver-core/src/WConvercr.mjs'
import { MAX_FRAME_EXTRA, closeCodeOf, toU8, encodeChunk, encodeAck, encodeControl, decodeFrame } from './frame.mjs'


//本檔為ws轉接層: 只負責傳輸(http伺服器與ws升級、線上格式之收送、心跳、關閉碼、停止時之拆除), 協定與會期(封套、分片、握手、請求與回覆、推送、取消、逾時、資源上限、
//違規處置、監聽者隔離、診斷遮罩)一律由w-conver-core之createServerSession負責; 規則帳本見sgud/rule/rulebook.md〈核心與傳輸之界線〉


//TAG, 警告與診斷之前綴
let TAG = 'w-conver-ws server'


//STOP_DRAIN_MS, stop時等各連線完成關閉交握之上限(逾時即強制中斷)
let STOP_DRAIN_MS = 2000


//CLOSE_GRACE_MS, 關閉連線時等對端回關閉框之上限(逾時即強制中斷, 不讓不回應之對端占用連線至ws之30秒逾時)
let CLOSE_GRACE_MS = 5000


//REMOVED, 1.x之鍵: 與核心之鍵重複而移除(給了值即同步拋錯, 同w-conver-core對strSplitLength之寫法)
let REMOVED = [
    ['maxPending', 'maxPendingPerConn'],
    ['maxPayload', 'chunkBytes'],
]


//KNOWN, 本端宣告之全部鍵(會期共用鍵取自核心; 已移除之鍵給了值即拋錯, 故亦為已宣告); opt.debug為true時對其餘自有鍵警告
let KNOWN = [
    ...SESSION_OPT_KEYS.server,
    'port', 'host', 'heartbeatMs',
    ...REMOVED.map(([k]) => k),
]


//HEARTBEAT_DEF, HEARTBEAT_DESC, 心跳間隔之預設與有效範圍之說明
let HEARTBEAT_DEF = 30000
let HEARTBEAT_DESC = 'an integer: 0 (disabled) or from 1000 to 600000'


//isHeartbeat, 是否為有效之心跳間隔; 有效範圍不連續, 故於同一次讀取判定兩段(分兩次警告者不共用[每鍵只警告一次]之紀錄)
function isHeartbeat(v) {
    return iseint(v, { use: 'safe', min: 0, max: 0 }) || iseint(v, { use: 'safe', min: 1000, max: 600000 })
}


//isHost, 非空白字串
function isHost(v) {
    return typeof v === 'string' && v.trim() !== ''
}


//refTimer, 計時器不阻止行程結束(Node)
function unref(t) {
    try {
        if (t && typeof t.unref === 'function') {
            t.unref()
        }
    }
    catch (err) {}
    return t
}


//safeCode, 錯誤碼(如ws之WS_ERR_*、ECONNRESET)只取大寫英數底線之短字串, 其餘為'unknown'
function safeCode(err) {
    let c = err !== null && typeof err === 'object' ? err.code : undefined
    return typeof c === 'string' && /^[A-Z0-9_]{1,40}$/.test(c) ? c : 'unknown'
}


//parseQuery, 升級請求之查詢字串 → 一般物件(解析失敗為空物件)
function parseQuery(url) {
    try {
        return Object.fromEntries(new URL(url, 'http://localhost').searchParams)
    }
    catch (err) {
        return {}
    }
}


//onHttp, 非升級之http請求一律回426
function onHttp(req, res) {
    let body = http.STATUS_CODES[426]
    res.writeHead(426, { 'Content-Length': Buffer.byteLength(body), 'Content-Type': 'text/plain' })
    res.end(body)
}


/**
 * 解析伺服器之opt(供WConverwsServer與測試使用; 不改寫opt)
 *
 * 同一個讀取器先交w-conver-core之readSessionOpt(會期共用鍵), 再讀傳輸專屬之鍵(port、host、heartbeatMs), 每鍵只讀一次.
 * 同步throw只限(訊息不含值): opt給了而非一般物件; 已移除之鍵(strSplitLength、maxPending、maxPayload)給了值; port、host給了而無效(監聽之位址不得改為預設). undefined與null為未給, 讀取拋錯者視為給了而無效.
 * 其餘鍵給了而無效時取預設(opt.debug為true時警告, 不含值); verifyConn給了而非函數者另列於errs(建構後以error事件通知); opt.debug為true時另對未宣告之自有鍵警告(只列鍵名).
 *
 * @memberof WConverwsServer
 * @param {Object} [opt] 輸入設定物件
 * @returns {Object} 回傳解析結果
 */
function parseOpt(opt) {
    let rd = getOptReader(TAG, opt, { known: KNOWN })

    //會期共用鍵(含已移除之鍵strSplitLength與verifyConn)
    let po = readSessionOpt(rd, 'server')

    //1.x之鍵(已移除); 讀取拋錯者亦為給了值
    for (let [k, use] of REMOVED) {
        if (rd.status(k) !== 'absent') {
            throw new Error(`invalid opt.${k}: removed, use opt.${use}`)
        }
    }

    //傳輸專屬鍵; port與host為監聽之位址: 給了而無效者不得改聽預設之位址
    let port = rd.strictInt('port', 8080, { use: 'listenPort' }, 'an integer from 0 to 65535')
    let host = rd.strict('host', '127.0.0.1', isHost, 'a non-blank string')
    let heartbeatMs = cint(rd('heartbeatMs', HEARTBEAT_DEF, isHeartbeat, HEARTBEAT_DESC, String(HEARTBEAT_DEF)))

    return {
        ...po,
        port,
        host,
        heartbeatMs,
    }
}


/**
 * 建立WebSocket伺服器(協定版本2; 與1.x不互通)
 *
 * 身分驗證責任: 本套件不驗證token, 只於各關卡呼叫使用方注入之函數; 未注入時之預設為放行或無身分.
 * 使用方須自行完整驗證——verifyConn 驗連線與每則請求之token(含本系統使用者存在、啟用、部署方授權), 於握手(apiType='connect')與每則請求(apiType='execute'、'push')各呼叫一次, 回傳(或resolve)嚴格等於true才放行, 其他值、拋錯或reject一律拒絕(permission denied), token撤銷於下一則請求即生效;
 * 未給verifyConn時全部連線與請求一律放行(須自行於上層控管存取); 本套件不提供依token反查執行身分之關卡與表操作授權; 處理函數之ctx不含token(execute之ctx為{ clientId, address }, clientPush之ctx為{ clientId, address, mode }),
 * 需依身分授權之函數, 由使用方於請求之input內帶應用層token, 於execute、clientPush之處理函數內自行反查並同等完整驗證(不可只解碼或只查id), 含函數層級之角色或成員檢查.
 * 權杖由用戶端於握手之hello訊框以authorization送出(不放網址, 不進伺服器之存取紀錄與代理紀錄).
 *
 * 協定與會期(分片與組裝、握手、請求與回覆、推送、取消、逾時、資源上限、監聽者隔離、診斷遮罩)由w-conver-core提供, 本類別只管理傳輸(http伺服器與ws升級、線上格式、心跳、關閉碼、停止).
 * 不檢查升級請求之Origin(瀏覽器之跨站連線與其他連線同樣只以verifyConn判定; 升級請求之標頭含origin, 於verifyConn之headers可取得).
 *
 * @class
 * @param {Object} [opt={}] 輸入設定物件，預設{}
 * @param {Integer} [opt.port=8080] 輸入伺服器之埠(0～65535整數或數字字串, 0為系統配發, 實際之埠見funLog之'listening'事件)，預設8080；給了而無效時同步拋錯
 * @param {String} [opt.host='127.0.0.1'] 輸入綁定位址，預設'127.0.0.1'(只接受本機連線)，需對外服務者明給'0.0.0.0'；給了而非字串或為空白者同步拋錯
 * @param {Integer} [opt.heartbeatMs=30000] 輸入心跳間隔毫秒數(0為停用, 否則1000～600000; 整數或數字字串)，預設30000；每個間隔對連線送ws ping，連續兩個完整間隔未收到該連線之任何訊框、ws ping或pong者強制中斷(間隔之相位與連線建立時刻無關, 故完全無聲之連線於建立後約2～3個間隔內被切斷)
 * @param {Function} [opt.verifyConn] 輸入身分驗證函數(sync或async)，以({ apiType, authorization, query, headers, address })呼叫，apiType為'connect'(握手)、'execute'或'push'(每則請求)，回傳(或resolve)嚴格等於true才放行；未給全部放行；給了而非函數時全部拒絕並發一則error；query與headers為每次呼叫各一份之複本，於函數內改動不影響其後之呼叫
 * @param {Integer} [opt.chunkBytes=524288] 輸入每片位元組數(16384～1048576)，預設512KB；同時決定單一ws訊框之上限(chunkBytes + 128)
 * @param {Integer} [opt.maxMessageBytes=104857600] 輸入單一訊息位元組上限(≥chunkBytes)，預設max(104857600, chunkBytes)
 * @param {Integer} [opt.maxPendingPerConn=16] 輸入每連線組裝中訊息數上限(1～256)，預設16
 * @param {Integer} [opt.maxPendingBytesPerConn] 輸入每連線組裝中位元組上限(≥maxMessageBytes)，預設maxMessageBytes
 * @param {Integer} [opt.maxPendingBytesTotal] 輸入全部連線組裝中位元組上限(≥maxPendingBytesPerConn)，預設max(4×maxMessageBytes, maxPendingBytesPerConn)
 * @param {Integer} [opt.maxInflightPerConn=64] 輸入每連線請求名額(1～1024)：處理中之execute與回覆外送中者合計，回覆全部片段獲ack才釋放；推送外送達此數時pushAll、pushTo以'server busy'落定，預設64
 * @param {Integer} [opt.window=4] 輸入送出時同時未ack之片數上限(1～16)，預設4
 * @param {Integer} [opt.ackTimeoutMs=30000] 輸入每片ack逾時毫秒數(≥1000)，同時為握手期限，預設30000
 * @param {Integer} [opt.partialTtlMs=60000] 輸入未組完訊息之存活毫秒數(≥1000)，預設60000
 * @param {Function} [opt.onTrace] 輸入觀察回調(e)=>{}，e為凍結之{ type, ... }(wsemi getTrace之形狀)，type為核心之'send-chunk'、'ack'、'ack-timeout'、'partial-expired'、'protocol-violation'、'over-budget'、'reply-dropped'、'verify-late'、'hello-timeout'、'stop'，及本層之'heartbeat-tick'、'heartbeat-timeout'、'ws-error'、'stop-drain-timeout'，不含資料值
 * @param {Function} [opt.funLog] 輸入診斷輸出函數(label, safe, detail)=>{}(wsemi getDiag)，給予時診斷只交給它
 * @param {Boolean} [opt.logDetail=false] 輸入console是否輸出遮罩後之細節，預設false
 * @param {Boolean} [opt.debug=false] 輸入opt無效或有未宣告之鍵時是否警告(不含值)，預設false
 * @returns {Object} 回傳通訊物件wo(evem)，具ready(Promise恆resolve布林值)、stop()、pushAll()、pushTo()，事件execute、clientPush、connChange、error
 * @example
 *
 * import WConverwsServer from 'w-conver-ws/src/WConverwsServer.mjs'
 *
 * let wo = new WConverwsServer({
 *     port: 8080,
 *     verifyConn: async ({ apiType, authorization }) => {
 *         return authorization === 'Bearer my-token' //依使用方之身分來源判定
 *     },
 * })
 *
 * wo.on('execute', function(func, input, pm, ctx) {
 *     if (func === 'add') {
 *         pm.resolve(input.p1 + input.p2)
 *     }
 *     else {
 *         pm.reject('unknown func')
 *     }
 * })
 * wo.on('clientPush', function(data, ctx) {
 *     console.log('clientPush', ctx.mode, data)
 * })
 * wo.on('connChange', function(clientIds) {
 *     console.log('clients', clientIds.length)
 * })
 * wo.on('error', function(msg) {
 *     console.log('error', msg)
 * })
 *
 * wo.ready.then((ok) => {
 *     console.log('ready', ok)
 * })
 *
 */
function WConverwsServer(opt) {

    //po, 先於任何副作用解析(同步throw之情形見parseOpt)
    let po = parseOpt(opt)

    //wo
    let wo = new Evem()

    //diag, 與核心共用(轉接層自身之診斷與核心之診斷走同一個輸出)
    let diag = getDiag({ logDetail: po.logDetail, funLog: po.funLog }, { safeKeys: ['apiType', 'code', 'count'] })

    //trace, 轉接層自有之觀察事件(與核心同一個onTrace出口; 未給onTrace者為null)
    let trace = getTrace({ onTrace: po.onTrace })

    //ss, 會期層(協定、握手、派發、推送、違規處置、監聽者隔離); po.errs由核心於下一個微任務發出
    let ss = createServerSession({ po, wo, diag })

    //guardCore, 呼叫核心之入口: 非預期之同步拋錯只進診斷, 不外洩到傳輸之事件發射端或計時器(會成為uncaughtException使行程結束), 亦不跳過轉接層之收尾
    function guardCore(label, fn) {
        try {
            return fn()
        }
        catch (err) {
            diag(label, undefined, () => err, 'error')
        }
    }

    //emitError, 轉接層自身之error事件(固定詞彙)
    function emitError(msg, getDetail) {
        diag(msg, undefined, getDetail, 'error')
        guardCore('emit failed', () => ss.emit('error', msg))
    }

    //stopStep, stop之一個步驟: 非預期拋錯只通報'stop failed', 其後之步驟照做(stop恆resolve且不跳過清計時器與關埠)
    async function stopStep(fn) {
        try {
            await fn()
        }
        catch (err) {
            emitError('stop failed', () => err)
        }
    }

    //server, ws以自建之http伺服器接管升級(停止時才能強制關閉全部socket)
    let server = http.createServer((req, res) => {
        try {
            onHttp(req, res)
        }
        catch (err) {
            diag('http failed', undefined, () => err, 'error') //不得成為uncaughtException: 中斷該請求
            res.destroy()
        }
    })
    let wss = new WebSocketServer({
        server,
        maxPayload: po.chunkBytes + MAX_FRAME_EXTRA, //控制訊框(≤16KiB)與一片(chunkBytes + 標頭)皆在內; 超過者ws以1009關閉
        perMessageDeflate: false, //訊框為已分片之二進位, 壓縮只增加CPU與解壓放大之風險
    })

    //stopping, 停止中(stop()同步設定, 其後之連線一律以4001關閉、推送一律拒; 核心之會期亦於stop()返回之前結束)
    let stopping = false

    //draining, 已送出4001而待其完成關閉交握之ws(含stop開始後才升級完成者); stop等到此集合清空或逾STOP_DRAIN_MS
    let draining = new Set()
    let drainNotify = null
    function trackDrain(ws) {
        if (ws.readyState === WebSocket.CLOSED || draining.has(ws)) {
            return
        }
        draining.add(ws)
        ws.once('close', () => {
            draining.delete(ws)
            if (draining.size === 0 && drainNotify) {
                drainNotify()
            }
        })
    }

    //recs, 全部ws連線(id → rec; 含尚在握手者)
    let recs = new Map()

    //hbTimer, 心跳計時器
    let hbTimer = null

    //listening, 已進入監聽(其後之http伺服器錯誤不是listen failed)
    let listening = false

    //sweep, 心跳之一個間隔: 連續兩個間隔無任何來訊者強制中斷, 其餘送ws ping(對已通過握手者另送控制訊框ping, 供不顯示ws ping之瀏覽器端偵測伺服器存活)
    function sweep() {
        if (trace) {
            trace('heartbeat-tick', { count: recs.size })
        }
        let ready = new Set(guardCore('sweep failed', () => ss.connIds())) //取不到時該次只略過控制框ping
        for (let rec of [...recs.values()]) {
            if (rec.seen) {
                rec.seen = false
                rec.idle = 0
            }
            else {
                rec.idle += 1
            }
            if (rec.idle >= 2) {
                if (trace) {
                    trace('heartbeat-timeout', {})
                }
                terminateWs(rec)
                continue
            }
            try {
                rec.ws.ping()
            }
            catch (err) {}
            if (ready.has(rec.id)) {
                try {
                    sendFrame(rec, encodeControl({ t: 'ping' }))
                }
                catch (err) {}
            }
        }
    }

    //sendFrame, 送出一個二進位框(連線非開啟時拋錯, 呼叫端視為未送出)
    function sendFrame(rec, frame) {
        if (rec.closing || rec.ws.readyState !== WebSocket.OPEN) {
            throw new Error('not open')
        }
        rec.ws.send(frame, { binary: true })
    }

    //terminateWs, 立即中斷(不送關閉框); 拋錯不外洩
    function terminateWs(rec) {
        rec.closing = true
        try {
            rec.ws.terminate()
        }
        catch (err) {}
    }

    //closeWs, 以關閉碼關閉(送出關閉框, 其後之來訊丟棄; 對端逾時不回應者強制中斷); 冪等
    function closeWs(rec, code, reason) {
        if (rec.closed) {
            return
        }
        rec.closing = true
        try {
            rec.ws.close(code, reason)
        }
        catch (err) {}
        if (rec.closeTimer === null) {
            rec.closeTimer = unref(setTimeout(() => {
                rec.closeTimer = null
                try {
                    rec.ws.terminate()
                }
                catch (err) {}
            }, CLOSE_GRACE_MS))
        }
    }

    //nextAckId, 配發請求序號(u32循環, 跳過表內仍在等候者)
    function nextAckId(rec) {
        do {
            rec.ackSeq = (rec.ackSeq + 1) >>> 0
        } while (rec.acks.has(rec.ackSeq))
        return rec.ackSeq
    }

    //onConnection
    function onConnection(ws, req) {

        //ws之error監聽須最先掛上: 無監聽者之error事件會成為uncaughtException使行程結束(框錯誤、TCP重置皆經此)
        let rec = { id: '', ws, h: null, acks: new Map(), ackSeq: 0, seen: true, idle: 0, closeTimer: null, closed: false, closing: false, errEmitted: false }
        ws.on('error', (err) => {
            let code = safeCode(err)
            if (trace) {
                trace('ws-error', { code }) //傳輸層之錯誤只進觀察事件(框錯誤另依下列通報一次)
            }
            //ws自己偵測之框錯誤(未遮罩框、超長框、非法UTF-8、保留位元、非法opcode等): 該連線已由ws關閉, 通報一次
            if (/^WS_ERR_/.test(code) && !rec.errEmitted) {
                rec.errEmitted = true
                emitError('protocol error')
            }
        })

        //ws之close監聽同樣先掛上: 其後任一步非預期拋錯(由connection之捕捉中斷該連線)時, 仍由此清除連線表之登記並通知核心
        ws.on('close', () => {
            rec.closed = true
            rec.closing = true
            if (rec.closeTimer !== null) {
                clearTimeout(rec.closeTimer)
                rec.closeTimer = null
            }
            rec.acks.clear()
            recs.delete(rec.id)
            if (rec.h !== null) {
                guardCore('close failed', () => rec.h.onClose())
            }
        })

        //停止中: 不進會期, 直接以4001關閉
        if (stopping) {
            rec.closing = true
            try {
                ws.close(4001, 'disconnected by server')
            }
            catch (err) {}
            trackDrain(ws) //stop開始後才升級完成者亦納入排乾
            return
        }

        //id
        let id = genID()
        while (recs.has(id)) {
            id = genID()
        }
        rec.id = id
        recs.set(id, rec)

        //conn, 核心所需之傳輸物件
        let conn = {
            id,
            address: req && req.socket && typeof req.socket.remoteAddress === 'string' ? req.socket.remoteAddress : '',
            query: parseQuery(req && req.url),
            headers: { ...(req && req.headers) },
            sendChunk: (meta, bytes, ackCb) => {
                if (rec.closing || ws.readyState !== WebSocket.OPEN) {
                    return false
                }
                let ackId = nextAckId(rec)
                let frame = null
                try {
                    frame = encodeChunk(ackId, meta, bytes)
                }
                catch (err) {
                    return false
                }
                rec.acks.set(ackId, ackCb)
                try {
                    ws.send(frame, { binary: true })
                }
                catch (err) {
                    rec.acks.delete(ackId)
                    return false
                }
                return { release: () => rec.acks.delete(ackId) }
            },
            sendControl: (obj) => {
                let o = obj
                if (obj.t === 'hello') {
                    o = { ...obj, heartbeatMs: po.heartbeatMs } //傳輸專屬鍵: 供用戶端偵測伺服器存活
                }
                sendFrame(rec, encodeControl(o))
            },
            close: (reason) => {
                closeWs(rec, closeCodeOf(reason), reason)
            },
            terminate: () => {
                terminateWs(rec) //已交給傳輸之位元組無從收回(ack逾時、握手逾時): 異常中斷, 使對端重連
            },
        }

        //h, 核心之處理器(握手由客戶端hello之authorization經verifyConn驗證)
        let h = null
        try {
            h = ss.attach(conn)
        }
        catch (err) {
            diag('attach failed', undefined, () => err, 'error')
            terminateWs(rec)
        }
        rec.h = h

        ws.on('pong', () => {
            rec.seen = true
        })

        //對端之ws ping亦為來訊(只送ping而不回pong者同樣存活); pong由ws自動回覆
        ws.on('ping', () => {
            rec.seen = true
        })

        ws.on('message', (data, isBinary) => {
            if (rec.closing || h === null) {
                return //已關閉或關閉中: 其後之來訊丟棄
            }
            rec.seen = true
            try {
                if (isBinary !== true) {
                    h.onViolation() //文字框
                    return
                }
                let u8 = toU8(data)
                let f = u8 === null ? null : decodeFrame(u8)
                if (f === null) {
                    h.onViolation() //解不出之框、未知種類、畸形或超長之控制框
                    return
                }
                if (f.kind === 'chunk') {
                    let acked = false
                    h.onChunk(f.meta, f.bytes, (r) => {
                        if (acked) {
                            return
                        }
                        acked = true
                        try {
                            sendFrame(rec, encodeAck(f.ackId, r !== null && typeof r === 'object' && r.ok === true, r !== null && typeof r === 'object' ? r.code : undefined))
                        }
                        catch (err) {} //連線已結束: 不送
                    })
                }
                else if (f.kind === 'ack') {
                    let cb = rec.acks.get(f.ackId)
                    if (cb === undefined) {
                        return //遲到或重複: 靜默忽略
                    }
                    rec.acks.delete(f.ackId)
                    try {
                        cb(f.ok ? { ok: true } : { ok: false, code: f.code })
                    }
                    catch (err) {}
                }
                else if (f.obj.t === 'hello') {
                    h.onHello({ v: f.obj.v, chunkBytes: f.obj.chunkBytes, authorization: f.obj.authorization })
                }
                else {
                    h.onViolation() //未知之t
                }
            }
            catch (err) {
                diag('receive failed', undefined, () => err, 'error')
            }
        })
    }

    wss.on('connection', (ws, req) => {
        try {
            onConnection(ws, req)
        }
        catch (err) {
            //內部非預期之例外不得成為uncaughtException: 中斷該連線
            diag('connection failed', undefined, () => err, 'error')
            try {
                ws.terminate()
            }
            catch (err2) {}
        }
    })

    //wss之error(含http伺服器之錯誤轉送): 由下方server之error監聽處理, 此處只防無監聽者而拋錯
    wss.on('error', () => {})

    //ready/listen
    let readyResolve = null
    server.on('error', (err) => {
        if (!listening) {
            emitError('listen failed', () => err)
            if (readyResolve) {
                readyResolve(false)
            }
        }
        else {
            diag('server error', { code: safeCode(err) }, () => err, 'error')
        }
    })

    /**
     * 啟動完成之Promise，恆resolve不reject：監聽完成後resolve true，啟動失敗(含埠被占)resolve false並發error('listen failed')；啟動前已呼叫stop()者resolve false
     *
     * @memberof WConverwsServer
     */
    wo.ready = Promise.resolve().then(() => new Promise((resolve) => {
        if (stopping) {
            resolve(false)
            return
        }
        readyResolve = resolve
        server.once('listening', () => {
            listening = true
            if (stopping) {
                resolve(false)
                return
            }
            if (po.heartbeatMs > 0) {
                hbTimer = unref(setInterval(sweep, po.heartbeatMs))
            }
            if (typeof po.funLog === 'function') {
                try {
                    let a = server.address()
                    let r = po.funLog('listening', { port: a !== null && typeof a === 'object' ? a.port : po.port, host: po.host })
                    if (r && typeof r.then === 'function') {
                        r.then(null, () => {})
                    }
                }
                catch (err) {}
            }
            resolve(true)
        })
        try {
            server.listen(po.port, po.host)
        }
        catch (err) {
            emitError('listen failed', () => err)
            resolve(false)
        }
    }))

    /**
     * 對當下已通過握手之全部連線各送一次(資料只序列化一次)
     *
     * @memberof WConverwsServer
     * @function pushAll
     * @param {*} data 輸入資料
     * @param {Function} [cbProgress] 輸入進度回調({ prog, p, m })，prog為0～100整數(依ack計)、p為已確認之位元組數(各連線合計)、m為'upload'
     * @returns {Promise} 回傳Promise，resolve{ total, ok, failed }(個別連線之失敗——外送達maxInflightPerConn、途中斷線、ack逾時——計入failed, 不reject)；只有整體性之失敗才reject: 資料不可序列化'invalid output: must be serializable'、過大'message too large'、停止中'disconnected'
     */
    wo.pushAll = function(data, cbProgress) {
        if (stopping) {
            return Promise.reject('disconnected') //核心停止後亦拒; 此處不倚賴核心之停止成功(stopSessions非預期拋錯時會期仍在)
        }
        return ss.pushAll(data, cbProgress)
    }

    /**
     * 對單一連線送出
     *
     * @memberof WConverwsServer
     * @function pushTo
     * @param {String} clientId 輸入連線id(connChange、execute之ctx.clientId)
     * @param {*} data 輸入資料
     * @param {Function} [cbProgress] 輸入進度回調({ prog, p, m })
     * @returns {Promise} 回傳Promise，全部片段ack即resolve；連線不存在或途中斷線reject'disconnected'、外送達maxInflightPerConn reject'server busy'、ack逾時reject'timeout'
     */
    wo.pushTo = function(clientId, data, cbProgress) {
        if (stopping) {
            return Promise.reject('disconnected') //同pushAll
        }
        return ss.pushTo(clientId, data, cbProgress)
    }

    let stopPm = null

    /**
     * 停止(恆resolve, 冪等): 其後之連線與推送一律拒, 核心結束全部會期(在途與外送中者落定、組裝與計時器清空; 以上於stop()返回之前完成, 其後不再發connChange、execute、clientPush) → 以關閉碼4001關閉全部連線(含尚在握手者; 至多等2秒完成關閉交握, 逾時強制中斷) → 關閉http伺服器(埠隨即可再監聽)
     *
     * @memberof WConverwsServer
     * @function stop
     * @returns {Promise} 回傳Promise，恆resolve，失敗以error事件通知
     */
    wo.stop = function() {
        if (stopPm) {
            return stopPm
        }
        stopping = true
        //會期於返回之前同步結束(留待微任務者, 其間到達之驗證結果仍會公告連線或派發請求); 拆除傳輸之其餘步驟延至微任務,
        //使stopPm先於任何觀察通知(含核心stopSessions之stop trace)賦值: 其中再呼叫stop()得同一Promise
        let sessions = null
        stopPm = Promise.resolve().then(async () => {
            await sessions
            if (hbTimer !== null) {
                clearInterval(hbTimer)
                hbTimer = null
            }
            await wo.ready //監聽(或失敗)已定: 其後server.close才有確定之對象

            //全部ws連線(含尚在握手者)以4001關閉, 至多等STOP_DRAIN_MS(用戶端回關閉框後各自結束), 其餘強制中斷
            await stopStep(async () => {
                let list = []
                try {
                    list = [...wss.clients]
                }
                catch (err) {}
                for (let ws of list) {
                    try {
                        ws.close(4001, 'disconnected by server')
                    }
                    catch (err) {}
                    trackDrain(ws)
                }
                if (draining.size > 0) {
                    let t = null
                    let timedOut = false
                    await new Promise((resolve) => {
                        drainNotify = resolve
                        t = setTimeout(() => {
                            timedOut = true
                            resolve()
                        }, STOP_DRAIN_MS)
                    })
                    drainNotify = null
                    clearTimeout(t)
                    if (timedOut && trace) {
                        trace('stop-drain-timeout', { count: draining.size })
                    }
                }
            })
            await stopStep(() => {
                for (let ws of [...wss.clients]) {
                    try {
                        ws.terminate()
                    }
                    catch (err) {}
                }
            })

            //關閉http伺服器(含升級中而尚未成為ws之連線)
            try {
                wss.close()
            }
            catch (err) {
                emitError('stop failed', () => err)
            }
            await new Promise((resolve) => {
                let t = setTimeout(resolve, STOP_DRAIN_MS)
                let done = () => {
                    clearTimeout(t)
                    resolve()
                }
                try {
                    server.close(done) //未在監聽者(啟動失敗)之回呼帶錯誤, 同樣視為完成
                    if (typeof server.closeAllConnections === 'function') {
                        server.closeAllConnections()
                    }
                }
                catch (err) {
                    emitError('stop failed', () => err)
                    done()
                }
            })
        })
        sessions = stopStep(() => ss.stopSessions())
        return stopPm
    }

    return wo
}


//parseOpt掛為靜態屬性而非具名匯出: 建置入口只可有default匯出, 否則UMD之module.exports為物件而非建構子
WConverwsServer.parseOpt = parseOpt


export default WConverwsServer
