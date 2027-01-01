import assert from 'assert'
import WebSocket from 'ws'
import { startServer, newClient, openClient, waitEvent, waitConns, createTracker, killConns } from './tools/harness.mjs'
import { wireClient, startFake } from './tools/peer.mjs'
import { getFreePort, rawClient } from './tools/net.mjs'
import { reasonOfCode } from '../src/frame.mjs'


//連線生命週期(規則帳本〈關閉碼〉、T4): 關閉碼矩陣之每一列、各種中斷情形下在途/排隊/其後新呼叫之落定值與是否重連、退避、舊連線之遲到事件
describe('api-connection', function() {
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

    async function fake(onConn = () => {}, opt = {}) {
        let f = await startFake(onConn, opt)
        tr.onEnd(() => f.close())
        return f
    }

    function cli(url, opt) {
        return tr.client(newClient(url, opt))
    }

    //settle, 記錄一個Promise之落定(同步可讀)
    function settle(pm) {
        let o = { state: 'pending', value: undefined }
        pm.then((v) => {
            o.state = 'resolved'
            o.value = v
        }, (e) => {
            o.state = 'rejected'
            o.value = e
        })
        return o
    }

    //hold, 伺服器對func為hold者扣住pm不落定(造出在途之請求), 其餘回傳輸入; 回傳之Promise於第一個hold到達時resolve
    function hold(s) {
        let pms = []
        let got = new Promise((resolve) => {
            s.wo.on('execute', (func, input, pm) => {
                if (func === 'hold') {
                    pms.push(pm)
                    resolve()
                }
                else {
                    pm.resolve(input)
                }
            })
        })
        return { pms, got }
    }

    describe('關閉碼矩陣: 用戶端收到之每一個關閉碼(假伺服器於請求在途時關閉)', function() {

        //[關閉碼, 原因字串(隨關閉框), 預期]
        let ROWS = [
            { code: 4001, reason: 'disconnected by server', settle: 'disconnected by server', error: ['disconnected by server'], connClose: 'disconnected by server', reconnect: true },
            { code: 4002, reason: 'permission denied', settle: 'permission denied', error: ['permission denied'], connClose: 'permission denied', reconnect: false },
            { code: 4003, reason: 'protocol error', settle: 'protocol error', error: ['protocol error'], connClose: 'protocol error', reconnect: false },
            { code: 4004, reason: 'protocol version mismatch', settle: 'protocol version mismatch', error: ['protocol version mismatch'], connClose: 'protocol version mismatch', reconnect: false },
            { code: 4000, reason: 'whatever', settle: 'disconnected', error: [], connClose: 'disconnected', reconnect: true },
            { code: 4005, reason: 'x', settle: 'disconnected', error: [], connClose: 'disconnected', reconnect: true },
            { code: 1000, reason: 'closed', settle: 'disconnected', error: [], connClose: 'disconnected', reconnect: true }, //1000為用戶端close()專用; 伺服端送來者視為傳輸異常
            { code: 1001, reason: 'going away', settle: 'disconnected', error: [], connClose: 'disconnected', reconnect: true },
            { code: 1011, reason: 'internal', settle: 'disconnected', error: [], connClose: 'disconnected', reconnect: true },
            { code: 1008, reason: 'policy', settle: 'disconnected', error: [], connClose: 'disconnected', reconnect: true },
        ]

        for (let row of ROWS) {
            it(`碼${row.code}: 在途呼叫以${row.settle}落定, 發${row.error.length > 0 ? `error(${row.error[0]})` : '無error'}, connClose(${row.connClose}), ${row.reconnect ? '依退避重連' : '永久關閉不重連'}`, async function() {
                let f = await fake()
                let c = cli(f.url)
                await waitEvent(c.wo, 'connOpen')
                let peer = f.conns[0]
                let pm = c.wo.execute('hold', 1)
                let closes = []
                c.wo.on('connClose', (r) => closes.push(r))
                await peer.waitFrame((x) => x.kind === 'chunk')
                peer.close(row.code, row.reason)
                await assert.rejects(pm, (e) => e === row.settle)
                await peer.waitClose()
                assert.deepStrictEqual(closes, [row.connClose])
                assert.deepStrictEqual(c.errors, row.error)
                if (row.reconnect) {
                    await c.traces.wait((e) => e.type === 'reconnect-schedule')
                    await f.waitConn(2)
                    await waitEvent(c.wo, 'connReconnect')
                    assert.deepStrictEqual(c.errors, row.error, '重連成功不增加error')
                }
                else {
                    assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
                    await assert.rejects(c.wo.execute('f', 2), (e) => e === row.settle) //其後之呼叫以終態落定
                    assert.strictEqual(f.conns.length, 1)
                }
            })
        }

        it('永久關閉之終態以首個原因為準: 4002之後再收到其他關閉不改寫; 使用端其後close()亦不改寫', async function() {
            let f = await fake()
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            f.conns[0].close(4002, 'permission denied')
            await waitEvent(c.wo, 'connClose')
            await c.wo.close()
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'permission denied')
        })
    })

    describe('關閉碼矩陣: 伺服端送出之每一個關閉碼(真實伺服器, 原始ws對端)', function() {

        it('4002: verifyConn不通過 → 握手被拒, 對端見(4002, permission denied), verifyConn只被呼叫一次', async function() {
            let calls = 0
            let s = await srv({
                verifyConn: () => {
                    calls += 1; return false
                }
            })
            let p = await wireClient(s.port)
            tr.onEnd(() => p.terminate())
            p.sendControl({ t: 'hello', v: 2, chunkBytes: 524288, authorization: 'Bearer x' })
            let ci = await p.waitClose()
            assert.deepStrictEqual(ci, { code: 4002, reason: 'permission denied' })
            assert.strictEqual(calls, 1)
        })

        it('4004: 客戶端hello之v不符 → 對端見(4004, protocol version mismatch)', async function() {
            let s = await srv()
            let p = await wireClient(s.port)
            tr.onEnd(() => p.terminate())
            p.sendControl({ t: 'hello', v: 3, chunkBytes: 524288, authorization: '' })
            let ci = await p.waitClose()
            assert.deepStrictEqual(ci, { code: 4004, reason: 'protocol version mismatch' })
        })

        it('4003: 資料片早於hello → ack回protocol error, 對端見(4003, protocol error), 伺服器error(protocol error)一次', async function() {
            let s = await srv()
            let p = await wireClient(s.port)
            tr.onEnd(() => p.terminate())
            p.sendChunk({ id: 'early', seq: 0, total: 1 }, new Uint8Array(10), 7)
            let ci = await p.waitClose()
            assert.deepStrictEqual(ci, { code: 4003, reason: 'protocol error' })
            assert.strictEqual(p.acks.length, 1)
            assert.strictEqual(p.acks[0].ackId, 7)
            assert.strictEqual(p.acks[0].ok, false)
            assert.strictEqual(p.acks[0].code, 'protocol error')
            assert.deepStrictEqual(s.errors, ['protocol error'])
        })

        it('4001: stop()關閉握手中(尚未送hello)之連線與已通過握手之連線, 皆為(4001, disconnected by server)', async function() {
            let s = await srv()
            let a = await wireClient(s.port) //握手中: 升級完成而未送hello
            let b = await wireClient(s.port)
            tr.onEnd(() => {
                a.terminate()
                b.terminate()
            })
            await b.hello()
            await s.wo.stop()
            assert.deepStrictEqual(await a.waitClose(), { code: 4001, reason: 'disconnected by server' })
            assert.deepStrictEqual(await b.waitClose(), { code: 4001, reason: 'disconnected by server' })
        })

        it('停止中才升級之連線: 不進會期, 直接以(4001, disconnected by server)關閉', async function() {
            let s = await srv()
            //a不回關閉框: 使stop之排乾持續約2秒, 其間http伺服器仍在監聽, b必然可升級(確定性, 不依賴微任務之先後)
            let a = await rawClient(s.port)
            tr.onEnd(() => a.destroy())
            let pm = s.wo.stop()
            await a.waitClose()
            let p = await wireClient(s.port)
            tr.onEnd(() => p.terminate())
            assert.deepStrictEqual(await p.waitClose(), { code: 4001, reason: 'disconnected by server' })
            assert.strictEqual(s.conn.ids.length, 0)
            await pm
        })
    })

    describe('中斷情形: 在途、排隊、其後新呼叫之落定值與是否重連(T4)', function() {

        it('伺服器停止(stop, 4001): 在途disconnected by server並發error; 其後呼叫排隊至重連; 同埠重啟後自動恢復(connReconnect), 排隊之呼叫成功', async function() {
            let s = await srv()
            let h = hold(s)
            let c = tr.client(await openClient(s.url))
            let pm = c.wo.execute('hold', 1)
            await h.got
            let closes = []
            c.wo.on('connClose', (r) => closes.push(r))
            await s.wo.stop()
            await assert.rejects(pm, (e) => e === 'disconnected by server')
            assert.deepStrictEqual(c.errors, ['disconnected by server'])
            assert.deepStrictEqual(closes, ['disconnected by server'])
            let later = settle(c.wo.execute('echo', 'again'))
            await c.traces.wait((e) => e.type === 'reconnect-schedule')
            assert.strictEqual(later.state, 'pending')
            let s2 = tr.server(await startServer({ port: s.port }))
            assert.strictEqual(s2.ok, true)
            s2.wo.on('execute', (func, input, pm2) => pm2.resolve(input))
            await waitEvent(c.wo, 'connReconnect')
            await c.wo.execute('echo', 'x') //重連後可用
            assert.strictEqual(later.state, 'resolved')
            assert.strictEqual(later.value, 'again')
            assert.deepStrictEqual(c.errors, ['disconnected by server'], '重連成功不再發error')
        })

        it('網路中斷(傳輸層被毀, 1006): 在途disconnected, 不發error; 斷線後才呼叫者排隊並於重連後成功; connReconnect一次; connClose(disconnected)', async function() {
            let s = await srv()
            let h = hold(s)
            let c = tr.client(await openClient(s.url))
            let pm = c.wo.execute('hold', 1)
            await h.got
            let closes = []
            let recs = 0
            c.wo.on('connClose', (r) => closes.push(r))
            c.wo.on('connReconnect', () => {
                recs += 1
            })
            let reconnected = waitEvent(c.wo, 'connReconnect') //先於killConns註冊: connReconnect與排隊呼叫之落定先後不保證, 以事件為同步點
            killConns(s.port)
            await assert.rejects(pm, (e) => e === 'disconnected')
            let later = c.wo.execute('echo', 7)
            s.wo.on('execute', (func, input, pm2) => {
                if (func === 'echo') {
                    pm2.resolve(input)
                }
            })
            assert.strictEqual(await later, 7)
            await reconnected
            assert.strictEqual(recs, 1)
            assert.deepStrictEqual(closes, ['disconnected'])
            assert.deepStrictEqual(c.errors, [])
        })

        it('網路中斷而停用重連(reconnection:false): 在途與其後之呼叫皆disconnected, 發error(disconnected)恰一次, 不排程重連', async function() {
            let s = await srv()
            let h = hold(s)
            let c = tr.client(await openClient(s.url, { reconnection: false }))
            let pm = c.wo.execute('hold', 1)
            await h.got
            let errored = waitEvent(c.wo, 'error', (m) => m === 'disconnected') //先於killConns註冊, 不吞逾時
            killConns(s.port)
            await assert.rejects(pm, (e) => e === 'disconnected')
            await errored
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
            assert.deepStrictEqual(c.errors, ['disconnected'])
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
        })

        it('網路中斷而停用重連: 監聽者於error內同步close()者, 終態仍為disconnected(不被closed改寫), 不再發第二個error', async function() {
            let s = await srv()
            let c = tr.client(await openClient(s.url, { reconnection: false }))
            c.wo.on('error', () => {
                c.wo.close()
            })
            killConns(s.port)
            await waitEvent(c.wo, 'error')
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
            assert.deepStrictEqual(c.errors, ['disconnected'])
        })

        it('收到4003: 監聽者於error內同步close()者, 在途呼叫仍以protocol error落定(終態不被closed或disconnected改寫)', async function() {
            let f0 = await fake()
            let c = tr.client(await openClient(f0.url))
            c.wo.on('error', () => {
                c.wo.close() //4003時核心之error先於shutdown: 此時呼叫close()須帶出首個原因
            })
            let p = await f0.waitConn(1)
            let pm = c.wo.execute('f', 1)
            await p.waitFrame((x) => x.kind === 'chunk')
            p.close(4003, 'protocol error')
            await assert.rejects(pm, (e) => e === 'protocol error')
            await assert.rejects(c.wo.execute('g', 2), (e) => e === 'protocol error')
        })

        it('重連次數耗盡(reconnectionAttempts:2, 伺服器已不存在): 排程恰2次後永久關閉, 先後發error(can not connect)與error(disconnected)各一次, 排隊與其後之呼叫皆disconnected', async function() {
            let port = await getFreePort() //無人監聽
            let c = cli(`ws://127.0.0.1:${port}`, { reconnectionAttempts: 2 })
            let queued = c.wo.execute('f', 1)
            await assert.rejects(queued, (e) => e === 'disconnected')
            let sched = c.traces.evs.filter((e) => e.type === 'reconnect-schedule')
            assert.deepStrictEqual(sched.map((e) => e.attempt), [1, 2])
            assert.deepStrictEqual(c.errors, ['can not connect', 'disconnected'])
            await assert.rejects(c.wo.execute('g', 2), (e) => e === 'disconnected')
            assert.strictEqual(c.traces.evs.filter((e) => e.type === 'reconnect-schedule').length, 2)
        })

        it('reconnectionAttempts:0: 首次連線失敗即終止, 不排程重連, error(disconnected)一次', async function() {
            let port = await getFreePort()
            let c = cli(`ws://127.0.0.1:${port}`, { reconnectionAttempts: 0 })
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
            assert.deepStrictEqual(c.errors, ['disconnected'])
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
        })

        it('ack逾時而停用重連: 核心先以原原因完成本次斷線(在途timeout, connClose(timeout)), 其後轉接層才發error(disconnected)並永久關閉; 順序為connClose → error, error恰一次', async function() {
            let f = await fake(() => {}, { autoAck: false })
            let c = cli(f.url, { ackTimeoutMs: 1000, reconnection: false })
            await waitEvent(c.wo, 'connOpen')
            let order = []
            c.wo.on('connClose', (r) => order.push(`connClose:${r}`))
            c.wo.on('error', (m) => order.push(`error:${m}`))
            let pm = c.wo.execute('f', 1)
            await assert.rejects(pm, (e) => e === 'timeout')
            await waitEvent(c.wo, 'error', (m) => m === 'disconnected').catch(() => {}) //error可能已於rejects之前發出, 以order判定
            assert.deepStrictEqual(order, ['connClose:timeout', 'error:disconnected'])
            await assert.rejects(c.wo.execute('g', 2), (e) => e === 'disconnected')
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
        })

        it('ack逾時而可重連: connClose(timeout)先於reconnect-schedule(重連之排程不得先於本次斷線之收尾), 不發error', async function() {
            let f = await fake(() => {}, { autoAck: false })
            let c = cli(f.url, { ackTimeoutMs: 1000 })
            await waitEvent(c.wo, 'connOpen')
            let closeAt = -1
            c.wo.on('connClose', () => {
                closeAt = c.traces.evs.length
            })
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'timeout')
            await c.traces.wait((e) => e.type === 'reconnect-schedule')
            assert.ok(closeAt >= 0, '已發connClose')
            let schedAt = c.traces.evs.findIndex((e) => e.type === 'reconnect-schedule')
            assert.ok(schedAt >= closeAt, `reconnect-schedule(${schedAt})不得早於connClose(${closeAt})`)
            assert.deepStrictEqual(c.errors, [])
        })

        it('伺服器停止(4001)而停用重連: 在途disconnected by server, 其後不會再有連線: 轉接層發error(disconnected)並永久關閉(核心之error(disconnected by server)在前), 不排程重連', async function() {
            let s = await srv()
            let h = hold(s)
            let c = tr.client(await openClient(s.url, { reconnection: false }))
            let pm = c.wo.execute('hold', 1)
            await h.got
            let order = []
            c.wo.on('connClose', (r) => order.push(`connClose:${r}`))
            c.wo.on('error', (m) => order.push(`error:${m}`))
            await s.wo.stop()
            await assert.rejects(pm, (e) => e === 'disconnected by server')
            await waitEvent(c.wo, 'error', (m) => m === 'disconnected').catch(() => {})
            assert.deepStrictEqual(order, ['error:disconnected by server', 'connClose:disconnected by server', 'error:disconnected'])
            assert.deepStrictEqual(c.errors, ['disconnected by server', 'disconnected'])
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
        })

        it('於reconnect-schedule之觀察回調內同步close(): 重連計時器不留存(排程之計時器先於觀察事件登記), 排隊之呼叫以closed落定, 不再連線', async function() {
            let port = await getFreePort() //無人監聽: 首次連線失敗即排程重連
            let ref = null
            let sched = 0
            let c = tr.client(newClient(`ws://127.0.0.1:${port}`, {
                reconnectionDelay: 60000,
                reconnectionDelayMax: 60000,
                randomizationFactor: 0,
                onTrace: (e) => {
                    if (e.type === 'reconnect-schedule') {
                        sched += 1
                        ref.wo.close()
                    }
                },
            }))
            ref = c
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'closed')
            assert.strictEqual(sched, 1)
            //tracker於收尾時檢查無殘留計時器(60秒之重連計時器若留存即失敗)
        })

        it('握手被拒(permission denied): 排隊與其後之呼叫皆permission denied, 永久關閉不重試(verifyConn之connect只被呼叫一次)', async function() {
            let calls = []
            let s = await srv({
                verifyConn: ({ apiType }) => {
                    calls.push(apiType); return false
                }
            })
            let c = cli(s.url)
            let queued = c.wo.execute('f', 1)
            await assert.rejects(queued, (e) => e === 'permission denied')
            assert.deepStrictEqual(c.errors, ['permission denied'])
            await assert.rejects(c.wo.execute('g', 2), (e) => e === 'permission denied')
            assert.deepStrictEqual(calls, ['connect'])
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
        })

        it('使用端close(): 在途、排隊與其後之呼叫皆closed; 伺服器之連線清單清空; 不重連', async function() {
            let s = await srv()
            let h = hold(s)
            let c = tr.client(await openClient(s.url))
            let pm = c.wo.execute('hold', 1)
            await h.got
            await c.wo.close()
            await assert.rejects(pm, (e) => e === 'closed')
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'closed')
            await waitConns(s, (x) => x.length === 0)
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
            assert.deepStrictEqual(c.errors, [])
        })

        it('close()於連線建立中(尚無核心連線)呼叫: 立即以closed落定, 不留連線與計時器(伺服器不見連線或見到即被關閉)', async function() {
            let s = await srv()
            let c = cli(s.url)
            let pm = c.wo.execute('f', 1)
            await c.wo.close()
            await assert.rejects(pm, (e) => e === 'closed')
            await new Promise((resolve) => setTimeout(resolve, 100)) //讓可能已發出之升級完成
            assert.deepStrictEqual(s.conn.ids, [])
        })

        it('getToken失敗: 永久關閉, error(getToken failed)恰一次, 排隊與其後之呼叫皆getToken failed, 伺服器未見連線', async function() {
            let s = await srv()
            let c = cli(s.url, {
                getToken: async () => {
                    throw new Error('no token')
                }
            })
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'getToken failed')
            assert.deepStrictEqual(c.errors, ['getToken failed'])
            await assert.rejects(c.wo.execute('g', 1), (e) => e === 'getToken failed')
            assert.deepStrictEqual(s.conn.ids, [])
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
        })

        describe('已發生之終止原因先定案再通知: 於任一通知(error、connClose、onTrace、funLog)內同步close()者, 終態為該原因, 不被closed改寫', function() {

            //closeAt, 起客戶端並於第一次出現指定之通知時同步close(); hits為命中次數(確認該通知確實發生)
            function closeAt(url, at, opt = {}) {
                let ref = { hits: 0, order: [] }
                let on = (name) => {
                    ref.order.push(name)
                    if (name === at && ref.wo) {
                        ref.hits += 1
                        if (ref.hits === 1) {
                            ref.wo.close()
                        }
                    }
                }
                let c = cli(url, { reconnection: false, ...opt, onTrace: (e) => on(`trace:${e.type}`), funLog: (label) => on(`diag:${label}`) })
                ref.wo = c.wo
                c.wo.on('error', (m) => on(`error:${m}`))
                c.wo.on('connClose', (r) => on(`connClose:${r}`))
                ref.c = c
                return ref
            }

            //end, 等候中與其後之呼叫皆以want落定, 該通知確實發生過
            async function end(ref, queued, want, errors) {
                assert.strictEqual(await queued, want, '該次呼叫')
                await assert.rejects(ref.wo.execute('g', 2), (e) => e === want)
                assert.ok(ref.hits >= 1, `通知未發生: ${ref.order.join(', ')}`)
                assert.deepStrictEqual(ref.order.filter((x) => x.startsWith('error:')), errors.map((x) => `error:${x}`))
            }
            let result = (p) => p.then(() => 'resolved', (e) => e)

            for (let at of ['diag:getToken failed', 'error:getToken failed']) {
                it(`getToken失敗(${at}): getToken failed`, async function() {
                    let ref = closeAt('ws://127.0.0.1:1', at, {
                        getToken: () => {
                            throw new Error('no token')
                        },
                    })
                    await end(ref, result(ref.wo.execute('f', 1)), 'getToken failed', ['getToken failed'])
                })

                it(`權杖過長(${at}): getToken failed`, async function() {
                    let ref = closeAt('ws://127.0.0.1:1', at, { getToken: () => 'a'.repeat(17000) })
                    await end(ref, result(ref.wo.execute('f', 1)), 'getToken failed', ['getToken failed'])
                })
            }

            //[關閉碼(null為傳輸被毀), 通知, 終態, 所發之error]
            for (let [code, at, want, errors] of [
                [null, 'connClose:disconnected', 'disconnected', []],
                [null, 'diag:disconnected', 'disconnected', ['disconnected']],
                [4001, 'diag:disconnected by server', 'disconnected', ['disconnected by server']],
                [4001, 'error:disconnected by server', 'disconnected', ['disconnected by server']],
                [4001, 'connClose:disconnected by server', 'disconnected', ['disconnected by server']],
                [4002, 'diag:permission denied', 'permission denied', ['permission denied']],
                [4002, 'connClose:permission denied', 'permission denied', ['permission denied']],
                [4003, 'diag:protocol error', 'protocol error', ['protocol error']],
                [4003, 'connClose:protocol error', 'protocol error', ['protocol error']],
                [4004, 'diag:protocol version mismatch', 'protocol version mismatch', ['protocol version mismatch']],
            ]) {
                it(`停用重連, ${code === null ? '傳輸被毀' : `關閉碼${code}`}(${at}): ${want}`, async function() {
                    let f = await fake()
                    let ref = closeAt(f.url, at)
                    await waitEvent(ref.wo, 'connOpen')
                    let gone = waitEvent(ref.wo, 'connClose')
                    if (code === null) {
                        f.conns[0].terminate()
                    }
                    else {
                        f.conns[0].close(code, reasonOfCode(code))
                    }
                    await gone
                    await end(ref, result(ref.wo.execute('f', 1)), want, errors)
                })
            }

            it('停用重連, 連線被拒(trace:ws-error): disconnected', async function() {
                let port = await getFreePort() //無人監聽
                let ref = closeAt(`ws://127.0.0.1:${port}`, 'trace:ws-error')
                await end(ref, result(ref.wo.execute('f', 1)), 'disconnected', [])
            })

            for (let at of ['trace:connect-timeout', 'diag:handshake timeout']) {
                it(`停用重連, 握手逾時(${at}): disconnected`, async function() {
                    let f = await fake(() => {}, { autoHello: false })
                    let ref = closeAt(f.url, at, { ackTimeoutMs: 1000 })
                    await end(ref, result(ref.wo.execute('f', 1)), 'disconnected', [])
                })
            }

            for (let at of ['trace:heartbeat-timeout', 'connClose:disconnected']) {
                it(`停用重連, 心跳逾時(${at}): disconnected`, async function() {
                    let f = await fake(() => {}, { autoHello: { heartbeatMs: 1000 } })
                    let ref = closeAt(f.url, at)
                    await waitEvent(ref.wo, 'connOpen')
                    await end(ref, result(ref.wo.execute('f', 1)), 'disconnected', [])
                })
            }

            it('停用重連, ack逾時(connClose:timeout): 該次呼叫timeout, 其後disconnected', async function() {
                let f = await fake(() => {}, { autoAck: false })
                let ref = closeAt(f.url, 'connClose:timeout', { ackTimeoutMs: 1000 })
                await waitEvent(ref.wo, 'connOpen')
                assert.strictEqual(await result(ref.wo.execute('f', 1)), 'timeout')
                await end(ref, result(ref.wo.execute('g', 1)), 'disconnected', [])
            })

            it('對照: 仍會重連之中斷(傳輸被毀)其通知內close()者為使用端之關閉, 終態為closed, 不再重連', async function() {
                let f = await fake()
                let ref = closeAt(f.url, 'connClose:disconnected', { reconnection: true })
                await waitEvent(ref.wo, 'connOpen')
                let gone = waitEvent(ref.wo, 'connClose')
                f.conns[0].terminate()
                await gone
                await end(ref, result(ref.wo.execute('f', 1)), 'closed', [])
                assert.ok(!ref.order.includes('trace:reconnect-schedule'))
            })
        })

        it('用戶端心跳逾時: 伺服器hello告知heartbeatMs後轉為靜默, 連續兩個間隔無來訊 → trace heartbeat-timeout, 在途disconnected, 依退避重連', async function() {
            let f = await fake(() => {}, { autoHello: { heartbeatMs: 1000 } })
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            let pm = c.wo.execute('hold', 1)
            await f.conns[0].waitFrame((x) => x.kind === 'chunk')
            await c.traces.wait((e) => e.type === 'heartbeat-timeout')
            await assert.rejects(pm, (e) => e === 'disconnected')
            await f.waitConn(2)
            await waitEvent(c.wo, 'connReconnect')
        })

        it('用戶端心跳: 伺服器週期送ping控制框者不被判逾時(來訊重置計數)', async function() {
            let f = await fake((peer) => {
                peer.waitControl('hello').then(() => {
                    let t = setInterval(() => {
                        try {
                            peer.sendControl({ t: 'ping' })
                        }
                        catch (err) {}
                    }, 400)
                    peer.ws.once('close', () => clearInterval(t))
                }, () => {})
            }, { autoHello: { heartbeatMs: 1000 } })
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            await new Promise((resolve) => setTimeout(resolve, 3500)) //否定斷言之觀察窗: 超過兩個間隔(2000)
            assert.ok(!c.traces.evs.some((e) => e.type === 'heartbeat-timeout'))
            assert.strictEqual(f.conns.length, 1)
        })

        it('用戶端心跳之計時自建立計時器起算: heartbeatMs 1000之完全靜默連線於約2個間隔(非3個)後heartbeat-timeout', async function() {
            let f = await fake(() => {}, { autoHello: { heartbeatMs: 1000 } })
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            let t0 = Date.now()
            await c.traces.wait((e) => e.type === 'heartbeat-timeout')
            let dt = Date.now() - t0
            assert.ok(dt >= 1700 && dt < 2900, `heartbeat-timeout於連線開啟後${dt}ms(期望約2000)`)
        })

        it('伺服端hello之heartbeatMs為上限600000: 不計違規, 啟動心跳偵測', async function() {
            let gaps = []
            let ori = globalThis.setInterval
            globalThis.setInterval = (...args) => {
                gaps.push(args[1])
                return ori(...args)
            }
            tr.onEnd(() => {
                globalThis.setInterval = ori
            })
            let f = await fake(() => {}, { autoHello: { heartbeatMs: 600000 } })
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            let pm = c.wo.execute('f', 1)
            let ch = await f.conns[0].waitFrame((x) => x.kind === 'chunk')
            f.conns[0].sendEnv({ t: 'res', state: 'success', output: 'ok' }, { id: ch.meta.id })
            assert.strictEqual(await pm, 'ok')
            assert.ok(gaps.includes(600000))
            assert.ok(!c.traces.evs.some((e) => e.type === 'protocol-violation'))
        })

        for (let [name, v] of [['字串', '1000'], ['小於1000', 500], ['999', 999], ['非整數', 1000.5], ['負數', -1], ['大於600000', 700000], ['600001', 600001], ['null', null], ['布林', true]]) {
            it(`伺服端hello之heartbeatMs無效(${name}): 計一次協定違規(由核心計數), 不啟動心跳偵測, 連線仍可用`, async function() {
                let f = await fake(() => {}, { autoHello: { heartbeatMs: v } })
                let c = cli(f.url)
                await waitEvent(c.wo, 'connOpen')
                let ev = await c.traces.wait((e) => e.type === 'protocol-violation')
                assert.strictEqual(ev.count, 1)
                let pm = c.wo.execute('f', 1)
                let ch = await f.conns[0].waitFrame((x) => x.kind === 'chunk')
                f.conns[0].sendEnv({ t: 'res', state: 'success', output: 'ok' }, { id: ch.meta.id })
                assert.strictEqual(await pm, 'ok')
                assert.ok(!c.traces.evs.some((e) => e.type === 'heartbeat-timeout'))
            })
        }

        it('伺服端hello不帶heartbeatMs(傳輸專屬鍵, 核心之hello規格未要求): 不計違規、不啟動心跳偵測', async function() {
            let f = await fake((peer) => {
                peer.waitControl('hello', 20000).then(() => peer.sendControl({ t: 'hello', v: 2, chunkBytes: 524288, maxMessageBytes: 104857600 }), () => {})
            }, { autoHello: false })
            let n = 0
            let ori = globalThis.setInterval
            globalThis.setInterval = (...args) => {
                n += 1
                return ori(...args)
            }
            tr.onEnd(() => {
                globalThis.setInterval = ori
            })
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            assert.strictEqual(n, 0) //未啟動心跳偵測(客戶端以setInterval偵測)
            assert.ok(!c.traces.evs.some((e) => e.type === 'protocol-violation'))
        })

        it('伺服端hello之heartbeatMs無效且為第3次違規(先2個文字框): 核心永久關閉(error protocol error, 關閉碼4003), 轉接層不啟動心跳偵測、不重連', async function() {
            let f = await fake(() => {}, { autoHello: false })
            let c = cli(f.url)
            let er = waitEvent(c.wo, 'error', (m) => m === 'protocol error')
            let peer = (await f.waitConn(1))
            await peer.waitControl('hello')
            peer.sendText('x')
            peer.sendText('y') //第1、2次違規(文字框)
            peer.serverHello({ heartbeatMs: 500 }) //無效之heartbeatMs: 第3次違規, 核心永久關閉
            await er
            let ci = await peer.waitClose()
            assert.strictEqual(ci.code, 4003)
            assert.strictEqual(ci.reason, 'protocol error')
            assert.deepStrictEqual(c.traces.evs.filter((e) => e.type === 'protocol-violation').map((e) => e.count), [1, 2, 3])
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule' || e.type === 'heartbeat-timeout'))
            assert.deepStrictEqual(c.errors, ['protocol error'])
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'protocol error') //終態: 其後之呼叫以首個原因落定
        })
    })

    describe('重連之退避', function() {

        it('延遲為min(max, delay×2^n)±randomizationFactor之偏移且不超過max(randomizationFactor 0 → 確切為100、200、400、400、400)', async function() {
            let port = await getFreePort()
            let c = cli(`ws://127.0.0.1:${port}`, { reconnectionDelay: 100, reconnectionDelayMax: 400, randomizationFactor: 0, reconnectionAttempts: 5 })
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
            let sched = c.traces.evs.filter((e) => e.type === 'reconnect-schedule')
            assert.deepStrictEqual(sched.map((e) => e.delay), [100, 200, 400, 400, 400])
            assert.deepStrictEqual(sched.map((e) => e.attempt), [1, 2, 3, 4, 5])
        })

        it('randomizationFactor 0.5: 每個延遲落在[base×0.5, base×1.5]與[0, max]之交集', async function() {
            let port = await getFreePort()
            let c = cli(`ws://127.0.0.1:${port}`, { reconnectionDelay: 100, reconnectionDelayMax: 400, randomizationFactor: 0.5, reconnectionAttempts: 6 })
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
            let sched = c.traces.evs.filter((e) => e.type === 'reconnect-schedule')
            assert.strictEqual(sched.length, 6)
            sched.forEach((e, n) => {
                let base = Math.min(400, 100 * Math.pow(2, n))
                assert.ok(e.delay >= Math.floor(base * 0.5) - 1 && e.delay <= Math.min(400, Math.ceil(base * 1.5)), `n=${n} delay=${e.delay}`)
            })
        })

        it('握手通過後指數歸零: 連續3次中斷再連上, 每次排程之attempt皆為1', async function() {
            let s = await srv()
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let c = tr.client(await openClient(s.url))
            for (let i = 0; i < 3; i++) {
                let ev = waitEvent(c.wo, 'connReconnect')
                killConns(s.port)
                await ev
                assert.strictEqual(await c.wo.execute('echo', i), i)
            }
            let sched = c.traces.evs.filter((e) => e.type === 'reconnect-schedule')
            assert.deepStrictEqual(sched.map((e) => e.attempt), [1, 1, 1])
        })

        it('停用重連(reconnection:false)而首次連線失敗: 即終止, 不排程', async function() {
            let port = await getFreePort()
            let c = cli(`ws://127.0.0.1:${port}`, { reconnection: false })
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
            assert.deepStrictEqual(c.errors, ['disconnected'])
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
        })
    })

    describe('舊連線之遲到事件被丟棄(補正8)', function() {

        //capture, 攔截用戶端之ws實例所掛之監聽(以客戶端網址辨識), 供其後模擬舊連線之遲到事件
        function capture(urlPart) {
            let socks = []
            let ori = WebSocket.prototype.on
            WebSocket.prototype.on = function(ev, fn) {
                if (this._isServer === false && typeof this.url === 'string' && this.url.includes(urlPart)) {
                    let rec = socks.find((x) => x.ws === this)
                    if (!rec) {
                        rec = { ws: this, on: {} }
                        socks.push(rec)
                    }
                    rec.on[ev] = fn
                }
                return ori.call(this, ev, fn)
            }
            return {
                socks,
                restore: () => {
                    WebSocket.prototype.on = ori
                },
            }
        }

        it('重連後, 舊連線遲到之close(4002)、message(畸形框、hello、partial expired)、open皆被丟棄: 新連線不受影響(無connClose、無error、無違規、呼叫照常)', async function() {
            let f = await fake((peer) => {
                peer.waitControl('hello').then(() => {}, () => {})
            })
            let cap = capture(`:${f.port}`)
            tr.onEnd(() => cap.restore())
            let c = cli(f.url)
            await waitEvent(c.wo, 'connOpen')
            f.conns[0].close(4001, 'disconnected by server')
            await waitEvent(c.wo, 'connReconnect')
            assert.strictEqual(cap.socks.length, 2)
            let old = cap.socks[0]
            assert.notStrictEqual(old.ws, cap.socks[1].ws)
            let closes = []
            c.wo.on('connClose', (r) => closes.push(r))
            let mark = c.traces.evs.length
            let hellos = f.conns[1].frames.filter((x) => x.kind === 'control' && x.obj.t === 'hello').length
            //舊連線之遲到事件(同ws傳給監聽之引數形狀)
            old.on.message.call(old.ws, Buffer.from('text'), false) //文字框
            old.on.message.call(old.ws, Buffer.from([9, 9]), true) //未知種類
            old.on.message.call(old.ws, Buffer.from([3, ...Buffer.from(JSON.stringify({ t: 'hello', v: 3, chunkBytes: 16384, maxMessageBytes: 1 }))]), true)
            old.on.message.call(old.ws, Buffer.from([3, ...Buffer.from(JSON.stringify({ t: 'partial expired', id: 'x' }))]), true)
            old.on.close.call(old.ws, 4002, Buffer.from('permission denied'))
            old.on.close.call(old.ws, 4003, Buffer.from('protocol error'))
            if (old.on.open) {
                old.on.open.call(old.ws)
            }
            //新連線仍可用
            let pm = c.wo.execute('f', 1)
            let ch = await f.conns[1].waitFrame((x) => x.kind === 'chunk')
            assert.ok(ch)
            assert.strictEqual(c.traces.evs.slice(mark).filter((e) => e.type === 'protocol-violation').length, 0)
            assert.deepStrictEqual(closes, [])
            assert.deepStrictEqual(c.errors, ['disconnected by server']) //僅4001當時之一則, 無遲到事件造成之新error
            assert.strictEqual(f.conns[1].frames.filter((x) => x.kind === 'control' && x.obj.t === 'hello').length, hellos, '舊open不得再送hello')
            f.conns[1].sendEnv({ t: 'res', state: 'success', output: 'ok' }, { id: ch.meta.id })
            assert.strictEqual(await pm, 'ok')
        })

        it('握手逾時而被轉接層結束之連線, 其遲到之close(1006)與message不影響其後重連成功之連線', async function() {
            let f = await fake(() => {}, { autoHello: false })
            let cap = capture(`:${f.port}`)
            tr.onEnd(() => cap.restore())
            let c = cli(f.url, { ackTimeoutMs: 1000 })
            await c.traces.wait((e) => e.type === 'connect-timeout')
            let peer2 = await f.waitConn(2)
            await peer2.waitControl('hello')
            peer2.serverHello()
            await waitEvent(c.wo, 'connOpen')
            let old = cap.socks[0]
            let closes = []
            c.wo.on('connClose', (r) => closes.push(r))
            old.on.close.call(old.ws, 1006, Buffer.from(''))
            old.on.message.call(old.ws, Buffer.from([3, ...Buffer.from(JSON.stringify({ t: 'hello', v: 2, chunkBytes: 16384, maxMessageBytes: 1 }))]), true)
            assert.deepStrictEqual(closes, [])
            assert.deepStrictEqual(c.errors, ['can not connect']) //只為第一次之握手逾時, 遲到事件不另計
            let pm = c.wo.execute('f', 1)
            let ch = await peer2.waitFrame((x) => x.kind === 'chunk')
            peer2.sendEnv({ t: 'res', state: 'success', output: 5 }, { id: ch.meta.id })
            assert.strictEqual(await pm, 5)
        })
    })

    describe('用戶端傳輸之送出失敗與核心主動關閉之記帳', function() {

        it('ws.send拋錯: 該次呼叫立即以disconnected落定(回報未送出, 不誤判為已送出而空等ack逾時), 連線與其後之呼叫不受影響', async function() {
            let s = await srv()
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let c = cli(s.url, { ackTimeoutMs: 5000 })
            await waitEvent(c.wo, 'connOpen')
            let oriSend = WebSocket.prototype.send
            let armed = true
            WebSocket.prototype.send = function(data, ...rest) {
                if (armed && this._isServer === false) {
                    armed = false //只擋第一次(用戶端之資料片), 其後照常
                    throw new Error('send boom')
                }
                return oriSend.call(this, data, ...rest)
            }
            tr.onEnd(() => {
                WebSocket.prototype.send = oriSend
            })
            let t0 = Date.now()
            let r = await c.wo.execute('f', 1).then(() => 'resolved', (e) => e)
            assert.strictEqual(r, 'disconnected')
            assert.ok(Date.now() - t0 < 3000, `落定耗時 ${Date.now() - t0}ms(不得等到ackTimeoutMs之5000ms)`)
            assert.strictEqual(armed, false, '本案確實攔到一次送出')
            assert.strictEqual(await c.wo.execute('f', 2), 2)
        })

        it('握手期間核心因違規累計(3次)永久關閉而對端不回關閉框: 握手期限計時器隨即清除, 其後不發connect-timeout', async function() {
            //對端送3個文字框後停止讀取(不回關閉框): 用戶端之連線物件在關閉交握完成之前(至多5秒之強制中斷)仍存在, 握手期限計時器若未於核心關閉時清除即會於ackTimeoutMs屆至
            let f = await fake((peer) => {
                for (let i = 0; i < 3; i++) {
                    peer.sendText('x')
                }
                peer.ws._socket.pause()
            }, { autoHello: false })
            let c = cli(f.url, { ackTimeoutMs: 1000, reconnection: false })
            await waitEvent(c.wo, 'error', (m) => m === 'protocol error')
            await new Promise((resolve) => setTimeout(resolve, 1300)) //否定斷言之觀察窗: 計時器依到期序觸發, 握手期限之計時器必先於本計時器
            assert.strictEqual(c.traces.evs.filter((e) => e.type === 'connect-timeout').length, 0)
            assert.ok(!c.logs.some((l) => l.label === 'handshake timeout'))
            f.conns[0].terminate() //收尾: 對端結束連線, 用戶端之關閉強制中斷計時器由close事件清除(tracker於收尾時等其清空)
        })
    })

    describe('伺服端: 連線清單與用戶端離線', function() {

        it('傳輸層被毀(TCP RST): 連線自清單移除, 伺服器存活, 其他連線不受影響', async function() {
            let s = await srv()
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let a = await wireClient(s.port)
            tr.onEnd(() => a.terminate())
            await a.hello()
            let c = tr.client(await openClient(s.url))
            await waitConns(s, (x) => x.length === 2)
            a.ws._socket.destroy()
            await waitConns(s, (x) => x.length === 1)
            assert.strictEqual(await c.wo.execute('echo', 3), 3)
        })

        it('同一伺服器同時多條連線: connChange依序為1、2、3、2、1、0, id各不相同', async function() {
            let s = await srv()
            let seen = []
            s.wo.on('connChange', (ids) => seen.push(ids.length))
            let ps = []
            for (let i = 0; i < 3; i++) {
                let p = await wireClient(s.port)
                tr.onEnd(() => p.terminate())
                await p.hello()
                ps.push(p)
            }
            assert.strictEqual(new Set(s.conn.ids).size, 3)
            for (let p of ps) {
                p.close(1000, 'bye')
                await p.waitClose()
            }
            await waitConns(s, (x) => x.length === 0)
            assert.deepStrictEqual(seen, [1, 2, 3, 2, 1, 0])
        })
    })
})
