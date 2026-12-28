import assert from 'assert'
import { startServer, newClient, openClient, waitEvent, createTracker } from './tools/harness.mjs'
import { getFreePort } from './tools/net.mjs'
import { ERR_CODES } from 'w-conver-core/src/WConvercr.mjs'


//失敗通道(核心之固定詞彙, 轉接層不另作轉換; 規則帳本〈失敗通道〉): 無監聽者、監聽者失敗、不可序列化、中止、進度回調失敗、名額、未掛error監聽時存活.
describe('api-failure', function() {
    this.timeout(60000)

    let tr = createTracker()
    beforeEach(() => tr.begin())
    afterEach(async () => {
        await tr.end()
    })

    async function pair(sopt, copt) {
        let s = tr.server(await startServer(sopt))
        let c = tr.client(await openClient(s.url, copt))
        return { s, c }
    }

    it('伺服器無execute監聽者: reject no handler', async function() {
        let { c } = await pair()
        await assert.rejects(c.wo.execute('f', 1), (e) => e === 'no handler')
    })

    it('全部execute監聽者皆同步拋錯而pm未落定: reject handler error, 伺服器發error(listener threw), 連線與其後之呼叫不受影響', async function() {
        let { s, c } = await pair()
        let n = 0
        s.wo.on('execute', () => {
            n += 1
            throw new Error('boom')
        })
        await assert.rejects(c.wo.execute('f', 1), (e) => e === 'handler error')
        assert.ok(s.errors.includes('listener threw'))
        assert.strictEqual(n, 1)
        s.wo.removeAllListeners('execute')
        s.wo.on('execute', (func, input, pm) => pm.resolve('ok'))
        assert.strictEqual(await c.wo.execute('g', 1), 'ok')
    })

    it('execute監聽者為async函數而reject: reject handler error', async function() {
        let { s, c } = await pair()
        s.wo.on('execute', async () => {
            throw new Error('async boom')
        })
        await assert.rejects(c.wo.execute('f', 1), (e) => e === 'handler error')
    })

    it('一個監聽者拋錯、另一個以pm.resolve落定: 以落定者為準', async function() {
        let { s, c } = await pair()
        let n = 0
        s.wo.on('execute', () => {
            n += 1
            throw new Error('x')
        })
        s.wo.on('execute', (func, input, pm) => pm.resolve('fine'))
        assert.strictEqual(await c.wo.execute('f', 1), 'fine')
        assert.strictEqual(n, 1, '會拋錯之監聽者確實被呼叫')
        assert.deepStrictEqual(s.errors, ['listener threw'])
    })

    it('pm多次落定: 以第一次為準(其後之resolve、reject皆被忽略)', async function() {
        let { s, c } = await pair()
        s.wo.on('execute', (func, input, pm) => {
            pm.resolve('first')
            pm.resolve('second')
            pm.reject('third')
        })
        assert.strictEqual(await c.wo.execute('f', 1), 'first')
        s.wo.removeAllListeners('execute')
        s.wo.on('execute', (func, input, pm) => {
            pm.reject('r1')
            pm.resolve('r2')
        })
        await assert.rejects(c.wo.execute('f', 1), (e) => e === 'r1')
    })

    it('pm.reject之值: 字串、數字、物件原樣傳回; Error轉為字串; 不可序列化者為handler error', async function() {
        let { s, c } = await pair()
        s.wo.on('execute', (func, input, pm) => {
            if (func === 'str') {
                pm.reject('unknown func')
            }
            else if (func === 'num') {
                pm.reject(404)
            }
            else if (func === 'obj') {
                pm.reject({ code: 1, msg: 'x' })
            }
            else if (func === 'err') {
                pm.reject(new Error('bad input'))
            }
            else if (func === 'big') {
                pm.reject(10n)
            }
        })
        await assert.rejects(c.wo.execute('str', 1), (e) => e === 'unknown func')
        await assert.rejects(c.wo.execute('num', 1), (e) => e === 404)
        await assert.rejects(c.wo.execute('obj', 1), (e) => JSON.stringify(e) === JSON.stringify({ code: 1, msg: 'x' }))
        await assert.rejects(c.wo.execute('err', 1), (e) => typeof e === 'string' && e.includes('bad input'))
        await assert.rejects(c.wo.execute('big', 1), (e) => e === 'handler error')
    })

    it('不可序列化之輸入(BigInt、循環參照): execute與push皆reject invalid input, 連線不受影響', async function() {
        let { s, c } = await pair()
        s.wo.on('execute', (func, input, pm) => pm.resolve(input))
        let circ = {}
        circ.self = circ
        for (let v of [10n, circ, { a: [1n] }]) {
            await assert.rejects(c.wo.execute('f', v), (e) => e === 'invalid input: must be serializable')
            await assert.rejects(c.wo.push(v), (e) => e === 'invalid input: must be serializable')
        }
        assert.strictEqual(await c.wo.execute('f', 'ok'), 'ok')
    })

    it('資料於呼叫當下即編碼: execute、push(已連線與連線前)、pushAll、pushTo、pm.resolve返回後改動原物件, 對端收到者仍為呼叫當下之內容', async function() {
        let s = tr.server(await startServer())
        let gots = []
        s.wo.on('execute', (func, input, pm) => {
            let out = { back: input.n }
            pm.resolve(out)
            out.back = 'changed'
        })
        s.wo.on('clientPush', (data) => gots.push(data.n))
        let c = tr.client(newClient(s.url))
        let sent = [1, 2, 3, 4, 5, 6].map((n) => ({ n }))
        let offline = [c.wo.execute('f', sent[0]), c.wo.push(sent[1])] //連線前: 排隊
        sent[0].n = sent[1].n = 'changed'
        assert.deepStrictEqual(await Promise.all(offline), [{ back: 1 }, undefined])
        let online = [c.wo.execute('f', sent[2]), c.wo.push(sent[3])]
        sent[2].n = sent[3].n = 'changed'
        assert.deepStrictEqual(await Promise.all(online), [{ back: 3 }, undefined])
        assert.deepStrictEqual(gots, [2, 4])
        let pushed = []
        c.wo.on('serverPush', (data) => pushed.push(data.n))
        let [id] = s.conn.ids
        let ps = [s.wo.pushAll(sent[4]), s.wo.pushTo(id, sent[5])]
        sent[4].n = sent[5].n = 'changed'
        await Promise.all(ps)
        assert.deepStrictEqual(pushed, [5, 6])
    })

    it('不可序列化之輸入於連線前(排隊中)亦於呼叫當下即拒收, 不待連線', async function() {
        let port = await getFreePort() //無人監聽
        let c = tr.client(newClient(`ws://127.0.0.1:${port}`, { reconnectionDelay: 60000, reconnectionDelayMax: 60000 }))
        let circ = {}
        circ.a = circ
        for (let fn of [() => c.wo.execute('f', circ), () => c.wo.push(circ), () => c.wo.execute('f', 1n)]) {
            let r = 'pending'
            fn().catch((e) => {
                r = e
            })
            await null
            await null
            assert.strictEqual(r, 'invalid input: must be serializable')
        }
    })

    it('不可序列化之輸出(BigInt): 用戶端reject invalid output, 連線與伺服器不受影響', async function() {
        let { s, c } = await pair()
        s.wo.on('execute', (func, input, pm) => {
            if (func === 'bigint') {
                pm.resolve(10n)
            }
            else {
                pm.resolve(input)
            }
        })
        await assert.rejects(c.wo.execute('bigint', 1), (e) => e === 'invalid output: must be serializable')
        assert.strictEqual(await c.wo.execute('echo', 2), 2)
    })

    it('不可序列化之推送(pushAll/pushTo): reject invalid output, 對端不收到任何片', async function() {
        let { s, c } = await pair()
        let got = []
        c.wo.on('serverPush', (d) => got.push(d))
        let [id] = s.conn.ids.length > 0 ? s.conn.ids : (await waitEvent(s.wo, 'connChange', (x) => x.length === 1))[0]
        await assert.rejects(s.wo.pushAll(10n), (e) => e === 'invalid output: must be serializable')
        await assert.rejects(s.wo.pushTo(id, 10n), (e) => e === 'invalid output: must be serializable')
        await s.wo.pushAll('real')
        assert.deepStrictEqual(got, ['real'])
    })

    it('func無效(空字串、非字串): reject invalid func, 不送出', async function() {
        let { s, c } = await pair()
        let n = 0
        s.wo.on('execute', (func, input, pm) => {
            n += 1
            pm.resolve(1)
        })
        for (let f of ['', 5, null, undefined, {}]) {
            await assert.rejects(c.wo.execute(f, 1), (e) => e === 'invalid func: must be a non-empty string')
        }
        assert.strictEqual(n, 0)
    })

    it('signal中止: reject該signal.reason; 已中止之signal立即reject; 無效signal reject invalid opt.signal', async function() {
        let { s, c } = await pair()
        let pms = []
        s.wo.on('execute', (func, input, pm) => pms.push(pm))
        let ac = new AbortController()
        let got = waitEvent(s.wo, 'execute') //先於execute註冊: 伺服端收到請求之事件不會漏接
        let p = c.wo.execute('f', 1, undefined, { signal: ac.signal })
        let reason = new Error('user cancelled')
        await got
        ac.abort(reason)
        await assert.rejects(p, (e) => e === reason)
        let ac2 = new AbortController()
        ac2.abort('early')
        await assert.rejects(c.wo.execute('f', 1, undefined, { signal: ac2.signal }), (e) => e === 'early')
        await assert.rejects(c.wo.execute('f', 1, undefined, { signal: 'not-a-signal' }), (e) => e === 'invalid opt.signal: must be an AbortSignal')
    })

    it('cbProgress拋錯: 不影響呼叫之結果', async function() {
        let { s, c } = await pair({ chunkBytes: 16384 }, { chunkBytes: 16384 })
        s.wo.on('execute', (func, input, pm) => pm.resolve(input.length))
        let calls = 0
        let r = await c.wo.execute('f', 'a'.repeat(100000), () => {
            calls += 1
            throw new Error('cb boom')
        })
        assert.strictEqual(r, 100000)
        assert.ok(calls >= 1)
    })

    it('未掛error監聽者時兩端存活: 伺服器收到畸形框與用戶端收到協定錯誤皆不使行程結束', async function() {
        let s = tr.server(await startServer())
        let c = tr.client(newClient(s.url))
        c.wo.removeAllListeners('error')
        s.wo.removeAllListeners('error')
        await waitEvent(c.wo, 'connOpen')
        let { wireClient, startFake } = await import('./tools/peer.mjs')
        let p = await wireClient(s.port)
        tr.onEnd(() => p.terminate())
        for (let i = 0; i < 3; i++) {
            p.sendText('x')
        }
        let ci = await p.waitClose()
        assert.strictEqual(ci.code, 4003)
        assert.ok(s.logs.some((l) => l.label === 'protocol error'), '伺服端確實走到發error之處')
        assert.strictEqual(await c.wo.execute('f', 1).catch((e) => e), 'no handler')
        //用戶端: 對端以4003關閉
        let f = await startFake(() => {})
        tr.onEnd(() => f.close())
        let c2 = tr.client(newClient(f.url))
        c2.wo.removeAllListeners('error')
        await waitEvent(c2.wo, 'connOpen')
        let closed = waitEvent(c2.wo, 'connClose')
        f.conns[0].close(4003, 'protocol error')
        await closed
        assert.ok(c2.logs.some((l) => l.label === 'protocol error'), '用戶端確實走到發error之處')
        assert.strictEqual(await c2.wo.execute('f', 1).catch((e) => e), 'protocol error')
    })

    it('名額: maxInflightPerConn為2時, 兩個執行中之請求之後第3個reject too many pending, 其餘照常; 釋放後可再呼叫', async function() {
        let { s, c } = await pair({ maxInflightPerConn: 2 })
        let pms = []
        s.wo.on('execute', (func, input, pm) => {
            if (func === 'hold') {
                pms.push(pm)
            }
            else {
                pm.resolve(input)
            }
        })
        let a = c.wo.execute('hold', 1)
        let b = c.wo.execute('hold', 2)
        await waitUntil(() => pms.length === 2)
        await assert.rejects(c.wo.execute('hold', 3), (e) => e === 'too many pending')
        assert.ok(s.traces.evs.some((e) => e.type === 'over-budget' && e.scope === 'inflight'))
        pms[0].resolve('a')
        pms[1].resolve('b')
        assert.deepStrictEqual([await a, await b], ['a', 'b'])
        //名額於回覆之全部片段獲ack才釋放, 用戶端resolve與其ack送達伺服器之先後無保證(§1.9):
        //以有上限之重試等待釋放(每次被拒皆為over-budget事件), 釋放後須成功且之後不再被拒
        let out = null
        for (let i = 0; i < 500 && out === null; i++) {
            out = await c.wo.execute('echo', 'again').catch((e) => {
                assert.strictEqual(e, 'too many pending')
                return null
            })
        }
        assert.strictEqual(out, 'again')
        assert.strictEqual(await c.wo.execute('echo', 'again2'), 'again2')
    })

    it('error事件之值皆為核心之固定詞彙(ERR_CODES), 不含遠端資料', async function() {
        let { s, c } = await pair()
        let { wireClient } = await import('./tools/peer.mjs')
        let p = await wireClient(s.port)
        tr.onEnd(() => p.terminate())
        for (let i = 0; i < 3; i++) {
            p.sendText('SECRET-REMOTE-DATA')
        }
        await p.waitClose()
        s.wo.on('execute', () => {
            throw new Error('SECRET-LISTENER-DETAIL')
        })
        await c.wo.execute('f', 'SECRET-INPUT').catch(() => {})
        let vocab = new Set(Object.values(ERR_CODES))
        for (let e of [...s.errors, ...c.errors]) {
            assert.ok(vocab.has(e), `error事件值 ${e} 不在固定詞彙`)
            assert.ok(!/SECRET/.test(e))
        }
        assert.ok(s.errors.length >= 2)
    })

    //waitUntil, 以輪詢等條件(防懸置上限用真實計時器)
    async function waitUntil(fn, ms = 10000) {
        let t0 = Date.now()
        while (!fn()) {
            if (Date.now() - t0 > ms) {
                throw new Error('waitUntil timeout')
            }
            await new Promise((resolve) => setImmediate(resolve))
        }
    }
})
