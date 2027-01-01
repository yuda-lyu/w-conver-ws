import assert from 'assert'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import WConverwsServer from '../src/WConverwsServer.mjs'
import WConverwsClient from '../src/WConverwsClient.mjs'


let SP = WConverwsServer.parseOpt
let CP = WConverwsClient.parseOpt

//SERVER_KEYS, CLIENT_KEYS: 兩端opt之全部鍵(核心之會期鍵 + 傳輸專屬鍵)
let CORE = ['chunkBytes', 'maxMessageBytes', 'maxPendingPerConn', 'maxPendingBytesPerConn', 'window', 'ackTimeoutMs', 'partialTtlMs', 'onTrace', 'funLog', 'logDetail', 'debug']
let SERVER_KEYS = [...CORE, 'verifyConn', 'maxPendingBytesTotal', 'maxInflightPerConn', 'port', 'host', 'heartbeatMs']
let CLIENT_KEYS = [...CORE, 'getToken', 'tokenType', 'timeout', 'url', 'reconnection', 'reconnectionAttempts', 'reconnectionDelay', 'reconnectionDelayMax', 'randomizationFactor']


//withWarns, 於debug:true之下收集console.warn(opt無效之警告)
function withWarns(fn) {
    let warns = []
    let ori = console.warn
    console.warn = (...a) => warns.push(a.join(' '))
    try {
        fn()
    }
    finally {
        console.warn = ori
    }
    return warns
}


//thrower, 只有一個鍵而讀取即拋錯之opt
function thrower(k) {
    return Object.defineProperty({}, k, {
        enumerable: true,
        get() {
            throw new Error('boom')
        },
    })
}


describe('unit-opt', function() {

    describe('預設值', function() {

        it('伺服器: port 8080、host 127.0.0.1(1.x為全部介面)、heartbeatMs 30000, 及核心之預設', function() {
            let po = SP()
            assert.strictEqual(po.port, 8080)
            assert.strictEqual(po.host, '127.0.0.1')
            assert.strictEqual(po.heartbeatMs, 30000)
            assert.strictEqual(po.chunkBytes, 524288)
            assert.strictEqual(po.maxMessageBytes, 104857600)
            assert.strictEqual(po.maxPendingPerConn, 16)
            assert.strictEqual(po.maxInflightPerConn, 64)
            assert.strictEqual(po.window, 4)
            assert.strictEqual(po.ackTimeoutMs, 30000)
            assert.strictEqual(po.partialTtlMs, 60000)
            assert.strictEqual(po.verifyDenyAll, false)
        })

        it('用戶端: url ws://localhost:8080、reconnection true、attempts Infinity、delay 1000、delayMax 5000、random 0.5', function() {
            let po = CP()
            assert.strictEqual(po.url, 'ws://localhost:8080')
            assert.strictEqual(po.reconnection, true)
            assert.strictEqual(po.reconnectionAttempts, Infinity)
            assert.strictEqual(po.reconnectionDelay, 1000)
            assert.strictEqual(po.reconnectionDelayMax, 5000)
            assert.strictEqual(po.randomizationFactor, 0.5)
            assert.strictEqual(po.tokenType, 'Bearer')
            assert.strictEqual(po.timeout, 300000)
        })

        it('reconnectionDelayMax預設為max(5000, reconnectionDelay)', function() {
            assert.strictEqual(CP({ reconnectionDelay: 8000 }).reconnectionDelayMax, 8000)
            assert.strictEqual(CP({ reconnectionDelay: 200 }).reconnectionDelayMax, 5000)
        })

        it('opt為undefined、null時同為預設(不拋錯)', function() {
            for (let v of [undefined, null]) {
                assert.strictEqual(SP(v).port, 8080)
                assert.strictEqual(CP(v).url, 'ws://localhost:8080')
            }
        })
    })

    describe('連線目標(port、host、url): 給了而無效即同步拋錯, 不連往預設之位址(dspec〈輸入參數之檢測機制〉之連線目標)', function() {

        let MSG_PORT = 'invalid opt.port: must be an integer from 0 to 65535'
        let MSG_HOST = 'invalid opt.host: must be a non-blank string'
        let MSG_URL = 'invalid opt.url: must be a ws: or wss: URL string without a fragment'

        it('未給(undefined、null)者用預設; 有效值照用', function() {
            for (let v of [undefined, null]) {
                assert.strictEqual(SP({ port: v }).port, 8080)
                assert.strictEqual(SP({ host: v }).host, '127.0.0.1')
                assert.strictEqual(CP({ url: v }).url, 'ws://localhost:8080')
            }
            for (let [v, want] of [[0, 0], [65535, 65535], ['8123', 8123], ['0', 0]]) {
                assert.strictEqual(SP({ port: v }).port, want, String(v))
            }
            for (let v of ['0.0.0.0', '::1', 'localhost']) {
                assert.strictEqual(SP({ host: v }).host, v)
            }
            for (let v of ['wss://example.com/x?y=1', 'ws://127.0.0.1:9', 'ws://127.0.0.1:9/x?y=1&z=%23']) {
                assert.strictEqual(CP({ url: v }).url, v)
            }
        })

        for (let v of [-1, 65536, 1.5, NaN, Infinity, 'abc', '', '1.5', {}, [], true]) {
            it(`伺服器 port 為 ${JSON.stringify(v) || String(v)}(${typeof v}, ${String(v)}): 拋 ${MSG_PORT}`, function() {
                assert.throws(() => SP({ port: v }), { message: MSG_PORT })
                assert.throws(() => new WConverwsServer({ port: v }), { message: MSG_PORT })
            })
        }

        for (let v of ['', '   ', '\t', 5, 0, false, {}, []]) {
            it(`伺服器 host 為 ${JSON.stringify(v)}: 拋 ${MSG_HOST}`, function() {
                assert.throws(() => SP({ port: 0, host: v }), { message: MSG_HOST })
                assert.throws(() => new WConverwsServer({ port: 0, host: v }), { message: MSG_HOST })
            })
        }

        for (let v of ['http://x', 'https://x', '/x', 'x', '', '   ', 'ftp://x', 'ws://localhost:8080/#demo', 'wss://example.com#', 5, 0, false, {}, []]) {
            it(`用戶端 url 為 ${JSON.stringify(v)}: 拋 ${MSG_URL}`, function() {
                assert.throws(() => CP({ url: v }), { message: MSG_URL })
                assert.throws(() => new WConverwsClient({ url: v }), { message: MSG_URL })
            })
        }

        it('讀取拋錯者同給了而無效', function() {
            assert.throws(() => SP(thrower('port')), { message: MSG_PORT })
            assert.throws(() => SP(thrower('host')), { message: MSG_HOST })
            assert.throws(() => CP(thrower('url')), { message: MSG_URL })
        })

        it('opt本身給了而非一般物件(陣列、字串、數字、布林、類別實例): 無從得知連線目標, 拋 invalid opt: must be a readable object', function() {
            class Opt {}
            for (let v of [[], 'x', 5, true, new Map(), new Opt()]) {
                for (let fn of [SP, CP, (o) => new WConverwsServer(o), (o) => new WConverwsClient(o)]) {
                    assert.throws(() => fn(v), { message: 'invalid opt: must be a readable object' })
                }
            }
        })

        it('拋錯之訊息不含給定之值; 與debug無關且不另輸出警告', function() {
            let secret = 'SECRET-tgt-1'
            let warns = withWarns(() => {
                for (let debug of [false, true]) {
                    for (let fn of [() => SP({ debug, port: secret }), () => SP({ debug, host: { secret } }), () => CP({ debug, url: `http://${secret}` })]) {
                        assert.throws(fn, (e) => /^invalid opt\.(port|host|url): must be /.test(e.message) && !e.message.includes(secret))
                    }
                }
            })
            assert.deepStrictEqual(warns, [])
        })

        it('拋錯先於任何副作用: 不監聽、不建立連線、不取權杖', async function() {
            let net = (await import('net')).default
            let n = { listen: 0, connect: 0, token: 0 }
            let ori = { listen: net.Server.prototype.listen, connect: net.Socket.prototype.connect }
            for (let [obj, k] of [[net.Server.prototype, 'listen'], [net.Socket.prototype, 'connect']]) {
                obj[k] = function(...a) {
                    n[k] += 1
                    return ori[k].apply(this, a)
                }
            }
            try {
                assert.throws(() => new WConverwsServer({ port: 'x' }))
                assert.throws(() => new WConverwsServer({ port: 0, host: ' ' }))
                assert.throws(() => new WConverwsClient({
                    url: 'x',
                    getToken: () => {
                        n.token += 1
                        return ''
                    }
                }))
                await new Promise((resolve) => setImmediate(resolve))
                assert.deepStrictEqual(n, { listen: 0, connect: 0, token: 0 })
                //對照: 同一組替身於有效之opt下確實量得到
                let wo = new WConverwsServer({ port: 0 })
                assert.strictEqual(await wo.ready, true)
                await wo.stop()
                assert.strictEqual(n.listen, 1)
            }
            finally {
                net.Server.prototype.listen = ori.listen
                net.Socket.prototype.connect = ori.connect
            }
        })
    })

    describe('已移除之鍵: 給了值即於建構時同步拋錯(不留別名)', function() {

        for (let [k, use] of [['strSplitLength', 'chunkBytes'], ['maxPending', 'maxPendingPerConn'], ['maxPayload', 'chunkBytes']]) {
            for (let v of [1, 0, -1, 1000, '5', true, {}, 'x', NaN]) {
                it(`兩端: ${k}給${JSON.stringify(v) === undefined ? String(v) : JSON.stringify(v)}拋 invalid opt.${k}: removed, use opt.${use}`, function() {
                    let msg = `invalid opt.${k}: removed, use opt.${use}`
                    assert.throws(() => SP({ [k]: v }), (e) => e.message === msg)
                    assert.throws(() => CP({ [k]: v }), (e) => e.message === msg)
                    assert.throws(() => new WConverwsServer({ port: 0, [k]: v }), (e) => e.message === msg)
                    assert.throws(() => new WConverwsClient({ [k]: v }), (e) => e.message === msg)
                })
            }
            it(`兩端: ${k}為undefined或null者視為未給(不拋)`, function() {
                SP({ [k]: undefined })
                SP({ [k]: null })
                CP({ [k]: undefined })
                CP({ [k]: null })
            })
            it(`兩端: ${k}讀取拋錯者視為給了值, 拋同一訊息(有此鍵而讀不出, 不當成未給)`, function() {
                let msg = `invalid opt.${k}: removed, use opt.${use}`
                assert.throws(() => SP(thrower(k)), { message: msg })
                assert.throws(() => CP(thrower(k)), { message: msg })
            })
        }

        it('客戶端: token(1.x)給了值拋 invalid opt.token: removed, use opt.getToken', function() {
            assert.throws(() => CP({ token: '*' }), (e) => e.message === 'invalid opt.token: removed, use opt.getToken')
            assert.throws(() => new WConverwsClient({ token: 'abc' }), (e) => e.message === 'invalid opt.token: removed, use opt.getToken')
        })

        it('拋錯之訊息不含給定值(不外洩權杖)', function() {
            let secret = 'SECRET-tok-123'
            for (let k of ['token', 'maxPending', 'maxPayload', 'strSplitLength']) {
                try {
                    CP({ [k]: secret })
                    assert.fail('should throw')
                }
                catch (e) {
                    assert.ok(!e.message.includes(secret))
                }
            }
        })

        it('建構時拋錯先於任何副作用: 伺服器不監聽、用戶端不建立連線', async function() {
            let ConnGuard = 0
            let net = (await import('net')).default
            let ori = net.Socket.prototype.connect
            net.Socket.prototype.connect = function(...a) {
                ConnGuard += 1
                return ori.apply(this, a)
            }
            try {
                assert.throws(() => new WConverwsClient({ url: 'ws://127.0.0.1:1', maxPayload: 5 }))
                await new Promise((resolve) => setImmediate(resolve))
                assert.strictEqual(ConnGuard, 0)
            }
            finally {
                net.Socket.prototype.connect = ori
            }
        })
    })

    describe('無效值: 取預設, 不拋錯', function() {

        it('伺服器 heartbeatMs: 0或1000～600000整數, 數字字串轉為數值; 其餘(含讀取拋錯)取30000', function() {
            for (let [v, want] of [[0, 0], [1000, 1000], [600000, 600000], ['0', 0], ['1000', 1000], ['5000', 5000], ['600000', 600000]]) {
                assert.strictEqual(SP({ heartbeatMs: v }).heartbeatMs, want, `${typeof v} ${v}`)
            }
            for (let v of [-1, 1, 999, 600001, 1.5, NaN, Infinity, '-1', '1', '999', '600001', '1.5', 'abc', '', null, {}, true]) {
                assert.strictEqual(SP({ heartbeatMs: v }).heartbeatMs, 30000, `${typeof v} ${v}`)
            }
            assert.strictEqual(SP(thrower('heartbeatMs')).heartbeatMs, 30000)
        })

        it('用戶端 reconnection: 只收布林', function() {
            assert.strictEqual(CP({ reconnection: false }).reconnection, false)
            for (let v of ['false', 0, 1, null, {}]) {
                assert.strictEqual(CP({ reconnection: v }).reconnection, true)
            }
        })

        it('用戶端 reconnectionAttempts: 非負整數(0可用)或Infinity, 數字字串轉為數值; 其餘(含讀取拋錯)取Infinity', function() {
            for (let [v, want] of [[0, 0], [3, 3], ['0', 0], ['3', 3], [Infinity, Infinity]]) {
                assert.strictEqual(CP({ reconnectionAttempts: v }).reconnectionAttempts, want, `${typeof v} ${v}`)
            }
            for (let v of [-1, 1.5, NaN, -Infinity, '-1', '1.5', 'x', '', null, {}, true]) {
                assert.strictEqual(CP({ reconnectionAttempts: v }).reconnectionAttempts, Infinity, `${typeof v} ${v}`)
            }
            assert.strictEqual(CP(thrower('reconnectionAttempts')).reconnectionAttempts, Infinity)
        })

        it('用戶端 reconnectionDelay ≥ 100、reconnectionDelayMax ≥ delay(上限2147483647)、randomizationFactor 0～1', function() {
            assert.strictEqual(CP({ reconnectionDelay: 100 }).reconnectionDelay, 100)
            for (let v of [99, 0, -5, 1.5, NaN, 2147483648]) {
                assert.strictEqual(CP({ reconnectionDelay: v }).reconnectionDelay, 1000, String(v))
            }
            assert.strictEqual(CP({ reconnectionDelay: 300, reconnectionDelayMax: 300 }).reconnectionDelayMax, 300)
            assert.strictEqual(CP({ reconnectionDelay: 300, reconnectionDelayMax: 299 }).reconnectionDelayMax, 5000)
            assert.strictEqual(CP({ reconnectionDelayMax: 2147483647 }).reconnectionDelayMax, 2147483647)
            assert.strictEqual(CP({ reconnectionDelayMax: 2147483648 }).reconnectionDelayMax, 5000)
            assert.strictEqual(CP({ randomizationFactor: 0 }).randomizationFactor, 0)
            assert.strictEqual(CP({ randomizationFactor: 1 }).randomizationFactor, 1)
            for (let v of [-0.1, 1.1, NaN, 'x', null]) {
                assert.strictEqual(CP({ randomizationFactor: v }).randomizationFactor, 0.5, String(v))
            }
            assert.strictEqual(CP({ randomizationFactor: '0.2' }).randomizationFactor, 0.2) //數字字串依wsemi getOptReader之數字規則接受(同port之數字字串)
        })

        it('核心之鍵(chunkBytes等)之無效值取預設, 兩端同值(轉接層不自定第二份)', function() {
            for (let v of [16383, 1048577, 1.5, 'x', null]) {
                assert.strictEqual(SP({ chunkBytes: v }).chunkBytes, 524288)
                assert.strictEqual(CP({ chunkBytes: v }).chunkBytes, 524288)
            }
            assert.strictEqual(SP({ chunkBytes: 16384 }).chunkBytes, 16384)
            assert.strictEqual(CP({ chunkBytes: 1048576 }).chunkBytes, 1048576)
        })
    })

    describe('每鍵只讀一次, 不改寫輸入opt', function() {

        function counted(keys, base = {}) {
            let n = {}
            let o = {}
            for (let k of keys) {
                n[k] = 0
                Object.defineProperty(o, k, {
                    enumerable: true,
                    get() {
                        n[k] += 1
                        return base[k]
                    },
                })
            }
            return { o, n }
        }

        it('伺服器: 全部鍵(含1.x已移除之鍵)各只讀一次', function() {
            let { o, n } = counted([...SERVER_KEYS, 'strSplitLength', 'maxPending', 'maxPayload'], { port: 0 })
            SP(o)
            for (let [k, c] of Object.entries(n)) {
                assert.strictEqual(c, 1, `${k} 讀取 ${c} 次`)
            }
        })

        it('用戶端: 全部鍵(含1.x已移除之鍵)各只讀一次', function() {
            let { o, n } = counted([...CLIENT_KEYS, 'strSplitLength', 'token', 'maxPending', 'maxPayload'])
            CP(o)
            for (let [k, c] of Object.entries(n)) {
                assert.strictEqual(c, 1, `${k} 讀取 ${c} 次`)
            }
        })

        it('已凍結之opt可用, 解析不改寫它(實例化兩端後鍵集與值不變)', async function() {
            let opt = Object.freeze({ port: 0, host: '127.0.0.1', chunkBytes: 16384, heartbeatMs: 0 })
            let before = JSON.stringify(opt)
            SP(opt)
            let wo = new WConverwsServer(opt)
            assert.strictEqual(await wo.ready, true)
            await wo.stop()
            assert.strictEqual(JSON.stringify(opt), before)
            let copt = Object.freeze({ url: 'ws://127.0.0.1:1', reconnection: false })
            let wc = new WConverwsClient(copt)
            await wc.close()
            assert.strictEqual(JSON.stringify(copt), JSON.stringify({ url: 'ws://127.0.0.1:1', reconnection: false }))
        })

        it('連線目標與已移除之鍵以外之鍵讀取拋錯者取預設(同核心之處置), 不使解析拋錯', function() {
            let ds = SP()
            let dc = CP()
            for (let k of ['heartbeatMs', 'chunkBytes', 'window']) {
                assert.strictEqual(SP(thrower(k))[k], ds[k], k)
            }
            for (let k of ['reconnection', 'reconnectionAttempts', 'reconnectionDelay', 'reconnectionDelayMax', 'randomizationFactor', 'timeout']) {
                assert.strictEqual(CP(thrower(k))[k], dc[k], k)
            }
        })
    })

    describe('debug: 無效值之警告不含值', function() {

        it('opt.debug為true時, 傳輸專屬鍵(兩端各鍵)無效者各警告一次, 訊息逐字為「必須為何種值、採用之預設」且不含給定之值', function() {
            //警告每個(標籤, 鍵)於同一行程只出一次, 故本案一次觸發全部傳輸專屬鍵並逐字比對(各鍵之說明與預設文字各為一個變異點)
            let secret = 'SECRET-zzz'
            getOptReader.resetWarned()
            let warns = withWarns(() => {
                SP({ debug: true, heartbeatMs: -7 })
                CP({ debug: true, reconnection: secret, reconnectionAttempts: secret, reconnectionDelay: -7, reconnectionDelayMax: secret, randomizationFactor: secret })
            })
            for (let w of warns) {
                assert.ok(!w.includes(secret), w)
                assert.ok(!w.includes('-7'), w)
            }
            let expected = [
                '[w-conver-ws server] invalid opt.heartbeatMs: must be an integer: 0 (disabled) or from 1000 to 600000, using default 30000',
                '[w-conver-ws client] invalid opt.reconnection: must be a boolean, using default true',
                '[w-conver-ws client] invalid opt.reconnectionAttempts: must be a non-negative integer or Infinity, using default Infinity',
                '[w-conver-ws client] invalid opt.reconnectionDelay: must be an integer from 100 to 2147483647, using default 1000',
                '[w-conver-ws client] invalid opt.reconnectionDelayMax: must be an integer from reconnectionDelay to 2147483647, using default 5000',
                '[w-conver-ws client] invalid opt.randomizationFactor: must be a number from 0 to 1, using default 0.5',
            ]
            assert.deepStrictEqual([...warns].sort(), [...expected].sort())
        })

        it('heartbeatMs為1～999(整數而在兩段有效範圍之間)者同樣警告一次, 訊息與其他無效值相同', function() {
            getOptReader.resetWarned()
            let warns = withWarns(() => {
                assert.strictEqual(SP({ debug: true, heartbeatMs: 999 }).heartbeatMs, 30000)
            })
            assert.deepStrictEqual(warns, ['[w-conver-ws server] invalid opt.heartbeatMs: must be an integer: 0 (disabled) or from 1000 to 600000, using default 30000'])
        })

        it('heartbeatMs之各種無效值於同一行程合計只警告一次(兩段有效範圍之間者與其他無效值共用)', function() {
            getOptReader.resetWarned()
            let warns = withWarns(() => {
                for (let v of [500, -1, 600001, 'abc', 999, 1.5]) {
                    assert.strictEqual(SP({ debug: true, heartbeatMs: v }).heartbeatMs, 30000)
                }
            })
            assert.strictEqual(warns.length, 1)
        })

        it('有效值(含數字字串、0、Infinity)不警告', function() {
            getOptReader.resetWarned()
            let warns = withWarns(() => {
                SP({ debug: true, port: '0', host: 'localhost', heartbeatMs: '5000' })
                SP({ debug: true, heartbeatMs: 0 })
                CP({ debug: true, url: 'ws://127.0.0.1:9', reconnectionAttempts: '3', reconnection: false })
                CP({ debug: true, reconnectionAttempts: Infinity })
            })
            assert.deepStrictEqual(warns, [])
        })

        it('未開debug者不警告', function() {
            getOptReader.resetWarned()
            let warns = withWarns(() => {
                SP({ heartbeatMs: 'x', prot: 1 })
                CP({ reconnection: 'x', reconnect: 1 })
            })
            assert.strictEqual(warns.length, 0)
        })

        it('拼錯(未宣告)之鍵: 兩端各警告一次, 只列鍵名不含值; 他端專屬之鍵同為未宣告', function() {
            getOptReader.resetWarned()
            let warns = withWarns(() => {
                SP({ debug: true, prot: 'SECRET-a', url: 'ws://x' })
                CP({ debug: true, reconnect: 'SECRET-b', port: 1 })
            })
            assert.deepStrictEqual(warns, [
                '[w-conver-ws server] invalid opt.prot: unknown option, ignored',
                '[w-conver-ws server] invalid opt.url: unknown option, ignored',
                '[w-conver-ws client] invalid opt.reconnect: unknown option, ignored',
                '[w-conver-ws client] invalid opt.port: unknown option, ignored',
            ])
        })

        it('全部可用之鍵(含核心所讀者)與值為undefined、null之已移除之鍵皆不被當成未宣告', function() {
            getOptReader.resetWarned()
            let all = (keys, v) => Object.fromEntries([...keys.filter((k) => k !== 'debug').map((k) => [k, v]), ['debug', true]])
            let warns = withWarns(() => {
                for (let v of [undefined, null]) {
                    SP(all([...SERVER_KEYS, 'strSplitLength', 'maxPending', 'maxPayload'], v))
                    CP(all([...CLIENT_KEYS, 'strSplitLength', 'token', 'maxPending', 'maxPayload'], v))
                }
            })
            assert.deepStrictEqual(warns, [])
        })
    })

    describe('verifyConn給了而非函數(核心處置, 轉接層不另判)', function() {

        it('解析結果標記verifyDenyAll且errs收一則訊息, 未給verifyConn者為放行', function() {
            let po = SP({ verifyConn: 'x' })
            assert.strictEqual(po.verifyDenyAll, true)
            assert.strictEqual(po.errs.length, 1)
            assert.strictEqual(SP({}).verifyDenyAll, false)
            assert.strictEqual(SP({ verifyConn: () => true }).verifyDenyAll, false)
        })
    })
})
