//api 測試之共用層: 迴環守門、起伺服器與客戶端、等事件、殘留檢查
import net from 'net'
import assert from 'assert'
import async_hooks from 'async_hooks'
import WConverwsServer from '../../src/WConverwsServer.mjs'
import WConverwsClient from '../../src/WConverwsClient.mjs'


//迴環守門: 只准連線 127.0.0.1/::1/localhost, 只准監聽 127.0.0.1(或埠0之系統配發於 127.0.0.1), 其餘拋錯(測試不外連、不對外監聽)
let LOOP = new Set(['127.0.0.1', '::1', 'localhost', '::ffff:127.0.0.1'])
let liveServers = new Set()


//killConns, 毀掉監聽於port之伺服器之全部TCP連線(客戶端見1006而自動重連)
function killConns(port) {
    let n = 0
    for (let srv of liveServers) {
        let a = srv.address()
        if (a && a.port === port) {
            for (let sk of srv.__wcvSocks) {
                sk.destroy()
                n += 1
            }
        }
    }
    return n
}
if (!net.Socket.prototype.__wcvGuard) {
    let oriConnect = net.Socket.prototype.connect
    net.Socket.prototype.connect = function(...args) {
        let o = args[0]
        if (Array.isArray(o)) {
            o = o[0] //net.createConnection 交出之正規化參數 [options, cb]
        }
        let host = null
        if (o && typeof o === 'object') {
            if (o.path) {
                return oriConnect.apply(this, args)
            }
            host = o.host === undefined ? 'localhost' : o.host
        }
        else if (typeof o === 'number' || (typeof o === 'string' && /^\d+$/.test(o))) {
            host = typeof args[1] === 'string' ? args[1] : 'localhost'
        }
        else if (typeof o === 'string') {
            return oriConnect.apply(this, args) //具名管道
        }
        if (!LOOP.has(String(host))) {
            throw new Error(`[test guard] non-loopback connect blocked: ${host}`)
        }
        return oriConnect.apply(this, args)
    }
    let oriListen = net.Server.prototype.listen
    net.Server.prototype.listen = function(...args) {
        let o = args[0]
        let host = null
        if (o && typeof o === 'object') {
            host = o.host
        }
        else if (typeof args[1] === 'string') {
            host = args[1]
        }
        if (host !== '127.0.0.1') {
            throw new Error(`[test guard] non-loopback listen blocked: ${host}`)
        }
        //記錄此伺服器之TCP連線, 供 killConns 模擬傳輸層中斷
        if (!this.__wcvSocks) {
            this.__wcvSocks = new Set()
            this.on('connection', (sk) => {
                this.__wcvSocks.add(sk)
                sk.on('close', () => this.__wcvSocks.delete(sk))
            })
            liveServers.add(this)
            this.on('close', () => liveServers.delete(this))
        }
        return oriListen.apply(this, args)
    }
    net.Socket.prototype.__wcvGuard = true
}


//liveTimers, 以 async_hooks 記錄現存之 Timeout(id → 建立處), 供殘留檢查列出建立處
let liveTimers = new Map()
async_hooks.createHook({
    init(id, type) {
        if (type === 'Timeout') {
            let lim = Error.stackTraceLimit
            Error.stackTraceLimit = 30
            let st = new Error().stack
            Error.stackTraceLimit = lim
            liveTimers.set(id, st.split('\n').slice(5, 18).join(' | '))
        }
    },
    destroy(id) {
        liveTimers.delete(id)
    },
}).enable()


//timersFrom, 建立處含該字樣之現存計時器(清除者之destroy鉤子於下一輪事件迴圈才到, 故先讓兩輪)
async function timersFrom(mark) {
    for (let i = 0; i < 2; i++) {
        await new Promise((resolve) => setImmediate(resolve))
    }
    return [...liveTimers.values()].filter((where) => where.includes(mark))
}


//nTimers, 現存之計時器數(Node getActiveResourcesInfo)
function nTimers() {
    return process.getActiveResourcesInfo().filter((x) => x === 'Timeout').length
}


//waitEvent, 等事件(含條件); 防懸置上限用真實計時器
function waitEvent(ee, name, pred = () => true, limitMs = 20000) {
    return new Promise((resolve, reject) => {
        let t = setTimeout(() => {
            ee.off(name, fn)
            reject(new Error(`waitEvent timeout: ${name}`))
        }, limitMs)
        function fn(...args) {
            let ok = false
            try {
                ok = pred(...args)
            }
            catch (err) {}
            if (ok) {
                clearTimeout(t)
                ee.off(name, fn)
                resolve(args)
            }
        }
        ee.on(name, fn)
    })
}


//createTraceBox, onTrace 事件收集與等待
function createTraceBox() {
    let evs = []
    let waiters = []
    let onTrace = (e) => {
        evs.push(e)
        for (let w of [...waiters]) {
            if (w.pred(e)) {
                waiters.splice(waiters.indexOf(w), 1)
                clearTimeout(w.t)
                w.resolve(e)
            }
        }
    }
    let wait = (pred, limitMs = 20000) => {
        let hit = evs.find(pred)
        if (hit) {
            return Promise.resolve(hit)
        }
        return new Promise((resolve, reject) => {
            let w = { pred, resolve }
            w.t = setTimeout(() => {
                waiters.splice(waiters.indexOf(w), 1)
                reject(new Error('trace wait timeout'))
            }, limitMs)
            waiters.push(w)
        })
    }
    return { evs, onTrace, wait }
}


//startServer, 自建伺服器於127.0.0.1之系統配發埠; 實際埠由funLog之'listening'取得; Ctor供故障注入測試換成faultLoad載入之建構子
async function startServer(opt = {}, Ctor = WConverwsServer) {
    let logs = []
    let tb = createTraceBox()
    let errors = []
    let port = null
    let wo = new Ctor({
        port: 0,
        host: '127.0.0.1',
        onTrace: tb.onTrace,
        funLog: (label, safe, detail) => {
            logs.push({ label, safe, detail })
            if (label === 'listening' && safe) {
                port = safe.port
            }
        },
        ...opt,
    })
    wo.on('error', (msg) => errors.push(msg))
    let conn = { ids: [] }
    wo.on('connChange', (ids) => {
        conn.ids = ids
    })
    let ok = await wo.ready
    return { wo, ok, port, url: `ws://127.0.0.1:${port}`, logs, errors, traces: tb, conn }
}


//waitConns, 等伺服器之連線清單滿足條件(以connChange事件驅動)
async function waitConns(s, pred, limitMs) {
    if (pred(s.conn.ids)) {
        return s.conn.ids
    }
    let [ids] = await waitEvent(s.wo, 'connChange', pred, limitMs)
    return ids
}


//newClient, Ctor同startServer
function newClient(url, opt = {}, Ctor = WConverwsClient) {
    let tb = createTraceBox()
    let errors = []
    let logs = []
    let wo = new Ctor({
        url,
        onTrace: tb.onTrace,
        funLog: (label, safe, detail) => logs.push({ label, safe, detail }),
        reconnectionDelay: 100,
        reconnectionDelayMax: 200,
        ...opt,
    })
    wo.on('error', (msg) => errors.push(msg))
    return { wo, errors, logs, traces: tb }
}


//openClient, 起客戶端並等到可呼叫(連線且收到hello: connOpen)
async function openClient(url, opt = {}) {
    let c = newClient(url, opt)
    await waitEvent(c.wo, 'connOpen')
    return c
}


//portFree, 埠已釋放(可於127.0.0.1重新監聽)
function portFree(port) {
    return new Promise((resolve) => {
        let s = net.createServer()
        s.once('error', () => resolve(false))
        s.listen({ port, host: '127.0.0.1' }, () => {
            s.close(() => resolve(true))
        })
    })
}


//createTracker, 每案建立之伺服器與客戶端, afterEach 一律收尾並檢查殘留
function createTracker() {
    let servers = []
    let clients = []
    let baseIds = new Set()
    let baseProc = {}
    let cleanups = []
    let PROC_EVS = ['uncaughtException', 'unhandledRejection', 'warning', 'exit']
    let leaked = () => [...liveTimers.entries()].filter(([id, where]) => !baseIds.has(id) && !/mocha/.test(where))
    return {
        begin() {
            servers = []
            clients = []
            cleanups = []
            baseIds = new Set(liveTimers.keys())
            for (let k of PROC_EVS) {
                baseProc[k] = process.listenerCount(k)
            }
        },
        server(s) {
            servers.push(s)
            return s
        },
        client(c) {
            clients.push(c)
            return c
        },
        //onEnd, 登錄收尾函數(對端、假伺服器等; 於客戶端與伺服器收尾之前, 依登錄之反序執行, 拋錯忽略)
        onEnd(fn) {
            cleanups.push(fn)
            return fn
        },
        async end() {
            for (let fn of cleanups.reverse()) {
                try {
                    await fn()
                }
                catch (err) {}
            }
            cleanups = []
            for (let c of clients) {
                await c.wo.close()
            }
            for (let s of servers) {
                if (s.conn && s.conn.ids.length > 0 && !s.traces.evs.some((e) => e.type === 'stop')) { //案內已stop者不再發connChange, 無可等
                    try {
                        await waitConns(s, (ids) => ids.length === 0, 5000)
                    }
                    catch (err) {}
                }
            }
            for (let s of servers) {
                await s.wo.stop()
            }
            //述語: 埠已釋放
            for (let s of servers) {
                if (s.port) {
                    assert.strictEqual(await portFree(s.port), true, `port ${s.port} not released`)
                }
            }
            //述語: 行程層監聽數回到基準
            for (let k of PROC_EVS) {
                assert.strictEqual(process.listenerCount(k), baseProc[k], `process listener ${k} leaked`)
            }
            //述語: 無殘留計時器(組裝中之訊息各持一個TTL計時器, 故亦涵蓋「組裝Map為空」); 關閉之收尾於下一輪事件迴圈完成
            let t0 = Date.now()
            while (leaked().length > 0 && Date.now() - t0 < 3000) {
                await new Promise((resolve) => setImmediate(resolve))
            }
            let lk = leaked()
            assert.ok(lk.length === 0, `timers leaked: ${lk.map(([, w]) => w).join(' || ')}`)
        },
    }
}


export { timersFrom, nTimers, waitEvent, createTraceBox, startServer, waitConns, newClient, openClient, portFree, killConns, createTracker }
