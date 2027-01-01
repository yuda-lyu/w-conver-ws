import assert from 'assert'
import net from 'net'
import { startServer, waitConns, createTracker } from './tools/harness.mjs'
import { spawnChild, isGone } from './tools/child.mjs'
import { startStatus } from './tools/badServer.mjs'


//瀏覽器端之傳輸分支(規則帳本〈用戶端傳輸〉): 以子行程設定假window使環境判定為瀏覽器, 由w-websocket-client走瀏覽器分支, 以Node內建之原生WebSocket連線.
//此路徑與Node端(ws套件)之差異: 以屬性接線、binaryType為arraybuffer、無法設maxPayload與ws ping/pong(以控制框ping維持存活判定)、關閉走ws.close(無terminate).
describe('api-browser-path', function() {
    this.timeout(60000)

    let tr = createTracker()
    let kids = []
    beforeEach(() => {
        tr.begin()
        kids = []
    })
    afterEach(async () => {
        for (let k of kids) {
            await k.kill()
        }
        await tr.end()
        for (let k of kids) {
            assert.ok(isGone(k.pid), `子行程 ${k.pid} 殘留`)
        }
    })

    async function srv(opt) {
        let s = tr.server(await startServer(opt))
        assert.strictEqual(s.ok, true)
        return s
    }

    function kid(url, opt) {
        let k = spawnChild('browserChild.mjs', { url, opt })
        kids.push(k)
        return k
    }

    it('原生WebSocket: 連線、binaryType為arraybuffer、2MB(含中文與代理對)往返相同、用戶端push、伺服器推送皆通', async function() {
        let s = await srv({ chunkBytes: 65536 })
        let pushed = []
        s.wo.on('clientPush', (data, ctx) => pushed.push({ data, mode: ctx.mode }))
        let verified = []
        s.wo.on('execute', (func, input, pm, ctx) => {
            verified.push(ctx.clientId)
            pm.resolve(input)
        })
        let k = kid(s.url, { chunkBytes: 65536 })
        let e = await k.waitFor((x) => x.ev === 'connOpen')
        assert.strictEqual(e.binaryType, 'arraybuffer')
        assert.strictEqual(e.native, true)
        assert.strictEqual(e.url.replace(/\/$/, ''), s.url)
        k.send({ cmd: 'echo', size: 2000000 })
        let r = await k.waitFor((x) => x.ev === 'echo')
        assert.strictEqual(r.err, undefined)
        assert.strictEqual(r.same, true)
        assert.ok(r.len >= 2000000)
        k.send({ cmd: 'push', data: { a: [1, 2, 3] } })
        await k.waitFor((x) => x.ev === 'pushed')
        assert.deepStrictEqual(pushed, [{ data: { a: [1, 2, 3] }, mode: 'deliver' }])
        let ids = await waitConns(s, (x) => x.length === 1)
        assert.strictEqual(verified.length, 1)
        assert.strictEqual(verified[0], ids[0])
        let pr = await s.wo.pushAll({ from: 'server' })
        assert.deepStrictEqual(pr, { total: 1, ok: 1, failed: 0 })
        let sp = await k.waitFor((x) => x.ev === 'serverPush')
        assert.deepStrictEqual(sp.data, { from: 'server' })
        assert.strictEqual(sp.mode, 'broadcast')
        let q = await k.quit()
        assert.strictEqual(q.code, 0)
        await waitConns(s, (x) => x.length === 0)
        assert.strictEqual(k.count((x) => x.ev === 'uncaught' || x.ev === 'unhandled'), 0)
    })

    it('伺服器stop(4001): 原生WebSocket亦得關閉碼, 依退避重連(connReconnect), 伺服器於同一埠重啟後回復往返', async function() {
        let s = await srv()
        s.wo.on('execute', (func, input, pm) => pm.resolve(input))
        let port = s.port
        let k = kid(s.url)
        await k.waitFor((x) => x.ev === 'connOpen')
        await s.wo.stop()
        let ev = await k.waitFor((x) => x.ev === 'connClose')
        assert.strictEqual(ev.info, 'disconnected by server')
        let s2 = tr.server(await startServer({ port }))
        s2.wo.on('execute', (func, input, pm) => pm.resolve(input))
        await k.waitNth((x) => x.ev === 'connOpen', 1)
        k.send({ cmd: 'echo', size: 1000 })
        let r = await k.waitFor((x) => x.ev === 'echo' && x.same === true)
        assert.ok(r.len >= 1000)
        assert.ok(k.count((x) => x.ev === 'trace' && x.type === 'reconnect-schedule') >= 1)
    })

    it('伺服器以4002拒絕(verifyConn回false): 原生WebSocket之關閉碼4002 → 永久關閉, 不重連, 發error', async function() {
        let s = await srv({ verifyConn: () => false })
        let k = kid(s.url)
        let ev = await k.waitFor((x) => x.ev === 'error')
        assert.strictEqual(ev.msg, 'permission denied')
        assert.strictEqual(k.count((x) => x.ev === 'connOpen'), 0)
        assert.strictEqual(k.count((x) => x.ev === 'trace' && x.type === 'reconnect-schedule'), 0)
    })

    it('應用層心跳: 伺服器heartbeatMs=1000, 靜置3.5秒(無任何呼叫)原生WebSocket連線不被判死, 不重連', async function() {
        let s = await srv({ heartbeatMs: 1000 })
        let k = kid(s.url)
        await k.waitFor((x) => x.ev === 'connOpen')
        let tickN = s.traces.evs.filter((e) => e.type === 'heartbeat-tick').length
        await s.traces.wait((e) => e.type === 'heartbeat-tick' && s.traces.evs.filter((x) => x.type === 'heartbeat-tick').length >= tickN + 3, 10000)
        assert.strictEqual(k.count((x) => x.ev === 'connClose'), 0)
        assert.strictEqual(k.count((x) => x.ev === 'trace' && x.type === 'heartbeat-timeout'), 0)
        assert.strictEqual(k.count((x) => x.ev === 'connOpen'), 1)
        assert.strictEqual(s.traces.evs.filter((e) => e.type === 'heartbeat-timeout').length, 0)
    })

    it('握手期限: 伺服器接受TCP而不回應升級(黑洞), ackTimeoutMs=1000後發connect-timeout並依退避重連(attempt遞增), 不永久關閉', async function() {
        let socks = []
        let hole = net.createServer((sk) => {
            socks.push(sk)
            sk.on('error', () => {})
        })
        await new Promise((resolve) => hole.listen(0, '127.0.0.1', resolve))
        tr.onEnd(async () => {
            for (let sk of socks) {
                sk.destroy()
            }
            await new Promise((resolve) => hole.close(resolve))
        })
        let k = kid(`ws://127.0.0.1:${hole.address().port}`, { ackTimeoutMs: 1000 })
        let ev = await k.waitFor((x) => x.ev === 'trace' && x.type === 'connect-timeout')
        assert.ok(ev)
        let rs = await k.waitFor((x) => x.ev === 'trace' && x.type === 'reconnect-schedule')
        assert.strictEqual(typeof rs.delay, 'number')
        await k.waitNth((x) => x.ev === 'trace' && x.type === 'connect-timeout', 1) //第二次嘗試亦逾時(證明確實重連)
        assert.strictEqual(k.count((x) => x.ev === 'error'), 1) //連不上之通知, 整段期間一次
        assert.strictEqual(k.count((x) => x.ev === 'error' && x.msg === 'can not connect'), 1)
        let first = await k.waitFor((x) => x.ev === 'trace' && x.type === 'connect-failed')
        assert.deepStrictEqual({ attempt: first.attempt, status: first.status }, { attempt: 1, status: undefined })
        assert.ok(socks.length >= 2)
    })

    it('升級請求被回503: 瀏覽器之WebSocket不提供狀態碼, 觀察事件無status; error只一次, 持續重試', async function() {
        let f = await startStatus(503)
        tr.onEnd(() => f.close())
        let k = kid(f.url)
        let e = await k.waitNth((x) => x.ev === 'trace' && x.type === 'connect-failed', 2)
        assert.deepStrictEqual({ attempt: e.attempt, status: e.status }, { attempt: 3, status: undefined })
        assert.strictEqual(k.count((x) => x.ev === 'error'), 1)
        assert.strictEqual(k.count((x) => x.ev === 'error' && x.msg === 'can not connect'), 1)
    })
})
