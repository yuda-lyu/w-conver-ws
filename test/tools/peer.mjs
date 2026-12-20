//協定2之對端(測試用): 以ws套件直接收發訊框, 不經被測之轉接層; 供「對被測伺服器扮演用戶端」與「對被測用戶端扮演伺服器」兩用
import http from 'http'
import crypto from 'crypto'
import WebSocket, { WebSocketServer } from 'ws'
import { encodeEnvelope, decodeEnvelope, splitBytes } from 'w-conver-core/src/WConvercr.mjs'
import { toU8, encodeChunk, encodeAck, encodeControl, decodeFrame } from '../../src/frame.mjs'


//makeId, 符合RE_ID之訊息id
function makeId() {
    return crypto.randomBytes(8).toString('hex')
}


//makePeer, 包一條已建立之ws連線: 解碼並記錄收到之訊框, 組出完整封套, 自動回ack(可關)
function makePeer(ws, opt = {}) {
    let frames = [] //收到之訊框(解碼後; 文字框為{ kind: 'text', text }, 解不出者為{ kind: 'bad' })
    let envs = [] //組好之封套
    let acks = [] //收到之ack
    let asm = new Map() //訊息id → 片陣列
    let waiters = []
    let closed = null //{ code, reason }
    let ackSeq = 0
    let peer = { ws, frames, envs, acks, autoAck: opt.autoAck !== false, ackMode: 'ok' }

    let wake = () => {
        for (let w of [...waiters]) {
            w()
        }
    }

    //until, 等條件函數回傳真值(回傳該值); 防懸置上限用真實計時器
    //連線關閉時其餘等候者以拒絕結束(不留計時器)
    peer.until = (fn, ms = 10000) => new Promise((resolve, reject) => {
        let v = fn()
        if (v) {
            resolve(v)
            return
        }
        let t = setTimeout(() => {
            waiters.splice(waiters.indexOf(w), 1)
            reject(new Error('peer.until timeout'))
        }, ms)
        let w = () => {
            let r = fn()
            if (r) {
                clearTimeout(t)
                waiters.splice(waiters.indexOf(w), 1)
                resolve(r)
            }
        }
        w.fail = () => {
            clearTimeout(t)
            reject(new Error('peer closed'))
        }
        waiters.push(w)
    })

    ws.on('error', () => {})
    ws.on('message', (data, isBinary) => {
        if (!isBinary) {
            frames.push({ kind: 'text', text: data.toString() })
            wake()
            return
        }
        let u8 = toU8(data)
        let f = decodeFrame(u8)
        if (f === null) {
            frames.push({ kind: 'bad' })
            wake()
            return
        }
        frames.push(f)
        if (f.kind === 'chunk') {
            if (peer.autoAck && ws.readyState === WebSocket.OPEN) {
                ws.send(peer.ackMode === 'ok' ? encodeAck(f.ackId, true) : encodeAck(f.ackId, false, peer.ackMode), { binary: true })
            }
            let a = asm.get(f.meta.id) || []
            a[f.meta.seq] = new Uint8Array(f.bytes) //複製(ws之Buffer可能為共用記憶體)
            asm.set(f.meta.id, a)
            if (a.filter((x) => x !== undefined).length === f.meta.total) {
                asm.delete(f.meta.id)
                let n = a.reduce((s, x) => s + x.length, 0)
                let all = new Uint8Array(n)
                let off = 0
                for (let x of a) {
                    all.set(x, off)
                    off += x.length
                }
                let env = decodeEnvelope(all)
                if (env !== null) {
                    envs.push(env)
                }
            }
        }
        else if (f.kind === 'ack') {
            acks.push(f)
        }
        wake()
    })
    ws.on('close', (code, reason) => {
        closed = { code, reason: reason.toString() }
        wake()
        for (let w of [...waiters]) {
            w.fail()
        }
        waiters.length = 0
    })

    peer.isClosed = () => closed !== null
    peer.closeInfo = () => closed
    peer.waitClose = (ms = 10000) => peer.until(() => closed, ms)
    peer.waitFrame = (pred, ms) => peer.until(() => frames.find(pred), ms)
    peer.waitControl = (t, ms) => peer.until(() => frames.find((f) => f.kind === 'control' && f.obj.t === t), ms)
    peer.waitEnv = (pred, ms) => peer.until(() => envs.find(pred), ms)

    //send, 送一個二進位框(ws之send), 連線非開啟時拋錯
    peer.send = (u8) => ws.send(u8, { binary: true })
    peer.sendText = (s) => ws.send(s)
    peer.sendControl = (obj) => peer.send(encodeControl(obj))
    peer.sendChunk = (meta, bytes, ackId = ++ackSeq) => peer.send(encodeChunk(ackId, meta, bytes))

    //sendEnv, 封套 → 位元組 → 切片 → 送出; 回傳訊息id
    peer.sendEnv = (env, o = {}) => {
        let id = o.id || makeId()
        let r = encodeEnvelope({ ...env, id })
        if (!r.ok) {
            throw new Error('encodeEnvelope failed')
        }
        let parts = splitBytes(r.bytes, o.chunkBytes || 524288)
        parts.forEach((p, i) => peer.sendChunk({ id, seq: i, total: parts.length }, p))
        return id
    }

    //hello, 客戶端hello(等伺服端hello回來)
    peer.hello = async (o = {}) => {
        peer.sendControl({ t: 'hello', v: 2, chunkBytes: 524288, authorization: 'Bearer x', ...o })
        return (await peer.waitControl('hello')).obj
    }

    //serverHello, 伺服端hello(對被測用戶端扮演伺服器)
    peer.serverHello = (o = {}) => peer.sendControl({ t: 'hello', v: 2, chunkBytes: 524288, maxMessageBytes: 104857600, heartbeatMs: 0, ...o })

    //call, 以req封套呼叫並等res
    peer.call = async (func, input, o = {}) => {
        let id = peer.sendEnv({ t: 'req', func, input, authorization: o.authorization === undefined ? 'Bearer x' : o.authorization }, o)
        return await peer.waitEnv((e) => e.t === 'res' && e.id === id, o.ms)
    }

    //close, 以關閉碼關閉
    peer.close = (code, reason) => ws.close(code, reason)
    peer.terminate = () => ws.terminate()
    return peer
}


//wireClient, 對被測伺服器扮演協定2用戶端(連上即回傳peer; 不自動送hello)
function wireClient(port, opt = {}) {
    return new Promise((resolve, reject) => {
        let ws = new WebSocket(`ws://127.0.0.1:${port}${opt.path || '/'}`, { headers: opt.headers, perMessageDeflate: opt.deflate === true, autoPong: opt.autoPong !== false })
        let peer = makePeer(ws, opt)
        ws.once('open', () => resolve(peer))
        ws.once('error', reject)
    })
}


//startFake, 對被測用戶端扮演協定2伺服器; onConn(peer, n)於每條連線建立時呼叫
async function startFake(onConn, opt = {}) {
    let hs = http.createServer()
    let wss = new WebSocketServer({ server: hs, perMessageDeflate: false })
    let conns = []
    let waiters = []
    wss.on('connection', (ws, req) => {
        let p = makePeer(ws, opt)
        p.req = req
        conns.push(p)
        if (opt.autoHello !== false) {
            //收到客戶端hello即回伺服端hello(opt.autoHello為物件時併入其欄位); 客戶端不送hello者(其他種類之框)以waitControl逾時結束, 不外洩
            p.waitControl('hello', 20000).then(() => {
                if (!p.isClosed()) {
                    p.serverHello(typeof opt.autoHello === 'object' ? opt.autoHello : {})
                }
            }, () => {})
        }
        onConn(p, conns.length)
        for (let w of [...waiters]) {
            w()
        }
    })
    await new Promise((resolve) => hs.listen(0, '127.0.0.1', resolve))
    let port = hs.address().port
    return {
        port,
        url: `ws://127.0.0.1:${port}`,
        conns,
        wss,
        //waitConn, 等累計之連線數達n(防懸置上限用真實計時器)
        waitConn: (n, ms = 15000) => new Promise((resolve, reject) => {
            if (conns.length >= n) {
                resolve(conns[n - 1])
                return
            }
            let t = setTimeout(() => {
                waiters.splice(waiters.indexOf(w), 1)
                reject(new Error(`waitConn timeout: ${n}`))
            }, ms)
            let w = () => {
                if (conns.length >= n) {
                    clearTimeout(t)
                    waiters.splice(waiters.indexOf(w), 1)
                    resolve(conns[n - 1])
                }
            }
            waiters.push(w)
        }),
        close: () => new Promise((resolve) => {
            for (let ws of wss.clients) {
                ws.terminate()
            }
            wss.close()
            hs.close(() => resolve())
            hs.closeAllConnections()
        }),
    }
}


export { makeId, makePeer, wireClient, startFake }
