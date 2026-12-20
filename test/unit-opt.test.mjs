import assert from 'assert'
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

        it('opt為undefined、null、陣列、字串、數字時同為預設(不拋錯)', function() {
            for (let v of [undefined, null, [], 'x', 5, true]) {
                assert.strictEqual(SP(v).port, 8080)
                assert.strictEqual(CP(v).url, 'ws://localhost:8080')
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

        it('伺服器 port: 非0～65535整數者取8080; 數字字串與0可用', function() {
            for (let v of [-1, 65536, 1.5, NaN, Infinity, 'abc', '', '1.5', {}, [], true]) {
                assert.strictEqual(SP({ port: v }).port, 8080, String(v))
            }
            assert.strictEqual(SP({ port: 0 }).port, 0)
            assert.strictEqual(SP({ port: 65535 }).port, 65535)
            assert.strictEqual(SP({ port: '8123' }).port, 8123)
        })

        it('伺服器 host: 非空字串才用', function() {
            assert.strictEqual(SP({ host: '0.0.0.0' }).host, '0.0.0.0')
            for (let v of ['', 5, null, {}, true]) {
                assert.strictEqual(SP({ host: v }).host, '127.0.0.1')
            }
        })

        it('伺服器 heartbeatMs: 0或1000～600000整數; 其餘取30000', function() {
            assert.strictEqual(SP({ heartbeatMs: 0 }).heartbeatMs, 0)
            assert.strictEqual(SP({ heartbeatMs: 1000 }).heartbeatMs, 1000)
            assert.strictEqual(SP({ heartbeatMs: 600000 }).heartbeatMs, 600000)
            for (let v of [-1, 1, 999, 600001, 1.5, NaN, Infinity, '2000', null, {}]) {
                assert.strictEqual(SP({ heartbeatMs: v }).heartbeatMs, 30000, String(v))
            }
        })

        it('用戶端 url: 須為ws:/wss:絕對網址; http:、相對、空、非字串取預設', function() {
            assert.strictEqual(CP({ url: 'wss://example.com/x?y=1' }).url, 'wss://example.com/x?y=1')
            assert.strictEqual(CP({ url: 'ws://127.0.0.1:9' }).url, 'ws://127.0.0.1:9')
            for (let v of ['http://x', 'https://x', '/x', 'x', '', 5, null, {}, 'ftp://x']) {
                assert.strictEqual(CP({ url: v }).url, 'ws://localhost:8080', String(v))
            }
        })

        it('用戶端 url: 含片段(#)者取預設(ws規範之網址不得帶片段, 底層會拒), 含?之查詢字串不受影響', function() {
            for (let v of ['ws://localhost:8080/#demo', 'ws://127.0.0.1:9/x?y=1#z', 'wss://example.com#']) {
                assert.strictEqual(CP({ url: v }).url, 'ws://localhost:8080', v)
            }
            assert.strictEqual(CP({ url: 'ws://127.0.0.1:9/x?y=1&z=%23' }).url, 'ws://127.0.0.1:9/x?y=1&z=%23')
        })

        it('用戶端 reconnection: 只收布林', function() {
            assert.strictEqual(CP({ reconnection: false }).reconnection, false)
            for (let v of ['false', 0, 1, null, {}]) {
                assert.strictEqual(CP({ reconnection: v }).reconnection, true)
            }
        })

        it('用戶端 reconnectionAttempts: 非負整數或Infinity; 0可用', function() {
            assert.strictEqual(CP({ reconnectionAttempts: 0 }).reconnectionAttempts, 0)
            assert.strictEqual(CP({ reconnectionAttempts: 3 }).reconnectionAttempts, 3)
            for (let v of [-1, 1.5, NaN, '3', null, {}]) {
                assert.strictEqual(CP({ reconnectionAttempts: v }).reconnectionAttempts, Infinity, String(v))
            }
        })

        it('用戶端 reconnectionDelay ≥ 100、reconnectionDelayMax ≥ delay(上限2147483647)、randomizationFactor 0～1', function() {
            assert.strictEqual(CP({ reconnectionDelay: 100 }).reconnectionDelay, 100)
            for (let v of [99, 0, -5, 1.5, NaN, 2147483648]) {
                assert.strictEqual(CP({ reconnectionDelay: v }).reconnectionDelay, 1000, String(v))
            }
            assert.strictEqual(CP({ reconnectionDelay: 300, reconnectionDelayMax: 300 }).reconnectionDelayMax, 300)
            assert.strictEqual(CP({ reconnectionDelay: 300, reconnectionDelayMax: 299 }).reconnectionDelayMax, 5000)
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

        it('讀取即拋錯之opt(getter拋錯)不使解析崩潰於轉接層之外(同核心之處置: 取預設)', function() {
            let o = {}
            Object.defineProperty(o, 'port', {
                enumerable: true,
                get() {
                    throw new Error('boom')
                }
            })
            Object.defineProperty(o, 'url', {
                enumerable: true,
                get() {
                    throw new Error('boom')
                }
            })
            assert.strictEqual(SP(o).port, 8080)
            assert.strictEqual(CP(o).url, 'ws://localhost:8080')
        })
    })

    describe('debug: 無效值之警告不含值', function() {

        it('opt.debug為true時, 傳輸專屬鍵(兩端各鍵)無效者各警告一次, 訊息逐字為「必須為何種值、採用之預設」且不含給定之值', function() {
            //警告每個(標籤, 鍵)於同一行程只出一次, 故本案一次觸發全部傳輸專屬鍵並逐字比對(各鍵之說明與預設文字各為一個變異點)
            let secret = 'SECRET-zzz'
            let warns = withWarns(() => {
                SP({ debug: true, port: secret, host: 5, heartbeatMs: -7 })
                CP({ debug: true, url: secret, reconnection: secret, reconnectionAttempts: secret, reconnectionDelay: -7, reconnectionDelayMax: secret, randomizationFactor: secret })
            })
            for (let w of warns) {
                assert.ok(!w.includes(secret), w)
                assert.ok(!w.includes('-7'), w)
            }
            let expected = [
                '[w-conver-ws server] invalid opt.port: must be an integer from 0 to 65535, using default 8080',
                `[w-conver-ws server] invalid opt.host: must be a non-empty string, using default '127.0.0.1'`,
                '[w-conver-ws server] invalid opt.heartbeatMs: must be an integer: 0 (disabled) or from 1000 to 600000, using default 30000',
                `[w-conver-ws client] invalid opt.url: must be a ws: or wss: URL string, using default 'ws://localhost:8080'`,
                '[w-conver-ws client] invalid opt.reconnection: must be a boolean, using default true',
                '[w-conver-ws client] invalid opt.reconnectionAttempts: must be a non-negative integer or Infinity, using default Infinity',
                '[w-conver-ws client] invalid opt.reconnectionDelay: must be an integer from 100 to 2147483647, using default 1000',
                '[w-conver-ws client] invalid opt.reconnectionDelayMax: must be an integer from reconnectionDelay to 2147483647, using default 5000',
                '[w-conver-ws client] invalid opt.randomizationFactor: must be a number from 0 to 1, using default 0.5',
            ]
            for (let e of expected) {
                assert.ok(warns.includes(e), `缺警告: ${e}\n實得:\n${warns.join('\n')}`)
            }
        })

        it('未開debug者不警告', function() {
            let warns = withWarns(() => {
                SP({ port: 'x' })
                CP({ url: 'x' })
            })
            assert.strictEqual(warns.length, 0)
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
