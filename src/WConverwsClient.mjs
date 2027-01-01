import WSC from 'w-websocket-client/src/WWebsocketClient.mjs'
import Evem from 'wsemi/src/evem.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import getDiag from 'wsemi/src/getDiag.mjs'
import getTrace from 'wsemi/src/getTrace.mjs'
import getErrorMessage from 'wsemi/src/getErrorMessage.mjs'
import isbol from 'wsemi/src/isbol.mjs'
import chkValue from 'wsemi/src/chkValue.mjs'
import { readSessionOpt, SESSION_OPT_KEYS, createClientSession } from 'w-conver-core/src/WConvercr.mjs'
import { MAX_CONTROL_BYTES, MAX_FRAME_EXTRA, closeCodeOf, reasonOfCode, unref, safeCode, toU8, encodeChunk, encodeAck, encodeControl, decodeFrame } from './frame.mjs'


//本檔為ws轉接層: 只負責傳輸(WebSocket之建立、握手期限、重連與退避、心跳、關閉碼、線上格式之收送), 協定與會期(封套、分片、握手、呼叫、取消、逾時、資源上限、
//違規處置、監聽者隔離、診斷遮罩)一律由w-conver-core之createClientSession負責; 規則帳本見sgud/rule/rulebook.md〈核心與傳輸之界線〉


//TAG, 警告與診斷之前綴
let TAG = 'w-conver-ws client'


//CLOSE_GRACE_MS, 關閉連線時等對端回關閉框之上限(逾時即強制中斷)
let CLOSE_GRACE_MS = 5000


//REMOVED, 1.x之鍵: 與核心之鍵重複而移除(給了值即同步拋錯); 值為訊息內之改用說明
let REMOVED = { maxPending: 'opt.maxPendingPerConn', maxPayload: 'opt.chunkBytes' }


//KNOWN, 本端宣告之全部鍵(會期共用鍵取自核心; 已移除之鍵由讀取器視為已宣告); opt.debug為true時對其餘自有鍵警告
let KNOWN = [
    ...SESSION_OPT_KEYS.client,
    'url', 'reconnection', 'reconnectionAttempts', 'reconnectionDelay', 'reconnectionDelayMax', 'randomizationFactor',
]


//OPEN, WebSocket.readyState之開啟值
let OPEN = 1


//isWsUrl, 須為ws:或wss:之絕對網址字串且不含片段('#'; WebSocket建構子拒絕含片段之網址, 通過本檢查而無法連線者會反覆重連)
function isWsUrl(v) {
    if (typeof v !== 'string' || v === '' || v.indexOf('#') >= 0) {
        return false
    }
    try {
        let u = new URL(v)
        return u.protocol === 'ws:' || u.protocol === 'wss:'
    }
    catch (err) {
        return false
    }
}


//statusOf, 升級請求得非101之回應時之HTTP狀態碼: ws只於錯誤訊息載明; 其他錯誤與瀏覽器(不提供原因)為undefined
function statusOf(err) {
    let m = /^Unexpected server response: (\d{3})$/.exec(getErrorMessage(err))
    return m === null ? undefined : Number(m[1])
}


/**
 * 解析客戶端之opt(供WConverwsClient與測試使用; 不改寫opt)
 *
 * 同一個讀取器先交w-conver-core之readSessionOpt(會期共用鍵), 再讀傳輸專屬之鍵(url、reconnection、reconnectionAttempts、reconnectionDelay、reconnectionDelayMax、randomizationFactor), 每鍵只讀一次.
 * 同步throw只限(訊息不含值): opt給了而非一般物件; 已移除之鍵(strSplitLength、token、maxPending、maxPayload)給了值; url給了而無效(連線目標不得改為預設). undefined與null為未給, 讀取拋錯者視為給了而無效.
 * 其餘鍵給了而無效時取預設(opt.debug為true時警告, 不含值); opt.debug為true時另對未宣告之自有鍵警告(只列鍵名).
 *
 * @memberof WConverwsClient
 * @param {Object} [opt] 輸入設定物件
 * @returns {Object} 回傳解析結果
 */
function parseOpt(opt) {
    let rd = getOptReader(TAG, opt, { known: KNOWN, removed: REMOVED }) //1.x之鍵(已移除)給了值(含讀取拋錯)即拋錯

    //會期共用鍵(含已移除之鍵strSplitLength、token與getToken、tokenType、timeout)
    let po = readSessionOpt(rd, 'client')

    //傳輸專屬鍵; url為連線目標: 給了而無效者不得改連預設之位址
    let url = rd.strict('url', 'ws://localhost:8080', isWsUrl, 'a ws: or wss: URL string without a fragment')
    let reconnection = rd('reconnection', true, isbol, 'a boolean', 'true')
    let reconnectionAttempts = rd.read('reconnectionAttempts') === Infinity ? Infinity : rd.int('reconnectionAttempts', Infinity, { use: 'safe', min: 0 }, 'a non-negative integer or Infinity')
    let reconnectionDelay = rd.int('reconnectionDelay', 1000, { use: 'timer', min: 100 }, 'an integer from 100 to 2147483647')
    let reconnectionDelayMax = rd.int('reconnectionDelayMax', Math.max(5000, reconnectionDelay), { use: 'timer', min: reconnectionDelay }, 'an integer from reconnectionDelay to 2147483647')
    let randomizationFactor = rd.num('randomizationFactor', 0.5, { min: 0, max: 1 }, 'a number from 0 to 1')

    return {
        ...po,
        url,
        reconnection,
        reconnectionAttempts,
        reconnectionDelay,
        reconnectionDelayMax,
        randomizationFactor,
    }
}


/**
 * 建立WebSocket使用者(Node.js與Browser)端物件(協定版本2; 與1.x不互通)
 *
 * 身分: 每次(重)連線之握手前呼叫opt.getToken, 以`${tokenType} ${token}`為authorization於握手之hello訊框送出(不放網址); 由伺服器之verifyConn判定(見WConverwsServer).
 * 身分驗證責任: 本套件不驗證token, 只於各關卡呼叫使用方注入之函數; 驗證由伺服器端使用方完整負責(見WConverwsServer).
 * 握手被伺服器拒絕(permission denied)後本物件永久關閉且不再自動重試, 換權杖後須另建用戶端.
 *
 * Node.js與瀏覽器皆可用(Node.js請以src版引用: import WConverwsClient from 'w-conver-ws/src/WConverwsClient.mjs'; dist之w-converws-client.umd.js為瀏覽器版).
 * 協定與會期(分片與組裝、握手、呼叫、取消、逾時、資源上限、監聽者隔離、診斷遮罩)由w-conver-core提供, 本類別只管理傳輸(WebSocket、握手期限、重連與退避、心跳、關閉碼).
 *
 * 斷線: 傳輸中斷時已送出任一片之execute、push reject'disconnected'(不於重連後補送), 尚在等候握手(伺服器hello)之呼叫跨重連保留至其自身逾時、signal或永久關閉.
 * 伺服器停止(關閉碼4001)時在途呼叫reject'disconnected by server'並發error('disconnected by server')，其後依退避重連(伺服器重啟後自動恢復)；握手被拒(4002)、協定錯誤(4003)、版本不合(4004)為永久關閉.
 * 重連: 傳輸中斷(含握手逾時、心跳逾時)後依退避重連，延遲為min(reconnectionDelayMax, reconnectionDelay × 2^n)加上±randomizationFactor之隨機偏移(n為連續失敗次數，握手通過後歸零)、結果夾在0～reconnectionDelayMax；
 * 連不上(被拒、逾時、升級請求得非101之回應、握手完成前中斷): 每次失敗發觀察事件'connect-failed'，每一段連不上之期間(自第一次失敗至握手通過)發一次error('can not connect')；呼叫不因此落定，仍等候至連上或其自身逾時；已連上而中斷者於其後第一次重連失敗時才發.
 * reconnection為false或重連次數用盡者，於傳輸中斷時即為終止(不論該次中斷之原因，含伺服器停止之4001): 發一次error('disconnected')，其後之呼叫reject'disconnected'(該次在途呼叫仍依其中斷原因落定，如4001者reject'disconnected by server').
 *
 * @class
 * @param {Object} [opt={}] 輸入設定物件，預設{}
 * @param {String} [opt.url='ws://localhost:8080'] 輸入伺服器網址(ws:或wss:之絕對網址，不得含片段'#'；原樣交給傳輸，路徑與查詢不改寫、不附權杖)，給了而無效時同步拋錯
 * @param {Function} [opt.getToken=()=>''] 輸入取得token之函數(sync或async)，拋錯或reject時發error('getToken failed')並永久關閉(在途、排隊與其後之呼叫reject'getToken failed')；權杖隨握手之hello訊框送出，該訊框(tokenType、權杖與約60位元組之固定內容，以UTF-8之JSON計)上限為16384位元組，超過者伺服器無從讀取，故於建立連線之前即以同一方式處置(診斷輸出另載明訊框之長度)
 * @param {String} [opt.tokenType='Bearer'] 輸入token類型字串，空字串或只含空白者視為未給
 * @param {Boolean} [opt.reconnection=true] 輸入是否自動重連
 * @param {Integer} [opt.reconnectionAttempts=Infinity] 輸入連續重連之次數上限(非負整數或數字字串，或Infinity；握手通過後歸零)，用盡即永久關閉
 * @param {Integer} [opt.reconnectionDelay=1000] 輸入首次重連延遲毫秒數(≥100)
 * @param {Integer} [opt.reconnectionDelayMax=5000] 輸入重連延遲上限毫秒數(≥reconnectionDelay)，預設max(5000, reconnectionDelay)(reconnectionDelay大於5000時取reconnectionDelay)
 * @param {Number} [opt.randomizationFactor=0.5] 輸入重連延遲之隨機偏移比例(0～1)
 * @param {Integer} [opt.chunkBytes=524288] 輸入每片位元組數(16384～1048576)，與伺服器取較小者；同時決定單一ws訊框之上限(chunkBytes + 128，僅Node.js端可設)
 * @param {Integer} [opt.maxMessageBytes=104857600] 輸入接收之單一訊息位元組上限(≥chunkBytes)，預設max(104857600, chunkBytes)
 * @param {Integer} [opt.maxPendingPerConn=16] 輸入接收中訊息數上限
 * @param {Integer} [opt.maxPendingBytesPerConn] 輸入接收中位元組上限(≥maxMessageBytes)，預設maxMessageBytes
 * @param {Integer} [opt.window=4] 輸入送出時同時未ack之片數上限(1～16)
 * @param {Integer} [opt.ackTimeoutMs=30000] 輸入每片ack逾時毫秒數(≥1000)，同時為握手期限：自建立WebSocket起此時間內未完成握手(含升級與伺服器之hello)即中斷該連線並依退避重連
 * @param {Integer} [opt.partialTtlMs=60000] 輸入未組完訊息之存活毫秒數(≥1000)
 * @param {Integer} [opt.timeout=300000] 輸入execute與push之閒置逾時毫秒數(收到ack或回覆片段即重新計時)，0為不限
 * @param {Function} [opt.onTrace] 輸入觀察回調(e)=>{}，e為凍結之{ type, ... }(wsemi getTrace之形狀)，type為核心之'send-chunk'、'ack'、'ack-timeout'、'execute-timeout'、'partial-expired'、'protocol-violation'、'over-budget'、'hello-timeout'、'token-late'(較舊之取權杖於其後才失敗，已不影響現行之會期)，'connect-failed'(每次建立連線失敗，{ attempt, status }，attempt為本段連不上期間之第幾次、status為HTTP狀態碼，取不到者無此鍵，瀏覽器恆無)，及本層之'connect-timeout'、'heartbeat-timeout'、'reconnect-schedule'、'ws-error'，不含資料值
 * @param {Function} [opt.funLog] 輸入診斷輸出函數(label, safe, detail)=>{}(wsemi getDiag)
 * @param {Boolean} [opt.logDetail=false] 輸入console是否輸出遮罩後之細節
 * @param {Boolean} [opt.debug=false] 輸入opt無效時或有未宣告之鍵時是否警告(不含值)
 * @returns {Object} 回傳通訊物件wo(evem)，具execute()、push()、close()，事件connOpen(握手完成、可呼叫時)、connClose、connReconnect、serverPush、error
 * @example
 *
 * import WConverwsClient from 'w-conver-ws/src/WConverwsClient.mjs'
 *
 * let wo = new WConverwsClient({
 *     url: 'ws://localhost:8080',
 *     getToken: () => 'my-token',
 * })
 *
 * wo.on('connOpen', function() {
 *     wo.execute('add', { p1: 1, p2: 2 }, function({ prog, p, m }) {
 *         console.log('progress', m, prog)
 *     })
 *         .then((r) => {
 *             console.log('add', r) //3
 *         })
 *         .catch((err) => {
 *             console.log('failed', err) //固定詞彙, 或伺服器pm.reject之值
 *         })
 * })
 * wo.on('serverPush', function(data, ctx) {
 *     console.log('serverPush', ctx.mode, data)
 * })
 * wo.on('error', function(msg) {
 *     console.log('error', msg)
 * })
 *
 */
function WConverwsClient(opt) {

    //po, 先於任何副作用
    let po = parseOpt(opt)

    //wo
    let wo = new Evem()

    //diag, 與核心共用(轉接層自身之診斷與核心之診斷走同一個輸出; 權杖之遮罩由核心於其細節加註)
    let diag = getDiag({ logDetail: po.logDetail, funLog: po.funLog }, { safeKeys: ['apiType', 'code', 'count'] })

    //trace, 轉接層自有之觀察事件(與核心同一個onTrace出口; 未給onTrace者為null)
    let trace = getTrace({ onTrace: po.onTrace })

    //cs, 會期層(協定、握手、呼叫、取消、逾時、違規處置、監聽者隔離)
    let cs = createClientSession({ po, wo, diag })

    //guardCore, 呼叫核心之入口: 非預期之同步拋錯只進診斷, 不外洩到呼叫端或傳輸之事件發射端(會成為uncaughtException使行程結束), 亦不跳過轉接層之收尾
    function guardCore(label, fn) {
        try {
            return fn()
        }
        catch (err) {
            diag(label, undefined, () => err, 'error')
        }
    }

    //emitError, 轉接層自身之error事件(固定詞彙); 先診斷後事件, 兩者同一字串
    function emitError(msg, safe, getDetail) {
        diag(msg, safe, getDetail, 'error')
        guardCore('emit failed', () => cs.emit('error', msg))
    }

    //狀態
    let ended = false //會期已永久關閉(其後不再重連、不再建立連線)
    let terminalPending = null //永久關閉之原因(通知監聽者之前先記下; 監聽者於通知中呼叫close()不改寫終態)
    let cur = null //目前之連線(att; 建立WebSocket起至中斷之間), 舊連線之遲到事件以此比對後丟棄
    let gen = 0 //連線世代
    let attemptsUsed = 0 //自上次握手通過起已排定之重連次數(退避之指數)
    let retryTimer = null //重連計時器
    let retried = false //目前之連線係由重連而來(握手通過後發connReconnect)

    //clearRetry
    function clearRetry() {
        if (retryTimer !== null) {
            clearTimeout(retryTimer)
            retryTimer = null
        }
    }

    //terminateWs, 立即中斷(Node.js為terminate, 瀏覽器無此方法改為close); 拋錯不外洩
    function terminateWs(att) {
        try {
            if (typeof att.ws.terminate === 'function') {
                att.ws.terminate()
            }
            else {
                att.ws.close()
            }
        }
        catch (err) {}
    }

    //closeWs, 以關閉碼關閉(送出關閉框; 對端逾時不回應者強制中斷); 冪等, 拋錯不外洩
    function closeWs(att, code, reason) {
        if (att.closed) {
            return //該傳輸已關閉(收到close事件)
        }
        try {
            att.ws.close(code, reason)
        }
        catch (err) {}
        if (att.closeTimer === null) {
            att.closeTimer = unref(setTimeout(() => {
                att.closeTimer = null
                terminateWs(att)
            }, CLOSE_GRACE_MS))
        }
    }

    //endAtt, 結束一個連線之記帳(其後該連線之全部事件被丟棄): 清握手與心跳計時器、ack表
    function endAtt(att) {
        att.dead = true
        if (att.connectTimer !== null) {
            clearTimeout(att.connectTimer)
            att.connectTimer = null
        }
        if (att.hbTimer !== null) {
            clearInterval(att.hbTimer)
            att.hbTimer = null
        }
        att.acks.clear()
        if (cur === att) {
            cur = null
        }
    }

    //calcDelay, 第n次(0起)重連之延遲: min(max, delay × 2^n)加上±randomizationFactor之隨機偏移, 結果不超過max
    function calcDelay(n) {
        let base = Math.min(po.reconnectionDelay * Math.pow(2, n), po.reconnectionDelayMax)
        let dev = Math.floor(Math.random() * po.randomizationFactor * base)
        let ms = Math.random() < 0.5 ? base - dev : base + dev
        return Math.min(Math.max(Math.floor(ms), 0), po.reconnectionDelayMax)
    }

    //terminal, 轉接層放棄傳輸: 會期以code永久關閉(在途、排隊與其後之呼叫以code落定); 終態先於通知
    function terminal(code, withError, safe, getDetail) {
        ended = true
        clearRetry()
        terminalPending = code
        guardCore('shutdown failed', () => cs.shutdown(code))
        if (withError) {
            emitError(code, safe, getDetail)
        }
    }

    //willRetry, 傳輸於此時中斷者是否會再重連
    function willRetry() {
        return po.reconnection && attemptsUsed < po.reconnectionAttempts
    }

    //markEnd, 傳輸已中斷而不會再重連: 於任何通知(監聽者、onTrace、funLog)之前先定案終態為disconnected, 其內呼叫close()者不改寫; 其後另有確定之原因者(關閉碼4002、4003、4004)由該處覆寫
    function markEnd() {
        if (!ended && !willRetry()) {
            terminalPending = 'disconnected'
        }
    }

    //afterDisconnect, 傳輸中斷(暫時)之後: 依退避重連; 不會再重連者(reconnection為false、次數用盡)為終止(不論該次中斷之原因, 含伺服器停止之4001)
    //att為該次連線({ passed, status, err }): 通過握手前即結束者為連不上, 先通報核心(次數、期間與只通知一次由核心判定)再排定重連, 通知之內同步close()者不留計時器
    function afterDisconnect(att) {
        if (ended) {
            return
        }
        if (!att.passed) {
            guardCore('connect fail failed', () => cs.onConnectFail({ status: att.status, retry: willRetry(), getDetail: () => att.err }))
            if (ended) {
                return
            }
        }
        if (willRetry()) {
            let delay = calcDelay(attemptsUsed)
            attemptsUsed += 1
            //先登記計時器再發觀察事件: 觀察回調內同步close()者(clearRetry)方清得到它
            retryTimer = setTimeout(() => {
                retryTimer = null
                retried = true
                start()
            }, delay)
            if (trace) {
                trace('reconnect-schedule', { delay, attempt: attemptsUsed })
            }
            return
        }
        terminal('disconnected', true)
    }

    //failAttempt, 本次連線異常中斷(握手逾時、心跳逾時、hello送不出): 結束該傳輸並丟棄其後事件, 通知核心為暫時中斷, 依退避重連; 呼叫端各於其第一個通知之前先markEnd()
    function failAttempt(att) {
        if (att.dead) {
            return
        }
        endAtt(att)
        terminateWs(att)
        guardCore('disconnect failed', () => cs.onDisconnect({ reason: 'disconnected', code: 'disconnected' })) //核心無現行連線(尚未onConnect)者為空操作
        afterDisconnect(att)
    }

    //sendFrame, 送出一個二進位框(連線非開啟時拋錯, 呼叫端視為未送出)
    function sendFrame(att, frame) {
        if (att.dead || att !== cur || att.ws.readyState !== OPEN) {
            throw new Error('not open')
        }
        att.ws.send(frame, { binary: true })
    }

    //nextAckId, 配發請求序號(u32循環, 跳過表內仍在等候者)
    function nextAckId(att) {
        do {
            att.ackSeq = (att.ackSeq + 1) >>> 0
        } while (att.acks.has(att.ackSeq))
        return att.ackSeq
    }

    //onMessage, 一個連線收到之一個ws訊息
    function onMessage(att, data, isBinary) {
        if (att.dead || att !== cur) {
            return //舊連線之遲到事件
        }
        att.seen = true
        try {
            if (isBinary !== true) {
                cs.onViolation() //文字框
                return
            }
            let u8 = toU8(data)
            let f = u8 === null ? null : decodeFrame(u8)
            if (f === null) {
                cs.onViolation() //解不出之框、未知種類、畸形或超長之控制框
                return
            }
            if (f.kind === 'chunk') {
                let acked = false
                cs.onChunk(f.meta, f.bytes, (r) => {
                    if (acked) {
                        return
                    }
                    acked = true
                    try {
                        sendFrame(att, encodeAck(f.ackId, r !== null && typeof r === 'object' && r.ok === true, r !== null && typeof r === 'object' ? r.code : undefined))
                    }
                    catch (err) {} //連線已結束: 不送
                })
            }
            else if (f.kind === 'ack') {
                let cb = att.acks.get(f.ackId)
                if (cb === undefined) {
                    return //遲到或重複: 靜默忽略
                }
                att.acks.delete(f.ackId)
                try {
                    cb(f.ok ? { ok: true } : { ok: false, code: f.code })
                }
                catch (err) {}
            }
            else if (f.obj.t === 'hello') {
                onHello(att, f.obj)
            }
            else if (f.obj.t === 'partial expired' && typeof f.obj.id === 'string') {
                cs.onPartialExpired(f.obj.id)
            }
            else if (f.obj.t !== 'ping') {
                cs.onViolation() //未知之t或缺欄位
            }
        }
        catch (err) {
            diag('receive failed', undefined, () => err, 'error')
        }
    }

    //onHello, 伺服端hello: 交核心驗證, 通過後取消握手期限、啟動心跳偵測、發connReconnect
    function onHello(att, obj) {
        if (att.helloed) {
            return //同一連線重複之hello忽略
        }
        att.helloed = true
        att.passed = cs.onHello({ v: obj.v, chunkBytes: obj.chunkBytes, maxMessageBytes: obj.maxMessageBytes })
        if (!att.passed || ended || att.dead || att !== cur) {
            return //核心判定版本不合等而永久關閉
        }
        if (att.connectTimer !== null) {
            clearTimeout(att.connectTimer)
            att.connectTimer = null
        }
        attemptsUsed = 0
        //heartbeatMs為傳輸專屬欄位(伺服端hello可不帶; 0為停用): 給了而非0或1000～600000之整數者, 計一次協定違規(核心之違規處置)並不啟動偵測
        let hb = obj.heartbeatMs
        let hbOk = hb === undefined || hb === 0 || chkValue(hb, 'N3', 'heartbeatMs', { int: true, min: 1000, max: 600000 }).ok
        if (!hbOk) {
            cs.onViolation()
            if (ended || att.dead || att !== cur) {
                return //違規累計而永久關閉
            }
        }
        if (hbOk && hb >= 1000) {
            //自建立計時器起算: 連續兩個完整間隔無任何來訊(hello已於計時器之前收到, 不抵第一個間隔)即中斷
            att.seen = false
            att.idle = 0
            att.hbTimer = setInterval(() => {
                if (att.dead || att !== cur) {
                    return
                }
                if (att.seen) {
                    att.seen = false
                    att.idle = 0
                    return
                }
                att.idle += 1
                if (att.idle >= 2) {
                    markEnd()
                    if (trace) {
                        trace('heartbeat-timeout', {})
                    }
                    failAttempt(att)
                }
            }, hb)
        }
        if (retried) {
            retried = false
            cs.emit('connReconnect')
        }
    }

    //onClose, 一個連線之關閉(code與reason取自對端之關閉框; 異常結束為1006)
    function onClose(att, code) {
        att.closed = true
        if (att.closeTimer !== null) {
            clearTimeout(att.closeTimer)
            att.closeTimer = null
        }
        if (att.dead || att !== cur) {
            return //舊連線(含本層已結束者)之遲到事件
        }
        let r = reasonOfCode(code)
        let opened = att.opened
        endAtt(att)
        if (ended) {
            return
        }
        if (r === 'permission denied') {
            //握手被拒: 永久關閉(不再重試), 換權杖須另建用戶端
            ended = true
            clearRetry()
            terminalPending = r
            guardCore('denied failed', () => cs.onDenied())
        }
        else if (r === 'protocol error' || r === 'protocol version mismatch') {
            //協定錯誤或版本不合: 永久關閉
            ended = true
            clearRetry()
            terminalPending = r
            emitError(r)
            guardCore('shutdown failed', () => cs.shutdown(r))
        }
        else if (r === 'disconnected by server') {
            //伺服器停止: 暫時中斷, 依退避重連(伺服器重啟後自動恢復)
            markEnd()
            guardCore('disconnect failed', () => cs.onDisconnect({ reason: r, code: r }))
            afterDisconnect(att)
        }
        else {
            //其他關閉碼(含1006): 傳輸異常, 暫時中斷
            markEnd()
            if (opened) {
                guardCore('disconnect failed', () => cs.onDisconnect({ reason: 'disconnected', code: 'disconnected' }))
            }
            afterDisconnect(att)
        }
    }

    //makeConn, 核心所需之傳輸物件(每次連線建一個)
    function makeConn(att) {
        return {
            sendChunk: (meta, bytes, ackCb) => {
                if (att.dead || att !== cur || !att.opened || att.ws.readyState !== OPEN) {
                    return false
                }
                let ackId = nextAckId(att)
                let frame = null
                try {
                    frame = encodeChunk(ackId, meta, bytes)
                }
                catch (err) {
                    return false
                }
                att.acks.set(ackId, ackCb)
                try {
                    att.ws.send(frame, { binary: true })
                }
                catch (err) {
                    att.acks.delete(ackId)
                    return false
                }
                return { release: () => att.acks.delete(ackId) }
            },
            close: (reason) => {
                //核心之永久關閉(使用端close、握手被拒、版本不合、違規累計): 其後不再重連
                ended = true
                clearRetry()
                if (terminalPending === null) {
                    terminalPending = reason
                }
                endAtt(att)
                closeWs(att, closeCodeOf(reason), reason)
            },
            terminate: () => {
                //已交給傳輸之位元組無從收回(ack逾時): 結束傳輸並丟棄其後事件; 核心於本函數返回後才完成本次斷線(發connClose、落定在途),
                //故重連之排程與不會再重連之永久關閉延至微任務, 使核心先以原原因完成本次斷線
                if (att.dead) {
                    return
                }
                endAtt(att)
                markEnd()
                terminateWs(att)
                Promise.resolve().then(() => {
                    afterDisconnect(att)
                })
            },
        }
    }

    //connect, 建立一次連線: 先取權杖(耗時不計入握手期限), 再建立WebSocket並自此起算握手期限
    async function connect() {
        if (ended) {
            return
        }
        let g = ++gen
        let authorization = ''
        try {
            authorization = await cs.getAuthorization()
        }
        catch (err) {
            if (!ended && g === gen) {
                terminal('getToken failed', false) //error已由核心發出
            }
            return
        }
        if (ended || g !== gen) {
            return
        }

        //hello, 握手之控制訊框於建立連線之前即編碼: 權杖過長而逾控制訊框上限者重連亦無從通過, 同取權杖失敗(永久關閉); 長度與上限寫入診斷, 不含權杖
        let helloObj = null
        let hello = null
        try {
            helloObj = { t: 'hello', ...cs.hello(), authorization }
            hello = encodeControl(helloObj)
        }
        catch (err) {
            if (helloObj === null) {
                //核心非預期拋錯: 視為本次連線失敗, 依退避重連
                markEnd()
                diag('hello failed', undefined, () => err, 'error')
                afterDisconnect({ passed: false, err })
                return
            }
            let n = 1 + new TextEncoder().encode(JSON.stringify(helloObj)).byteLength
            terminal('getToken failed', true, { code: 'message too large', count: n }, () => `the hello frame with the authorization is ${n} bytes, the limit is ${MAX_CONTROL_BYTES}`)
            return
        }

        let att = { g, ws: null, conn: null, opened: false, helloed: false, passed: false, status: undefined, err: undefined, dead: false, closed: false, acks: new Map(), ackSeq: 0, connectTimer: null, hbTimer: null, closeTimer: null, seen: true, idle: 0 }
        att.conn = makeConn(att)
        cur = att
        let ws = null
        try {
            ws = new WSC({
                url: po.url,
                binaryType: 'arraybuffer',
                wsOptions: { maxPayload: po.chunkBytes + MAX_FRAME_EXTRA, perMessageDeflate: false }, //只Node.js端有作用
                open: () => {
                    if (att.dead || att !== cur) {
                        return
                    }
                    att.opened = true
                    try {
                        cs.onConnect(att.conn)
                        if (att.dead || att !== cur) {
                            return
                        }
                        sendFrame(att, hello)
                    }
                    catch (err) {
                        markEnd()
                        diag('hello failed', undefined, () => err, 'error')
                        failAttempt(att)
                    }
                },
                message: (data, isBinary) => {
                    onMessage(att, data, isBinary)
                },
                close: (code) => {
                    onClose(att, code)
                },
                error: (err) => {
                    if (att.dead || att !== cur) {
                        return
                    }
                    //傳輸層之錯誤只進觀察事件(重連期間每次失敗皆會觸發, 其後之close事件依關閉碼處置); 留待連不上之通報取用
                    markEnd() //error之後必有close
                    att.status = statusOf(err)
                    att.err = err
                    if (trace) {
                        trace('ws-error', { code: safeCode(err) })
                    }
                },
            })
        }
        catch (err) {
            ws = null
        }
        if (ws === null || ws.error !== undefined) {
            //無法建立(網址無法解析、建構子拋錯): 視為本次連線失敗
            if (cur === att) {
                cur = null
            }
            att.dead = true
            markEnd()
            diag('can not create websocket', undefined, undefined, 'error')
            afterDisconnect(att)
            return
        }
        att.ws = ws

        //握手期限: 自建立WebSocket起(含升級與伺服器之hello), 早於核心之期限(核心自onConnect起算); 屆至即結束該連線並依退避重連
        att.connectTimer = setTimeout(() => {
            att.connectTimer = null
            if (att.dead || att !== cur) {
                return
            }
            markEnd()
            if (trace) {
                trace('connect-timeout', {})
            }
            diag('handshake timeout', { code: 'timeout' }, undefined, 'warn')
            failAttempt(att)
        }, po.ackTimeoutMs)
    }

    /**
     * 對伺服器執行函數
     *
     * @memberof WConverwsClient
     * @function execute
     * @param {String} func 輸入函數名稱(非空字串)
     * @param {*} [input] 輸入資料(須可序列化; 值之往返語意見README〈值之往返〉)
     * @param {Function} [cbProgress] 輸入進度回調({ prog, p, m })，prog為0～100整數、p為已確認之位元組數、m為'upload'或'download'
     * @param {Object} [ropt] 輸入設定物件
     * @param {AbortSignal} [ropt.signal] 輸入中止訊號
     * @returns {Promise} 回傳Promise，resolve伺服器pm.resolve之值(含0、false、''、null；undefined之往返為undefined、NaN為null)；reject固定詞彙、伺服器pm.reject之值(經遮罩，Error為字串)或signal.reason
     */
    wo.execute = function(func, input, cbProgress, ropt) {
        return cs.execute(func, input, cbProgress, ropt)
    }

    /**
     * 送資料給伺服器(伺服器以clientPush事件接收, 不自動轉送給其他客戶端)
     *
     * @memberof WConverwsClient
     * @function push
     * @param {*} data 輸入資料
     * @param {Function} [cbProgress] 輸入進度回調({ prog, p, m })
     * @param {Object} [ropt] 輸入設定物件
     * @param {String} [ropt.mode='deliver'] 輸入語意標記'broadcast'或'deliver'(其他值視為'deliver')
     * @param {AbortSignal} [ropt.signal] 輸入中止訊號
     * @returns {Promise} 回傳Promise，全部片段經伺服器確認即resolve；reject固定詞彙或signal.reason
     */
    wo.push = function(data, cbProgress, ropt) {
        return cs.push(data, cbProgress, ropt)
    }

    /**
     * 關閉(恆resolve): 停止重連、以關閉碼1000關閉連線、在途與排隊之呼叫以closed reject、清除計時器；其後之呼叫reject'closed'
     * 先前已因他因永久關閉者(如握手被拒、協定錯誤)，終態維持其首個原因
     *
     * @memberof WConverwsClient
     * @function close
     * @returns {Promise} 回傳Promise
     */
    wo.close = function() {
        ended = true
        clearRetry()
        if (terminalPending !== null) {
            guardCore('shutdown failed', () => cs.shutdown(terminalPending)) //永久關閉之通知期間內同步close(): 保留該終態
        }
        let p = guardCore('close failed', () => cs.close()) //核心對現行連線呼叫conn.close('closed')
        if (cur !== null) {
            //尚在建立連線(核心尚無現行連線): 自行關閉
            let att = cur
            endAtt(att)
            if (att.ws !== null) {
                closeWs(att, closeCodeOf('closed'), 'closed')
            }
        }
        return p || Promise.resolve() //核心close拋錯時亦恆resolve
    }

    //start, 開始一次連線(取權杖後建立WebSocket); 拋錯不外洩
    function start() {
        connect().catch((err) => {
            diag('connect failed', undefined, () => err, 'error')
        })
    }

    start()

    return wo
}


//parseOpt掛為靜態屬性而非具名匯出: 建置入口只可有default匯出, 否則UMD之module.exports(瀏覽器之全域值)為物件而非建構子
WConverwsClient.parseOpt = parseOpt


export default WConverwsClient
