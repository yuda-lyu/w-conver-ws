import assert from 'assert'
import net from 'net'
import dns from 'dns'
import http from 'http'
import WConverwsServer from '../src/WConverwsServer.mjs'
import { startServer, newClient, openClient, waitEvent, waitConns, portFree, createTracker, timersFrom } from './tools/harness.mjs'
import { getFreePort, rawClient, rawGet } from './tools/net.mjs'


//伺服器與用戶端之生命週期(規則帳本〈生命週期〉): 監聽與停止、停止之排乾、一般http請求、ctx、連線清單.
describe('api-lifecycle', function() {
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

    describe('監聽', function() {

        it('port為0: 系統配發, funLog收到listening{port, host}, 該埠可連線', async function() {
            let s = await srv()
            let ev = s.logs.filter((l) => l.label === 'listening')
            assert.strictEqual(ev.length, 1)
            assert.strictEqual(typeof ev[0].safe.port, 'number')
            assert.ok(ev[0].safe.port > 0)
            assert.strictEqual(ev[0].safe.host, '127.0.0.1')
            await openClient(s.url).then((c) => tr.client(c))
        })

        it('host預設為127.0.0.1(不給host時只接受本機連線)', async function() {
            let port = await getFreePort()
            let logs = []
            let wo = new WConverwsServer({ port, funLog: (label, safe) => logs.push({ label, safe }) })
            assert.strictEqual(await wo.ready, true)
            try {
                let ev = logs.find((l) => l.label === 'listening')
                assert.strictEqual(ev.safe.host, '127.0.0.1')
                assert.strictEqual(ev.safe.port, port)
            }
            finally {
                await wo.stop()
            }
            assert.strictEqual(await portFree(port), true)
        })

        it('一般http請求(非升級)回426, 不使伺服器出錯', async function() {
            let s = await srv()
            for (let path of ['/', '/x?y=1', '/favicon.ico']) {
                let txt = await rawGet(s.port, path)
                assert.match(txt.split('\r\n')[0], /^HTTP\/1\.1 426 /)
            }
            assert.deepStrictEqual(s.errors, [])
            tr.client(await openClient(s.url)) //一般請求之後, 升級連線仍正常
        })
    })

    describe('stop()', function() {

        it('冪等: 連續呼叫皆resolve, 停止後再呼叫仍resolve, 埠釋放', async function() {
            let s = await srv()
            let a = s.wo.stop()
            let b = s.wo.stop()
            await Promise.all([a, b])
            await s.wo.stop()
            assert.strictEqual(await portFree(s.port), true)
            assert.ok(s.traces.evs.filter((e) => e.type === 'stop').length <= 1, '核心之stop只執行一次')
        })

        it('於ready之前呼叫: resolve, ready仍為布林值, 其後埠未被占用', async function() {
            let port = await getFreePort()
            let wo = new WConverwsServer({ port, host: '127.0.0.1' })
            let pm = wo.stop()
            await pm
            assert.strictEqual(typeof (await wo.ready), 'boolean')
            assert.strictEqual(await portFree(port), true)
        })

        it('於監聽進行中(listen已呼叫而listening尚未發出)呼叫: stop()等監聽完成後才關閉, resolve時埠已釋放, ready為false', async function() {
            //攔截dns.lookup(net之listen以它解析host): 扣住其回呼, 固定出「listen已呼叫而listening未發」之窗口; 一次性, 捕捉當下即還原
            let port = await getFreePort()
            let ori = dns.lookup
            let pending = null
            let release = () => {
                let r = pending
                pending = null //只放行一次(收尾時再呼叫不重複進入listen)
                if (r) {
                    r()
                }
            }
            let captured = new Promise((resolve) => {
                dns.lookup = function(host, ...rest) {
                    dns.lookup = ori
                    pending = () => ori.call(dns, host, ...rest)
                    resolve()
                    return {}
                }
            })
            tr.onEnd(() => {
                dns.lookup = ori
            })
            let wo = new WConverwsServer({ port, host: '127.0.0.1' })
            tr.onEnd(async () => {
                release()
                await wo.stop()
            })
            await captured
            let done = false
            let sp = wo.stop().then(() => {
                done = true
            })
            await new Promise((resolve) => setTimeout(resolve, 100)) //否定斷言之短觀察窗: 扣住期間stop不得完成
            assert.strictEqual(done, false, 'stop()須等監聽(或失敗)已定才關閉, 不得於listening之前即resolve')
            release()
            await sp
            assert.strictEqual(await wo.ready, false)
            assert.strictEqual(await portFree(port), true, 'stop()resolve後不得再有監聽中之伺服器')
        })

        it('stop()等http伺服器關閉完成才resolve(server.close之回呼), 不於呼叫close之同時即resolve', async function() {
            let s = await srv()
            let ori = http.Server.prototype.close
            let held = null
            let reached = new Promise((resolve) => {
                http.Server.prototype.close = function(cb) {
                    http.Server.prototype.close = ori
                    held = () => cb()
                    resolve()
                    return ori.call(this, () => {}) //真的關閉(埠釋放), 但其完成通知由本案扣住
                }
            })
            tr.onEnd(() => {
                http.Server.prototype.close = ori
                if (held) {
                    held()
                }
            })
            let done = false
            let sp = s.wo.stop().then(() => {
                done = true
            })
            await reached
            await new Promise((resolve) => setTimeout(resolve, 100)) //否定斷言之短觀察窗(遠小於STOP_DRAIN_MS之2秒備援)
            assert.strictEqual(done, false, 'stop()須等server.close之完成通知')
            held()
            await sp
            assert.strictEqual(done, true)
            assert.strictEqual(await portFree(s.port), true)
        })

        it('停止後可於同一埠重新啟動', async function() {
            let s = await srv()
            let port = s.port
            await s.wo.stop()
            let s2 = tr.server(await startServer({ port }))
            assert.strictEqual(s2.ok, true)
            assert.strictEqual(s2.port, port)
        })

        it('對端不回關閉框: 以4001關閉後至多等約2秒, 發stop-drain-timeout後強制中斷, stop()隨即resolve', async function() {
            let s = await srv()
            let rc = await rawClient(s.port)
            tr.onEnd(() => rc.destroy())
            let t0 = Date.now()
            await s.wo.stop()
            let dt = Date.now() - t0
            assert.ok(dt >= 1500 && dt < 6000, `stop耗時 ${dt}ms`)
            let ev = s.traces.evs.find((e) => e.type === 'stop-drain-timeout')
            assert.ok(ev && ev.count >= 1)
            assert.strictEqual(rc.closeCode, 4001)
            assert.strictEqual(await portFree(s.port), true)
            //「其餘強制中斷」: stop()完成時該連線已由伺服端中斷, 不待對端或ws之30秒關閉期限
            await new Promise((resolve, reject) => {
                if (rc.isClosed()) {
                    resolve()
                    return
                }
                let t = setTimeout(() => reject(new Error('stop()後連線仍未中斷')), 1000)
                rc.sock.once('close', () => {
                    clearTimeout(t)
                    resolve()
                })
            })
        })

        it('stop()回傳同一個Promise物件: 同步連續呼叫與停止完成後再呼叫皆為同一物件(冪等)', async function() {
            let s = await srv()
            let a = s.wo.stop()
            let b = s.wo.stop()
            assert.strictEqual(a, b)
            await a
            assert.strictEqual(s.wo.stop(), a)
        })

        it('stop()於觀察通知(核心之stop事件)內再呼叫者得同一個Promise物件; stop事件於stop()返回之前即已發出, 其時推送已被拒', async function() {
            let ref = {}
            let inner = []
            let s = await srv({
                onTrace: (e) => {
                    if (e.type === 'stop') {
                        inner.push(ref.wo.stop())
                        ref.push = Promise.allSettled([ref.wo.pushAll(1), ref.wo.pushTo(ref.id, 1)])
                    }
                },
            })
            ref.wo = s.wo
            tr.client(await openClient(s.url, { reconnection: false }))
            ref.id = (await waitConns(s, (x) => x.length === 1))[0]
            let pm = s.wo.stop()
            assert.strictEqual(inner.length, 1, 'stop事件於stop()返回之前發出, 恰一次')
            assert.strictEqual(inner[0], pm)
            assert.deepStrictEqual(await ref.push, [{ status: 'rejected', reason: 'disconnected' }, { status: 'rejected', reason: 'disconnected' }])
            await pm
        })

        //驗證結果之處理排在stop()之前或之後, 相差僅數個微任務: 逐一試各相對位置, 皆不得於stop()返回之後才公告連線或派發請求
        for (let phase of ['connect', 'execute', 'push']) {
            it(`stop()返回之前會期即已停止: verifyConn(${phase})之結果於前後數個微任務內到達者, 其後不再發connChange、execute、clientPush`, async function() {
                for (let n = 0; n <= 4; n++) {
                    let gate = null
                    let waiting = null
                    let asked = new Promise((resolve) => {
                        waiting = resolve
                    })
                    let s = await srv({
                        verifyConn: ({ apiType }) => {
                            if (apiType !== phase) {
                                return true
                            }
                            return new Promise((resolve) => {
                                gate = resolve
                                waiting()
                            })
                        },
                    })
                    let stopped = false
                    let after = []
                    let before = 0
                    for (let ev of ['connChange', 'execute', 'clientPush']) {
                        s.wo.on(ev, () => {
                            if (stopped) {
                                after.push(ev)
                            }
                            else {
                                before += 1
                            }
                        })
                    }
                    let c = tr.client(newClient(s.url, { reconnection: false }))
                    let call = null
                    if (phase !== 'connect') {
                        await waitEvent(c.wo, 'connOpen')
                        call = (phase === 'execute' ? c.wo.execute('f', 1) : c.wo.push(1)).then(() => 'resolved', (e) => e)
                    }
                    await asked
                    gate(true)
                    for (let i = 0; i < n; i++) {
                        await null
                    }
                    let pm = s.wo.stop()
                    stopped = true
                    await pm
                    assert.deepStrictEqual(after, [], `${phase}, stop()於放行後第${n}個微任務呼叫`)
                    if (n === 4) {
                        assert.ok(before >= (phase === 'connect' ? 1 : 2), '對照: 放行後夠久才停止者確實派發(替身與監聽有效)')
                    }
                    if (call !== null && n === 0) {
                        assert.strictEqual(await call, 'disconnected by server')
                    }
                }
            })
        }

        it('排乾期間才升級完成之連線亦以4001關閉並納入排乾: 兩條皆不回關閉框 → stop-drain-timeout之count為2, 兩者皆收到4001', async function() {
            let s = await srv()
            let a = await rawClient(s.port)
            tr.onEnd(() => a.destroy())
            let pm = s.wo.stop()
            await a.waitClose() //a收到4001: 排乾已開始, a不回關閉框故持續至逾時
            let b = await rawClient(s.port) //排乾期間(http伺服器仍在監聽)才升級完成
            tr.onEnd(() => b.destroy())
            await b.waitClose()
            assert.strictEqual(a.closeCode, 4001)
            assert.strictEqual(b.closeCode, 4001)
            await pm
            let ev = s.traces.evs.find((e) => e.type === 'stop-drain-timeout')
            assert.ok(ev, '發stop-drain-timeout')
            assert.strictEqual(ev.count, 2, '排乾之連線數含後到者')
            assert.strictEqual(await portFree(s.port), true)
        })

        it('連線都回關閉框者不等逾時: 3條連線時stop()於1秒內完成, 不發stop-drain-timeout', async function() {
            let s = await srv()
            for (let i = 0; i < 3; i++) {
                tr.client(await openClient(s.url, { reconnection: false }))
            }
            await waitConns(s, (x) => x.length === 3)
            let t0 = Date.now()
            await s.wo.stop()
            assert.ok(Date.now() - t0 < 1000, `stop耗時 ${Date.now() - t0}ms`)
            assert.strictEqual(s.traces.evs.filter((e) => e.type === 'stop-drain-timeout').length, 0)
            //排乾完成即清除其約2秒之逾時計時器, 不留下延後行程結束之計時器
            assert.deepStrictEqual(await timersFrom('WConverwsServer.mjs'), [])
        })

        it('無任何連線時stop()不進排乾等待: 不發stop-drain-timeout, 1秒內完成', async function() {
            let s = await srv()
            let t0 = Date.now()
            await s.wo.stop()
            assert.ok(Date.now() - t0 < 1000, `stop耗時 ${Date.now() - t0}ms`)
            assert.strictEqual(s.traces.evs.filter((e) => e.type === 'stop-drain-timeout').length, 0)
        })

        it('stop()期間尚在握手之連線(已升級而未hello)亦以4001關閉', async function() {
            let s = await srv()
            let rc = await rawClient(s.port)
            tr.onEnd(() => rc.destroy())
            await s.wo.stop()
            assert.strictEqual(rc.closeCode, 4001)
        })
    })

    describe('execute之ctx與連線清單', function() {

        it('ctx為凍結物件, 含clientId(字串)與address(本機位址), clientId即connChange之id', async function() {
            let s = await srv()
            let seen = []
            s.wo.on('execute', (func, input, pm, ctx) => {
                seen.push(ctx)
                pm.resolve('ok')
            })
            let c = tr.client(await openClient(s.url))
            await c.wo.execute('f', 1)
            let ids = await waitConns(s, (x) => x.length === 1)
            assert.strictEqual(Object.isFrozen(seen[0]), true)
            assert.strictEqual(seen[0].clientId, ids[0])
            assert.match(seen[0].address, /127\.0\.0\.1$/)
            assert.deepStrictEqual(Object.keys(seen[0]).sort(), ['address', 'clientId'])
        })

        it('3條連線之id互異; 一條關閉後清單剩2個, 且為其餘兩條', async function() {
            let s = await srv()
            let cs = []
            for (let i = 0; i < 3; i++) {
                cs.push(tr.client(await openClient(s.url)))
            }
            let ids3 = await waitConns(s, (x) => x.length === 3)
            assert.strictEqual(new Set(ids3).size, 3)
            await cs[0].wo.close()
            let ids2 = await waitConns(s, (x) => x.length === 2)
            assert.ok(ids2.every((x) => ids3.includes(x)))
        })

        it('30次連線/關閉循環: 連線清單回到空, 無殘留計時器(由tracker檢查)', async function() {
            let s = await srv()
            for (let i = 0; i < 30; i++) {
                let c = await openClient(s.url, { reconnection: false })
                await c.wo.close()
            }
            await waitConns(s, (x) => x.length === 0)
        })
    })

    describe('用戶端close()', function() {

        it('冪等: 連續呼叫皆resolve, 之後execute/push reject closed, connClose僅一次', async function() {
            let s = await srv()
            let c = tr.client(await openClient(s.url))
            let closes = []
            c.wo.on('connClose', (info) => closes.push(info))
            let a = c.wo.close()
            let b = c.wo.close()
            await Promise.all([a, b])
            await c.wo.close()
            assert.strictEqual(await c.wo.execute('f', 1).catch((e) => e), 'closed')
            assert.strictEqual(await c.wo.push('x').catch((e) => e), 'closed')
            assert.strictEqual(closes.length, 1)
        })

        it('close()之後不再重連: 伺服器之連線清單保持為空', async function() {
            let s = await srv()
            let c = tr.client(await openClient(s.url, { reconnectionDelay: 100, reconnectionDelayMax: 100 }))
            await waitConns(s, (x) => x.length === 1)
            await c.wo.close()
            await waitConns(s, (x) => x.length === 0)
            let reconn = 0
            c.wo.on('connReconnect', () => {
                reconn += 1
            })
            await new Promise((resolve) => setTimeout(resolve, 400)) //否定斷言之短暫觀察窗(退避延遲為100ms, 重連若發生早已排程)
            assert.strictEqual(reconn, 0)
            assert.strictEqual(c.traces.evs.filter((e) => e.type === 'reconnect-schedule').length, 0)
        })

        it('close()於升級進行中(TCP已建立而伺服器不回應升級): 排隊之呼叫以closed落定, 底層連線被結束(伺服器端socket關閉), 握手計時器不留存', async function() {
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
            let c = tr.client(newClient(`ws://127.0.0.1:${hole.address().port}`, { ackTimeoutMs: 60000 }))
            let pm = c.wo.execute('f', 1)
            await waitEvent(hole, 'connection', () => socks.length >= 1) //TCP已建立, 升級尚未完成
            let closed = new Promise((resolve) => socks[0].once('close', resolve))
            await c.wo.close()
            await assert.rejects(pm, (e) => e === 'closed')
            await closed
            assert.strictEqual(socks[0].destroyed, true)
            //tracker於收尾時檢查無殘留計時器(60秒之握手計時器若留存即失敗)
        })
    })
})
