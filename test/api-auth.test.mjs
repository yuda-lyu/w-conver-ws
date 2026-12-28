import assert from 'assert'
import { inspect } from 'util'
import { startServer, newClient, openClient, waitConns, waitEvent, createTracker } from './tools/harness.mjs'
import { wireClient, startFake } from './tools/peer.mjs'
import { rawClient } from './tools/net.mjs'
import { ERR_CODES } from 'w-conver-core/src/WConvercr.mjs'


//身分驗證責任(規則帳本〈身分驗證責任〉): 套件只轉交驗證函數與其回傳, 不判讀身分; 握手與每則請求各驗一次, 嚴格等於true才放行.
describe('api-auth', function() {
    this.timeout(60000)

    let tr = createTracker()
    beforeEach(() => tr.begin())
    afterEach(async () => {
        await tr.end()
    })

    async function srv(opt) {
        let s = tr.server(await startServer(opt))
        assert.strictEqual(s.ok, true)
        return s
    }

    async function peerOf(s, o) {
        let p = await wireClient(s.port, o)
        tr.onEnd(() => p.terminate())
        return p
    }

    describe('握手之放行判定(嚴格等於true)', function() {

        let ALLOW = {
            'true': () => true,
            'async true': async () => true,
            'Promise resolve true': () => Promise.resolve(true),
        }
        let DENY = {
            'false': () => false,
            'undefined': () => undefined,
            'null': () => null,
            '1': () => 1,
            '字串true': () => 'true',
            '物件': () => ({}),
            '陣列[true]': () => [true],
            '拋錯': () => {
                throw new Error('verify boom')
            },
            'async拋錯': async () => {
                throw new Error('verify boom')
            },
            'reject': () => Promise.reject('no'),
            'async false': async () => false,
        }

        for (let [name, fn] of Object.entries(ALLOW)) {
            it(`${name}: 放行, 連線進入清單`, async function() {
                let s = await srv({ verifyConn: fn })
                let p = await peerOf(s)
                let h = await p.hello()
                assert.strictEqual(h.t, 'hello')
                await waitConns(s, (x) => x.length === 1)
                assert.strictEqual(p.isClosed(), false)
            })
        }

        for (let [name, fn] of Object.entries(DENY)) {
            it(`${name}: 拒絕, 以4002(permission denied)關閉, 不進清單, 伺服器存活`, async function() {
                let s = await srv({ verifyConn: fn })
                let p = await peerOf(s)
                p.sendControl({ t: 'hello', v: 2, chunkBytes: 524288, authorization: 'Bearer x' })
                let ci = await p.waitClose()
                assert.strictEqual(ci.code, 4002)
                assert.strictEqual(ci.reason, 'permission denied')
                assert.deepStrictEqual(s.conn.ids, [])
                for (let e of s.errors) {
                    assert.ok(Object.values(ERR_CODES).includes(e))
                }
                //伺服器照常: 新連線仍可處理(升級成功、被同樣判定)
                let p2 = await peerOf(s)
                p2.sendControl({ t: 'hello', v: 2, chunkBytes: 524288, authorization: 'Bearer y' })
                assert.strictEqual((await p2.waitClose()).code, 4002)
            })
        }

        for (let [name, v] of Object.entries({ '字串': 'x', '數字': 1, '物件': {}, 'true': true })) {
            it(`verifyConn給了非函數(${name}): 全部連線拒絕, 發error(invalid verifyConn: …)一次`, async function() {
                let s = await srv({ verifyConn: v })
                let p = await peerOf(s)
                p.sendControl({ t: 'hello', v: 2, chunkBytes: 524288, authorization: 'Bearer x' })
                let ci = await p.waitClose()
                assert.strictEqual(ci.code, 4002)
                assert.deepStrictEqual(s.errors.filter((e) => /^invalid verifyConn/.test(e)), ['invalid verifyConn: must be a function, all connections will be denied'])
            })
        }
    })

    describe('每則請求之驗證', function() {

        it('apiType: 握手為connect, execute請求為execute, 推送為push; 皆帶該次之authorization', async function() {
            let seen = []
            let s = await srv({
                verifyConn: (a) => {
                    seen.push({ apiType: a.apiType, authorization: a.authorization })
                    return true
                },
            })
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let n = 0
            let c = tr.client(await openClient(s.url, { getToken: () => `t${++n}` }))
            await c.wo.execute('f', 1)
            await c.wo.push('p')
            await c.wo.execute('g', 2)
            assert.deepStrictEqual(seen.map((x) => x.apiType), ['connect', 'execute', 'push', 'execute'])
            //getToken: 握手一次、其後每則請求各一次(token輪換即時生效)
            assert.deepStrictEqual(seen.map((x) => x.authorization), ['Bearer t1', 'Bearer t2', 'Bearer t3', 'Bearer t4'])
            assert.strictEqual(n, 4)
        })

        it('撤銷: 握手通過後verifyConn改回false, 其後之execute/push reject permission denied, 連線不被關閉', async function() {
            let allow = true
            let s = await srv({ verifyConn: () => allow })
            let handled = 0
            s.wo.on('execute', (func, input, pm) => {
                handled += 1
                pm.resolve('ok')
            })
            let c = tr.client(await openClient(s.url))
            assert.strictEqual(await c.wo.execute('f', 1), 'ok')
            allow = false
            assert.strictEqual(await c.wo.execute('f', 2).catch((e) => e), 'permission denied')
            assert.strictEqual(await c.wo.push('x').catch((e) => e), 'permission denied')
            assert.strictEqual(handled, 1, '被拒之請求不交給execute監聽者')
            allow = true
            assert.strictEqual(await c.wo.execute('f', 3), 'ok')
            assert.strictEqual(handled, 2)
        })

        it('verifyConn對execute請求拋錯: 該請求被拒(permission denied), 其後恢復正常, 伺服器存活', async function() {
            let boom = false
            let s = await srv({
                verifyConn: ({ apiType }) => {
                    if (boom && apiType === 'execute') {
                        throw new Error('x')
                    }
                    return true
                },
            })
            s.wo.on('execute', (func, input, pm) => pm.resolve('ok'))
            let c = tr.client(await openClient(s.url))
            boom = true
            assert.strictEqual(await c.wo.execute('f', 1).catch((e) => e), 'permission denied')
            boom = false
            assert.strictEqual(await c.wo.execute('f', 1), 'ok')
        })
    })

    describe('交給verifyConn之查詢與標頭', function() {

        it('verifyConn內改動query與headers(改值、增鍵、刪鍵)不影響同一連線其後各則請求之驗證所見', async function() {
            let seen = []
            let s = await srv({
                verifyConn: (x) => {
                    seen.push([x.apiType, { ...x.query }, x.headers.host, x.headers['x-a'], 'added' in x.headers])
                    x.query.role = 'changed'
                    x.headers.host = 'changed'
                    x.headers.added = '1'
                    delete x.headers['x-a']
                    return true
                },
            })
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let p = await peerOf(s, { path: '/?role=user&n=1', headers: { 'x-a': 'v' } })
            await p.hello()
            await p.call('f', 1)
            p.sendEnv({ t: 'push', mode: 'deliver', data: 1, authorization: '' })
            await p.until(() => seen.length === 3)
            let want = [{ role: 'user', n: '1' }, `127.0.0.1:${s.port}`, 'v', false]
            assert.deepStrictEqual(seen, [['connect', ...want], ['execute', ...want], ['push', ...want]])
        })
    })

    describe('權杖過長(握手之hello訊框逾控制訊框上限16384位元組)', function() {

        //hello訊框之位元組數: 種類1 + JSON; 長度由權杖之UTF-8位元組數決定
        let frameBytes = (token) => 1 + Buffer.byteLength(JSON.stringify({ t: 'hello', v: 2, chunkBytes: 524288, authorization: `Bearer ${token}` }))
        let fit = 'a'.repeat(16384 - frameBytes(''))

        it('恰為16384位元組者照常連線(伺服端收到完整之權杖)', async function() {
            assert.strictEqual(frameBytes(fit), 16384)
            let got = []
            let s = await srv({
                verifyConn: ({ authorization }) => {
                    got.push(authorization)
                    return true
                },
            })
            tr.client(await openClient(s.url, { getToken: () => fit }))
            assert.strictEqual(got.length, 1)
            assert.ok(got[0] === `Bearer ${fit}`)
        })

        for (let [name, token] of [['多1個字元', `${fit}a`], ['含非ASCII(字元數較少而位元組數逾限)', '中'.repeat(6000)]]) {
            it(`${name}: 同取權杖失敗——發error(getToken failed)恰一次並永久關閉, 等候中與其後之呼叫皆getToken failed, 不建立WebSocket、不重連; 診斷寫明原因與長度而不含權杖`, async function() {
                assert.ok(frameBytes(token) > 16384)
                let f = await startFake(() => {})
                tr.onEnd(() => f.close())
                let c = tr.client(newClient(f.url, { getToken: () => token, timeout: 3000 })) //逾時縮短: 未判定而一直重連者以timeout轉紅
                let calls = [c.wo.execute('f', 1), c.wo.push(1)].map((p) => p.then(() => 'resolved', (e) => e))
                assert.deepStrictEqual(await Promise.all(calls), ['getToken failed', 'getToken failed'])
                await assert.rejects(c.wo.execute('g', 1), (e) => e === 'getToken failed')
                assert.deepStrictEqual(c.errors, ['getToken failed'])
                assert.strictEqual(f.conns.length, 0)
                assert.deepStrictEqual(c.traces.evs.filter((e) => ['reconnect-schedule', 'ws-error', 'connect-timeout'].includes(e.type)), [])
                let hit = c.logs.filter((l) => l.label === 'getToken failed')
                assert.strictEqual(hit.length, 1)
                assert.deepStrictEqual({ ...hit[0].safe }, { code: 'message too large', count: frameBytes(token) })
                assert.strictEqual(hit[0].detail, `the hello frame with the authorization is ${frameBytes(token)} bytes, the limit is 16384`)
                assert.ok(!inspect(c.logs, { depth: 8, maxStringLength: Infinity }).includes(token.slice(0, 20)))
            })
        }

        it('重連時才取得過長之權杖者: 該次即永久關閉, 不再重連', async function() {
            let f = await startFake(() => {})
            tr.onEnd(() => f.close())
            let n = 0
            let c = tr.client(newClient(f.url, {
                getToken: () => {
                    n += 1
                    return n === 1 ? 'ok' : `${fit}a`
                },
            }))
            await waitEvent(c.wo, 'connOpen')
            let failed = waitEvent(c.wo, 'error', (m) => m === 'getToken failed')
            f.conns[0].terminate()
            await failed
            await assert.rejects(c.wo.execute('g', 1), (e) => e === 'getToken failed')
            assert.strictEqual(f.conns.length, 1)
            assert.strictEqual(c.traces.evs.filter((e) => e.type === 'reconnect-schedule').length, 1)
        })
    })

    describe('憑證之傳遞', function() {

        it('token不在URL與升級請求之標頭, 只在hello與各請求之authorization', async function() {
            let f = await startFake(() => {})
            tr.onEnd(() => f.close())
            let c = tr.client(newClient(f.url, { getToken: () => 'SECRET-TOKEN-123' }))
            let p = await f.waitConn(1)
            await waitEvent(c.wo, 'connOpen')
            let all = JSON.stringify({ url: p.req.url, headers: p.req.headers })
            assert.ok(!all.includes('SECRET-TOKEN-123'), '升級請求不含憑證')
            let hello = p.frames.find((x) => x.kind === 'control' && x.obj.t === 'hello')
            assert.strictEqual(hello.obj.authorization, 'Bearer SECRET-TOKEN-123')
        })

        it('tokenType可改; token為空字串或非字串時authorization為「型別 + 空格」(核心之組法, 轉接層不改)', async function() {
            let f = await startFake(() => {})
            tr.onEnd(() => f.close())
            let c1 = tr.client(newClient(f.url, { getToken: () => 'abc', tokenType: 'Token' }))
            let p1 = await f.waitConn(1)
            await waitEvent(c1.wo, 'connOpen')
            assert.strictEqual(p1.frames.find((x) => x.kind === 'control' && x.obj.t === 'hello').obj.authorization, 'Token abc')
            let c2 = tr.client(newClient(f.url, { getToken: () => '' }))
            let p2 = await f.waitConn(2)
            await waitEvent(c2.wo, 'connOpen')
            assert.strictEqual(p2.frames.find((x) => x.kind === 'control' && x.obj.t === 'hello').obj.authorization, 'Bearer ')
            let c3 = tr.client(newClient(f.url, { getToken: () => 12345 }))
            let p3 = await f.waitConn(3)
            await waitEvent(c3.wo, 'connOpen')
            assert.strictEqual(p3.frames.find((x) => x.kind === 'control' && x.obj.t === 'hello').obj.authorization, 'Bearer ')
        })
    })

    describe('握手期限', function() {

        it('hello超過16KiB: 視為控制框超長之違規, 不呼叫verifyConn', async function() {
            let calls = 0
            let s = await srv({
                verifyConn: () => {
                    calls += 1
                    return true
                }
            })
            let p = await peerOf(s)
            p.sendControl({ t: 'hello', v: 2, chunkBytes: 524288, authorization: 'a'.repeat(10000) }) //合法之大小
            await p.waitControl('hello')
            assert.strictEqual(calls, 1)
            let p2 = await peerOf(s)
            let big = new Uint8Array([3, ...Buffer.from(JSON.stringify({ t: 'hello', v: 2, chunkBytes: 524288, authorization: 'a'.repeat(20000) }))])
            p2.send(big)
            await s.traces.wait((e) => e.type === 'protocol-violation')
            assert.strictEqual(calls, 1, '超長之hello不進核心之驗證')
        })

        it('verifyConn超過ackTimeoutMs未回: 發hello-timeout並關閉該連線; 其後才回true者發verify-late, 不補進清單', async function() {
            let release = null
            let gate = new Promise((resolve) => {
                release = resolve
            })
            let s = await srv({ ackTimeoutMs: 1000, verifyConn: () => gate })
            let p = await peerOf(s)
            p.sendControl({ t: 'hello', v: 2, chunkBytes: 524288, authorization: 'Bearer x' })
            await s.traces.wait((e) => e.type === 'hello-timeout')
            await p.waitClose()
            release(true)
            await s.traces.wait((e) => e.type === 'verify-late')
            assert.deepStrictEqual(s.conn.ids, [])
        })

        it('20條只升級不hello之連線: ackTimeoutMs後全部被關閉(20個hello-timeout)', async function() {
            let s = await srv({ ackTimeoutMs: 1000 })
            let rcs = []
            for (let i = 0; i < 20; i++) {
                let rc = await rawClient(s.port)
                tr.onEnd(() => rc.destroy())
                rcs.push(rc)
            }
            await Promise.all(rcs.map((rc) => rc.waitClose(8000)))
            assert.strictEqual(s.traces.evs.filter((e) => e.type === 'hello-timeout').length, 20)
            assert.ok(rcs.every((rc) => rc.isClosed() || rc.closeCode !== null))
        })
    })
})
