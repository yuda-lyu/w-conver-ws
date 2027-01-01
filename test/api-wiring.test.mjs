import assert from 'assert'
import net from 'net'
import { startServer, newClient, openClient, waitEvent, waitConns, createTracker } from './tools/harness.mjs'
import { wireClient, startFake } from './tools/peer.mjs'


//轉接層與核心之接線(規則帳本〈核心與傳輸之界線〉T1～T3): 傳輸事件 → 核心入口(T1)、核心 → 傳輸函數(T2)、框守門與核心共用同一違規計數(T3).
//每一個接線點至少一案走真實ws(伺服端以原始ws對端驅動, 用戶端以假伺服器驅動), 不以替身取代傳輸.
describe('api-wiring', function() {
    this.timeout(60000)

    let tr = createTracker()
    beforeEach(() => tr.begin())
    afterEach(async () => {
        await tr.end()
    })

    //srv, 起伺服器(自動收尾)
    async function srv(opt) {
        let s = tr.server(await startServer(opt))
        assert.strictEqual(s.ok, true)
        return s
    }

    //peerOf, 原始ws對端(收尾時中斷)
    async function peerOf(s, o) {
        let p = await wireClient(s.port, o)
        tr.onEnd(() => p.terminate())
        return p
    }

    //fake, 假伺服器(自動收尾)
    async function fake(onConn = () => {}, opt = {}) {
        let f = await startFake(onConn, opt)
        tr.onEnd(() => f.close())
        return f
    }

    //cli, 起客戶端(自動收尾)
    function cli(url, opt) {
        return tr.client(newClient(url, opt))
    }

    //since, 自標記起之觀察事件
    let since = (box, mark, type) => box.evs.slice(mark).filter((e) => e.type === type)

    //BAD, 六種「無法解成合法框」之來源(各自走 h.onViolation / cs.onViolation)
    let BAD = {
        '文字框': (p) => p.sendText('hello'),
        '空框': (p) => p.send(new Uint8Array(0)),
        '未知種類': (p) => p.send(new Uint8Array([9, 9, 9])),
        '截斷之資料片標頭': (p) => p.send(new Uint8Array([1, 0, 0])),
        '畸形控制框(非JSON)': (p) => p.send(new Uint8Array([3, ...Buffer.from('{bad')])),
        '超長控制框(16385位元組)': (p) => p.send(new Uint8Array([3, ...Buffer.from(JSON.stringify({ t: 'x', p: 'y'.repeat(16400) }))])),
        '未知t之控制框': (p) => p.sendControl({ t: 'nope' }),
        '格式不合之ack(ok為2)': (p) => p.send(new Uint8Array([2, 0, 0, 0, 1, 2, 0])),
    }

    describe('伺服端: 傳輸事件 → 核心入口(T1)', function() {

        it('升級請求 → attach, hello → checkConn: verifyConn收到{apiType:connect, authorization, query, headers, address}, 通過才有連線', async function() {
            let seen = []
            let s = await srv({
                verifyConn: (a) => {
                    seen.push(a); return true
                }
            })
            let p = await peerOf(s, { path: '/room?x=1&y=%E4%B8%AD', headers: { 'origin': 'http://page.example', 'x-test': 'v1' } })
            assert.strictEqual(seen.length, 0, '升級完成不等於已驗證')
            await p.hello({ authorization: 'Bearer abc' })
            assert.strictEqual(seen.length, 1)
            assert.strictEqual(seen[0].apiType, 'connect')
            assert.strictEqual(seen[0].authorization, 'Bearer abc')
            assert.deepStrictEqual(seen[0].query, { x: '1', y: '中' })
            assert.strictEqual(seen[0].headers.origin, 'http://page.example')
            assert.strictEqual(seen[0].headers['x-test'], 'v1')
            assert.match(seen[0].address, /127\.0\.0\.1$/)
            let ids = await waitConns(s, (x) => x.length === 1)
            assert.strictEqual(ids.length, 1)
        })

        it('hello → onHello: 通過即回伺服端hello({t, v:2, chunkBytes, maxMessageBytes, heartbeatMs})並發connChange(id)', async function() {
            let s = await srv({ chunkBytes: 65536, maxMessageBytes: 1000000, heartbeatMs: 5000 })
            let p = await peerOf(s)
            let hello = await p.hello()
            assert.deepStrictEqual(hello, { t: 'hello', v: 2, chunkBytes: 65536, maxMessageBytes: 1000000, heartbeatMs: 5000 })
            let ids = await waitConns(s, (x) => x.length === 1)
            assert.strictEqual(typeof ids[0], 'string')
            assert.ok(ids[0].length > 0)
        })

        it('資料片 → onChunk, 核心sendChunk → 資料片: 4片請求逐片回ack(序號對應), 4片回覆逐片帶新序號, 對端ack後訊息完整', async function() {
            let s = await srv()
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let p = await peerOf(s)
            await p.hello({ chunkBytes: 16384 })
            let input = 'a'.repeat(50000)
            let r = await p.call('echo', input, { chunkBytes: 16384 })
            assert.deepStrictEqual(r.output, input)
            assert.strictEqual(r.state, 'success')
            //請求: 4片, 伺服端回4個ok之ack(序號為對端所給)
            let n = p.acks.length
            assert.ok(n >= 4)
            assert.ok(p.acks.every((a) => a.ok === true))
            assert.deepStrictEqual(p.acks.map((a) => a.ackId), [1, 2, 3, 4].slice(0, n))
            //回覆: 非末片恆為16384(兩端取較小者), 序號遞增、total一致、各片之ackId互異
            let chunks = p.frames.filter((f) => f.kind === 'chunk')
            assert.ok(chunks.length >= 3 && chunks.length <= 4, `回覆片數 ${chunks.length}`)
            assert.deepStrictEqual(chunks.map((c) => c.meta.seq), chunks.map((c, i) => i))
            assert.ok(chunks.every((c) => c.meta.total === chunks.length && c.meta.id === chunks[0].meta.id))
            assert.ok(chunks.slice(0, -1).every((c) => c.bytes.length === 16384))
            assert.strictEqual(new Set(chunks.map((c) => c.ackId)).size, chunks.length)
        })

        it('ws關閉 → onClose: 連線自connChange移除, 該連線之在途回覆被丟棄(reply-dropped)', async function() {
            let s = await srv()
            let release = null
            s.wo.on('execute', (func, input, pm) => {
                release = () => pm.resolve('late')
            })
            let p = await peerOf(s)
            await p.hello()
            await waitConns(s, (x) => x.length === 1)
            p.sendEnv({ t: 'req', func: 'slow', input: 1, authorization: 'Bearer x' })
            await p.until(() => p.acks.length === 1)
            await p.until(() => release !== null)
            p.close(1000, 'bye')
            await waitConns(s, (x) => x.length === 0)
            release()
            let ev = await s.traces.wait((e) => e.type === 'reply-dropped')
            assert.strictEqual(typeof ev.id, 'string')
        })

        it('核心sendChunk(推送) → 資料片: pushTo/pushAll經真實ws送出, 對端ack後resolve; 封套t為push, mode為deliver/broadcast', async function() {
            let s = await srv()
            let p = await peerOf(s)
            await p.hello()
            let [id] = await waitConns(s, (x) => x.length === 1)
            let r1 = await s.wo.pushTo(id, { a: 1 })
            assert.strictEqual(r1, undefined)
            let e1 = p.envs.find((e) => e.t === 'push' && e.mode === 'deliver')
            assert.deepStrictEqual(e1.data, { a: 1 })
            let r2 = await s.wo.pushAll('all')
            assert.deepStrictEqual(r2, { total: 1, ok: 1, failed: 0 })
            let e2 = p.envs.find((e) => e.t === 'push' && e.mode === 'broadcast')
            assert.strictEqual(e2.data, 'all')
            assert.notStrictEqual(e1.id, e2.id)
        })

        it('push封套 → clientPush: 對端送push封套, 伺服器先發clientPush(ctx含mode)再回ack', async function() {
            let s = await srv()
            let got = []
            s.wo.on('clientPush', (data, ctx) => got.push({ data, ctx }))
            let p = await peerOf(s)
            await p.hello()
            p.sendEnv({ t: 'push', mode: 'broadcast', data: { k: 1 }, authorization: 'Bearer x' })
            await p.until(() => p.acks.length === 1)
            assert.strictEqual(p.acks[0].ok, true)
            assert.strictEqual(got.length, 1)
            assert.deepStrictEqual(got[0].data, { k: 1 })
            assert.strictEqual(got[0].ctx.mode, 'broadcast')
            assert.strictEqual(typeof got[0].ctx.clientId, 'string')
        })

        it('stop → stopSessions + 以關閉碼4001關閉: trace含stop, 對端收到(4001, disconnected by server)', async function() {
            let s = await srv()
            let p = await peerOf(s)
            await p.hello()
            await waitConns(s, (x) => x.length === 1)
            await s.wo.stop()
            let ci = await p.waitClose()
            assert.strictEqual(ci.code, 4001)
            assert.strictEqual(ci.reason, 'disconnected by server')
            assert.ok(s.traces.evs.some((e) => e.type === 'stop'))
        })

        it('心跳: hello含heartbeatMs; 對通過握手之連線送控制框ping與ws ping(供瀏覽器端偵測)', async function() {
            let s = await srv({ heartbeatMs: 1000 })
            let p = await peerOf(s)
            let gotPing = new Promise((resolve) => p.ws.once('ping', resolve))
            let hello = await p.hello()
            assert.strictEqual(hello.heartbeatMs, 1000)
            await p.waitControl('ping')
            await gotPing
            let tk = await s.traces.wait((e) => e.type === 'heartbeat-tick')
            assert.ok(tk.count >= 1)
        })

        it('心跳逾時: 對端不回pong且無任何來訊, 連續兩個間隔後被異常中斷(trace heartbeat-timeout, 對端見1006)', async function() {
            let s = await srv({ heartbeatMs: 1000 })
            let p = await peerOf(s, { autoPong: false })
            await p.hello()
            await s.traces.wait((e) => e.type === 'heartbeat-timeout')
            let ci = await p.waitClose()
            assert.strictEqual(ci.code, 1006)
            await waitConns(s, (x) => x.length === 0)
        })

        it('心跳: 對端只送ws ping(不回pong、不送其他訊框)亦視為存活, 不判逾時(RFC 6455之ping為來訊; README「任何訊框或pong」)', async function() {
            let s = await srv({ heartbeatMs: 1000 })
            let p = await peerOf(s, { autoPong: false })
            await p.hello()
            for (let i = 0; i < 4 && !p.isClosed(); i++) {
                let mark = s.traces.evs.length
                await s.traces.wait((e) => e.type === 'heartbeat-tick' && s.traces.evs.indexOf(e) >= mark)
                let pong = new Promise((resolve) => {
                    p.ws.once('pong', resolve)
                    p.ws.once('close', resolve)
                })
                if (p.ws.readyState === 1) {
                    p.ws.ping()
                    await pong //伺服端已收到本次ping(自動回pong)
                }
            }
            assert.ok(!s.traces.evs.some((e) => e.type === 'heartbeat-timeout'))
            assert.strictEqual(p.isClosed(), false)
        })
    })

    describe('伺服端: 核心 → 傳輸函數(T2)', function() {

        it('sendControl(partial expired) → 控制框{t:partial expired, id}: 非末片已到而其餘逾partialTtlMs未到, 通知對端', async function() {
            let s = await srv({ partialTtlMs: 1000 })
            let p = await peerOf(s)
            await p.hello()
            p.sendChunk({ id: 'm1', seq: 0, total: 2 }, new Uint8Array(16384))
            let f = await p.waitControl('partial expired')
            assert.deepStrictEqual(f.obj, { t: 'partial expired', id: 'm1' })
            assert.ok(s.traces.evs.some((e) => e.type === 'partial-expired' && e.id === 'm1'))
        })

        it('terminate(ack逾時): 對端不ack推送之片 → ackTimeoutMs後以異常中斷結束連線(對端見1006, 非4001), pushTo reject timeout', async function() {
            let s = await srv({ ackTimeoutMs: 1000 })
            let p = await peerOf(s)
            p.autoAck = false
            await p.hello()
            let [id] = await waitConns(s, (x) => x.length === 1)
            let pm = s.wo.pushTo(id, 'x')
            await assert.rejects(pm, (e) => e === 'timeout')
            let ci = await p.waitClose()
            assert.strictEqual(ci.code, 1006)
            assert.ok(s.traces.evs.some((e) => e.type === 'ack-timeout'))
        })

        it('close(協定違規累計3次) → 以關閉碼4003關閉: 對端見(4003, protocol error), 伺服器error(protocol error)恰一次', async function() {
            let s = await srv()
            let p = await peerOf(s)
            await p.hello()
            BAD['文字框'](p)
            BAD['文字框'](p)
            BAD['文字框'](p)
            let ci = await p.waitClose()
            assert.strictEqual(ci.code, 4003)
            assert.strictEqual(ci.reason, 'protocol error')
            assert.deepStrictEqual(s.errors, ['protocol error'])
        })

        for (let [name, send] of Object.entries(BAD)) {
            it(`框守門 → onViolation: ${name}各計一次違規(count 1、2、3), 第3次以4003關閉, 伺服器error(protocol error)恰一次`, async function() {
                let s = await srv()
                let p = await peerOf(s)
                await p.hello()
                let mark = s.traces.evs.length
                send(p)
                send(p)
                send(p)
                let ci = await p.waitClose()
                assert.strictEqual(ci.code, 4003)
                assert.deepStrictEqual(since(s.traces, mark, 'protocol-violation').map((e) => e.count), [1, 2, 3])
                assert.deepStrictEqual(s.errors, ['protocol error'])
            })
        }

        it('框守門與核心共用同一計數: 轉接層之2次畸形框加核心判定之1次(片段length不合)累計為3次而關閉', async function() {
            let s = await srv()
            let p = await peerOf(s)
            await p.hello()
            let mark = s.traces.evs.length
            BAD['文字框'](p)
            BAD['未知種類'](p)
            p.sendChunk({ id: 'bad1', seq: 0, total: 2 }, new Uint8Array(5)) //非末片短於下限: 核心以protocol error拒收並計違規
            let ci = await p.waitClose()
            assert.strictEqual(ci.code, 4003)
            assert.deepStrictEqual(since(s.traces, mark, 'protocol-violation').map((e) => e.count), [1, 2, 3])
            let nack = p.acks.find((a) => !a.ok)
            assert.strictEqual(nack.code, 'protocol error')
        })

        it('hello之前收到之畸形框(尚未驗證)同樣計入違規; 第3次以4003關閉, 驗證函數未被呼叫', async function() {
            let calls = 0
            let s = await srv({
                verifyConn: () => {
                    calls += 1; return true
                }
            })
            let p = await peerOf(s)
            BAD['文字框'](p)
            BAD['空框'](p)
            BAD['未知種類'](p)
            let ci = await p.waitClose()
            assert.strictEqual(ci.code, 4003)
            assert.strictEqual(calls, 0)
        })

        it('ack框 → 查表: 對端對推送之片回ack才resolve; 遲到或重複之ack靜默忽略(不計違規、不影響其後之推送)', async function() {
            let s = await srv()
            let p = await peerOf(s)
            await p.hello()
            let [id] = await waitConns(s, (x) => x.length === 1)
            await s.wo.pushTo(id, 'a')
            let f = p.frames.find((x) => x.kind === 'chunk')
            p.send(new Uint8Array([2, ...[f.ackId >>> 24, f.ackId >>> 16 & 255, f.ackId >>> 8 & 255, f.ackId & 255], 1, 0])) //重複之ack
            p.send(new Uint8Array([2, 0xde, 0xad, 0xbe, 0xef, 1, 0])) //從未發出之序號
            await s.wo.pushTo(id, 'b')
            assert.strictEqual(s.traces.evs.filter((e) => e.type === 'protocol-violation').length, 0)
            assert.strictEqual(p.isClosed(), false)
        })
    })

    describe('客戶端: 傳輸事件 → 核心入口(T1)與核心 → 傳輸函數(T2)', function() {

        it('getToken → getAuthorization: 建立WebSocket之前先取權杖; hello訊框帶{t, v:2, chunkBytes, authorization:Bearer tk}', async function() {
            let calls = 0
            let atConn = null
            let f = await fake((peer) => {
                atConn = calls
            })
            let c = cli(f.url, {
                getToken: async () => {
                    calls += 1; return 'tk-1'
                },
                chunkBytes: 65536
            })
            await waitEvent(c.wo, 'connOpen')
            assert.strictEqual(atConn, 1, '伺服器見到連線時getToken已被呼叫')
            let h = f.conns[0].frames.find((x) => x.kind === 'control' && x.obj.t === 'hello')
            assert.deepStrictEqual(h.obj, { t: 'hello', v: 2, chunkBytes: 65536, authorization: 'Bearer tk-1' })
        })

        it('tokenType: authorization為tokenType、一個空白、token相連', async function() {
            let f = await fake()
            let c = cli(f.url, { getToken: () => 'abc', tokenType: 'Token' })
            await waitEvent(c.wo, 'connOpen')
            let h = f.conns[0].frames.find((x) => x.kind === 'control' && x.obj.t === 'hello')
            assert.strictEqual(h.obj.authorization, 'Token abc')
        })

        it('hello → onHello: connOpen與排隊之呼叫皆待收到伺服端hello才發生', async function() {
            let f = await fake(() => {}, { autoHello: false })
            let c = cli(f.url)
            let opened = false
            c.wo.on('connOpen', () => {
                opened = true
            })
            let pm = c.wo.execute('f', 1)
            pm.catch(() => {})
            let peer = await f.waitConn(1)
            await peer.waitControl('hello')
            await new Promise((resolve) => setTimeout(resolve, 200)) //否定斷言之短暫觀察窗
            assert.strictEqual(opened, false)
            assert.strictEqual(peer.frames.filter((x) => x.kind === 'chunk').length, 0)
            peer.serverHello()
            await waitEvent(c.wo, 'connOpen')
            await peer.until(() => peer.frames.some((x) => x.kind === 'chunk'))
            assert.strictEqual(opened, true)
        })

        it('資料片 → onChunk, 核心sendChunk → 資料片: 真實伺服器之多片請求與多片回覆(chunkBytes 16384, 200000字元), 進度含upload與download', async function() {
            let s = await srv({ chunkBytes: 16384 })
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let c = tr.client(await openClient(s.url, { chunkBytes: 16384 }))
            let input = 'z'.repeat(200000)
            let ms = new Set()
            let last = {}
            let out = await c.wo.execute('echo', input, ({ prog, m }) => {
                ms.add(m)
                last[m] = prog
            })
            assert.strictEqual(out, input)
            assert.deepStrictEqual([...ms].sort(), ['download', 'upload'])
            assert.strictEqual(last.upload, 100)
            assert.strictEqual(last.download, 100)
            let nc = c.traces.evs.filter((e) => e.type === 'send-chunk').length
            let ns = s.traces.evs.filter((e) => e.type === 'send-chunk').length
            assert.ok(nc >= 13, `用戶端送片數 ${nc}`)
            assert.ok(ns >= 13, `伺服端送片數 ${ns}`)
        })

        it('控制框partial expired → onPartialExpired: 呼叫reject partial expired; 缺id之partial expired為一次違規', async function() {
            let f = await fake()
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            let peer = f.conns[0]
            let pm = c.wo.execute('f', 1)
            let ch = await peer.waitFrame((x) => x.kind === 'chunk')
            peer.sendControl({ t: 'partial expired', id: ch.meta.id })
            await assert.rejects(pm, (e) => e === 'partial expired')
            let mark = c.traces.evs.length
            peer.sendControl({ t: 'partial expired' })
            let ev = await c.traces.wait((e) => e.type === 'protocol-violation' && c.traces.evs.indexOf(e) >= mark)
            assert.strictEqual(ev.count, 1)
        })

        it('terminate(ack逾時): 伺服器不ack客戶端之片 → ackTimeoutMs後客戶端異常中斷並自動重連(伺服器見第二次連線), 呼叫reject timeout', async function() {
            let f = await fake(() => {}, { autoAck: false })
            let c = cli(f.url, { ackTimeoutMs: 1000 })
            await waitEvent(c.wo, 'connOpen')
            let pm = c.wo.execute('f', 1)
            await assert.rejects(pm, (e) => e === 'timeout')
            assert.ok(c.traces.evs.some((e) => e.type === 'ack-timeout'))
            await f.waitConn(2)
            await waitEvent(c.wo, 'connReconnect')
            assert.strictEqual(c.errors.length, 0)
        })

        it('核心close(使用端close) → 以關閉碼1000關閉: 對端見(1000, closed), 不重連', async function() {
            let f = await fake()
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            let [reason] = await Promise.all([waitEvent(c.wo, 'connClose').then((a) => a[0]), c.wo.close()])
            assert.strictEqual(reason, 'closed')
            let ci = await f.conns[0].waitClose()
            assert.strictEqual(ci.code, 1000)
            assert.strictEqual(ci.reason, 'closed')
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
        })

        it('核心之永久關閉(hello之v不符) → 轉接層以4004結束傳輸: 對端見(4004, protocol version mismatch), 呼叫reject protocol version mismatch, 不重連', async function() {
            let f = await fake(() => {}, { autoHello: { v: 3 } })
            let c = cli(f.url)
            let pm = c.wo.execute('f', 1)
            await assert.rejects(pm, (e) => e === 'protocol version mismatch')
            let ci = await f.conns[0].waitClose()
            assert.strictEqual(ci.code, 4004)
            assert.strictEqual(ci.reason, 'protocol version mismatch')
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
            await assert.rejects(c.wo.execute('g', 2), (e) => e === 'protocol version mismatch')
        })

        it('控制框ping(伺服端心跳)不是違規, 不進核心: 5個ping後第1個畸形框之違規計數為1', async function() {
            let f = await fake()
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            let peer = f.conns[0]
            for (let i = 0; i < 5; i++) {
                peer.sendControl({ t: 'ping' })
            }
            let mark = c.traces.evs.length
            BAD['文字框'](peer)
            let ev = await c.traces.wait((e) => e.type === 'protocol-violation' && c.traces.evs.indexOf(e) >= mark)
            assert.strictEqual(ev.count, 1)
        })

        for (let [name, send] of Object.entries(BAD)) {
            if (name === '格式不合之ack(ok為2)') {
                continue //用戶端之ack表查無序號者靜默忽略; 此例之ok為2由decodeFrame判不合, 與伺服端同路徑, 見下列案
            }
            it(`框守門 → cs.onViolation: ${name}各計一次違規(1、2、3), 第3次永久關閉: error(protocol error)恰一次, 對端見4003, 其後呼叫reject protocol error, 不重連`, async function() {
                let f = await fake()
                let c = cli(f.url)
                await waitEvent(c.wo, 'connOpen')
                let peer = f.conns[0]
                let mark = c.traces.evs.length
                send(peer)
                send(peer)
                send(peer)
                let [reason] = await waitEvent(c.wo, 'connClose')
                assert.strictEqual(reason, 'protocol error')
                assert.deepStrictEqual(since(c.traces, mark, 'protocol-violation').map((e) => e.count), [1, 2, 3])
                assert.deepStrictEqual(c.errors, ['protocol error'])
                let ci = await peer.waitClose()
                assert.strictEqual(ci.code, 4003)
                await assert.rejects(c.wo.execute('f', 1), (e) => e === 'protocol error')
                assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
            })
        }

        it('框守門 → cs.onViolation: 格式不合之ack(ok為2)同為違規', async function() {
            let f = await fake()
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            let mark = c.traces.evs.length
            BAD['格式不合之ack(ok為2)'](f.conns[0])
            let ev = await c.traces.wait((e) => e.type === 'protocol-violation' && c.traces.evs.indexOf(e) >= mark)
            assert.strictEqual(ev.count, 1)
        })
    })

    describe('握手期限由轉接層自建立WebSocket起算(補正3)', function() {

        it('升級完成而伺服器不回hello: ackTimeoutMs後trace connect-timeout, 中斷並依退避重連(早於核心之hello-timeout), 排隊之呼叫保留, 以連不上通知一次', async function() {
            let f = await fake(() => {}, { autoHello: false })
            let c = cli(f.url, { ackTimeoutMs: 1000 })
            let state = 'pending'
            let pm = c.wo.execute('f', 1)
            pm.then(() => {
                state = 'resolved'
            }, () => {
                state = 'rejected'
            })
            let t = await c.traces.wait((e) => e.type === 'connect-timeout')
            assert.deepStrictEqual(Object.keys(t), ['type'])
            await c.traces.wait((e) => e.type === 'reconnect-schedule')
            await f.waitConn(2)
            await f.conns[0].waitClose()
            assert.ok(!c.traces.evs.some((e) => e.type === 'hello-timeout'), '核心之期限不得先到')
            assert.strictEqual(state, 'pending')
            assert.deepStrictEqual(c.errors, ['can not connect'])
            assert.ok(c.logs.some((l) => l.label === 'handshake timeout'))
        })

        it('TCP已接受但從不回應升級(涵蓋升級階段): 同樣於ackTimeoutMs後connect-timeout並重連(伺服器見第二次TCP連線)', async function() {
            let socks = []
            let hole = net.createServer((sk) => {
                socks.push(sk)
                sk.on('error', () => {})
            })
            await new Promise((resolve) => hole.listen(0, '127.0.0.1', resolve))
            tr.onEnd(() => new Promise((resolve) => {
                for (let sk of socks) {
                    sk.destroy()
                }
                hole.close(() => resolve())
            }))
            let c = cli(`ws://127.0.0.1:${hole.address().port}`, { ackTimeoutMs: 1000 })
            await c.traces.wait((e) => e.type === 'connect-timeout')
            await waitEvent(hole, 'connection', () => socks.length >= 2)
            assert.ok(socks.length >= 2)
            assert.ok(!c.traces.evs.some((e) => e.type === 'hello-timeout'))
        })
    })

    describe('事件介面(T5): 實例為Evem, on可帶context、once只觸發一次、壞監聽者不影響其餘', function() {

        it('伺服端與客戶端之on(event, fn, context)之this為context; once只觸發一次; 一個監聽者拋錯不使行程結束且其餘監聽者照常', async function() {
            let s = await srv()
            let ctx = { tag: 'ctx' }
            let seen = []
            let booms = 0
            s.wo.on('execute', () => {
                booms += 1
                throw new Error('listener boom')
            })
            s.wo.on('execute', function(func, input, pm) {
                seen.push(this.tag)
                pm.resolve(1)
            }, ctx)
            let c = await openClient(s.url)
            tr.client(c)
            let n = { on: 0, once: 0 }
            c.wo.on('serverPush', () => {
                n.on += 1
            })
            c.wo.once('serverPush', () => {
                n.once += 1
            })
            assert.strictEqual(await c.wo.execute('f', 1), 1)
            assert.deepStrictEqual(seen, ['ctx'])
            assert.strictEqual(booms, 1, '會拋錯之監聽者確實被呼叫')
            assert.deepStrictEqual(s.errors, ['listener threw'])
            await s.wo.pushAll(1)
            await s.wo.pushAll(2)
            assert.deepStrictEqual(n, { on: 2, once: 1 })
        })
    })
})
