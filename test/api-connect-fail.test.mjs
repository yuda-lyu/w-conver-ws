import assert from 'assert/strict'
import { startServer, newClient, openClient, waitEvent, createTracker, killConns } from './tools/harness.mjs'
import { startFake } from './tools/peer.mjs'
import { getFreePort } from './tools/net.mjs'
import { startStatus, startSilent } from './tools/badServer.mjs'


//連不上之通知: 每次建立連線失敗發觀察事件connect-failed({ attempt, status }); 每一段連不上之期間只發一次error('can not connect'), 握手通過後重新計;
//已有確定原因而永久關閉者維持原有之通知, 不多發
describe('api-connect-fail', function() {
    this.timeout(60000)

    let MSG = 'can not connect'

    let tr = createTracker()
    beforeEach(() => tr.begin())
    afterEach(async () => {
        await tr.end()
    })

    async function srv(opt) {
        let s = tr.server(await startServer(opt))
        assert.equal(s.ok, true)
        return s
    }

    //bad, 造出一個連不上之對端
    let bads = {
        refused: async () => ({ url: `ws://127.0.0.1:${await getFreePort()}` }),
        401: () => startStatus(401),
        503: () => startStatus(503),
        silent: () => startSilent(),
        cut: async () => startFake((p) => p.terminate(), { autoHello: false }), //升級後, 握手通過前中斷
    }
    async function bad(name) {
        let f = await bads[name]()
        if (f.close) {
            tr.onEnd(() => f.close())
        }
        return f
    }

    let cli = (url, opt) => tr.client(newClient(url, opt))
    let fails = (c) => c.traces.evs.filter((e) => e.type === 'connect-failed')
    let plain = (list) => list.map(({ type, ...x }) => ({ ...x }))
    let notes = (c) => c.logs.filter((l) => l.label === MSG)
    let waitFail = (c, n) => c.traces.wait((e) => e.type === 'connect-failed' && e.attempt === n)
    let started = (c) => c.traces.evs.filter((e) => e.type === 'connect-start' || e.type === 'reconnect-schedule').length

    //settle, 同步可讀之落定狀態
    function settle(pm) {
        let o = { state: 'pending', value: undefined }
        pm.then((v) => Object.assign(o, { state: 'resolved', value: v }), (e) => Object.assign(o, { state: 'rejected', value: e }))
        return o
    }

    describe('持續重試', function() {

        for (let [name, status, opt] of [['refused'], [401, 401], [503, 503], ['silent', undefined, { ackTimeoutMs: 1000 }], ['cut']]) {

            it(`${name}: 每次失敗發connect-failed(次數遞增${status ? `, 狀態碼${status}` : ', 無狀態碼'}), error與診斷各只一次, 等候中之呼叫不落定`, async function() {
                let f = await bad(name)
                let order = []
                let c = cli(f.url, {
                    ...opt,
                    getToken: () => 'tok-zz-secret',
                    funLog: (label, safe, detail) => {
                        order.push(`log:${label}`)
                        c.logs.push({ label, safe, detail })
                    },
                })
                c.wo.on('error', (m) => order.push(`error:${m}`))
                let pm = settle(c.wo.execute('f', 1))
                await waitFail(c, 3)
                assert.deepEqual(plain(fails(c)), [1, 2, 3].map((attempt) => status ? { attempt, status } : { attempt }))
                assert.deepEqual(c.errors, [MSG])
                assert.equal(notes(c).length, 1)
                assert.deepEqual(order.filter((x) => x.endsWith(MSG)), [`log:${MSG}`, `error:${MSG}`], '先診斷後事件')
                assert.equal(pm.state, 'pending')
                //觀察事件不含位址與權杖
                let text = JSON.stringify(c.traces.evs)
                assert.ok(!text.includes('127.0.0.1') && !text.includes('tok-zz-secret'), text)
                //原有之觀察事件維持
                assert.ok(c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
                assert.equal(c.traces.evs.some((e) => e.type === 'connect-timeout'), name === 'silent')
                await c.wo.close()
                assert.deepEqual({ ...pm }, { state: 'rejected', value: 'closed' })
                assert.deepEqual(c.errors, [MSG])
            })

        }

        it('診斷之細節含原錯誤而固定部分不含', async function() {
            let f = await bad(503)
            let c = cli(f.url)
            await waitEvent(c.wo, 'error', (m) => m === MSG)
            let [l] = notes(c)
            assert.match(String(l.detail && l.detail.message ? l.detail.message : JSON.stringify(l.detail)), /503/)
            assert.ok(!JSON.stringify([l.label, l.safe === undefined ? null : l.safe]).includes('503'))
        })

    })

    describe('期間', function() {

        it('伺服器後來才啟動: 自動連上, 排隊之呼叫完成; 不再發error', async function() {
            let port = await getFreePort()
            let c = cli(`ws://127.0.0.1:${port}`)
            let pm = c.wo.execute('f', 'x')
            await waitFail(c, 2)
            let s = await srv({ port })
            s.wo.on('execute', (func, input, p) => p.resolve(input))
            assert.equal(await pm, 'x')
            assert.deepEqual(c.errors, [MSG])
            assert.equal(notes(c).length, 1)
        })

        it('伺服器停止後再啟動: 中斷當下不發, 其後第一次重連失敗才發; 恢復後再停止者重新計次並再發一次', async function() {
            let port = await getFreePort()
            let c = null
            for (let round = 1; round <= 2; round++) {
                let s = await srv({ port })
                s.wo.on('execute', (func, input, p) => p.resolve(input))
                if (c === null) {
                    c = tr.client(await openClient(s.url))
                    c.closes = []
                    c.at = []
                    c.wo.on('connClose', (r) => {
                        c.closes.push(r)
                        c.at.push(c.errors.filter((e) => e === MSG).length) //中斷當下已發之次數
                    })
                }
                else {
                    await waitEvent(c.wo, 'connOpen')
                }
                let n = fails(c).length
                assert.equal(await c.wo.execute('f', round), round)
                await s.wo.stop()
                await c.traces.wait(() => fails(c).length >= n + 2) //以觀察事件逐筆重查
                assert.deepEqual(fails(c).slice(n, n + 2).map((e) => e.attempt), [1, 2])
                assert.equal(c.errors.filter((e) => e === MSG).length, round)
            }
            assert.deepEqual(c.at, [0, 1])
            assert.deepEqual(c.closes, ['disconnected by server', 'disconnected by server'])
            let s = await srv({ port })
            s.wo.on('execute', (func, input, p) => p.resolve(input))
            assert.equal(await c.wo.execute('f', 'back'), 'back')
        })

        it('已連上而中斷, 第一次重連即成功者: 不發connect-failed與該error, connClose照舊', async function() {
            let s = await srv()
            let c = tr.client(await openClient(s.url))
            let closes = []
            c.wo.on('connClose', (r) => closes.push(r))
            let reopened = waitEvent(c.wo, 'connOpen')
            killConns(s.port)
            await reopened
            assert.deepEqual(closes, ['disconnected'])
            assert.deepEqual(fails(c), [])
            assert.deepEqual(c.errors, [])
        })

        it('握手通過前中斷而與連線被拒交錯者屬同一段期間: 次數延續, error只一次', async function() {
            let f = await startFake((p) => p.terminate(), { autoHello: false })
            let c = cli(f.url)
            await waitFail(c, 2)
            await f.close()
            await waitFail(c, 4)
            assert.deepEqual(fails(c).slice(0, 4).map((e) => e.attempt), [1, 2, 3, 4])
            assert.deepEqual(c.errors, [MSG])
        })

    })

    describe('不再重試者只發原有之通知', function() {

        for (let [name, status, opt] of [['refused'], [401, 401], [503, 503], ['silent', undefined, { ackTimeoutMs: 1000 }], ['cut']]) {
            it(`reconnection:false而首次即連不上(${name}): 只發error(disconnected)一次, 觀察事件一則`, async function() {
                let f = await bad(name)
                let c = cli(f.url, { ...opt, reconnection: false })
                await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
                assert.deepEqual(c.errors, ['disconnected'])
                assert.deepEqual(plain(fails(c)), [status ? { attempt: 1, status } : { attempt: 1 }])
                assert.equal(notes(c).length, 0)
                assert.equal(started(c), 0)
            })
        }

        it('次數用盡: 期間之始發can not connect一次, 用盡時發disconnected一次', async function() {
            let f = await bad('refused')
            let c = cli(f.url, { reconnectionAttempts: 2 })
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
            assert.deepEqual(c.errors, [MSG, 'disconnected'])
            assert.deepEqual(fails(c).map((e) => e.attempt), [1, 2, 3])
        })

        it('第一次失敗即已用盡(reconnectionAttempts為0, 或中斷後僅有之一次重連失敗): 只發disconnected', async function() {
            let f = await bad('refused')
            let c0 = cli(f.url, { reconnectionAttempts: 0 })
            await assert.rejects(c0.wo.execute('f', 1), (e) => e === 'disconnected')
            assert.deepEqual(c0.errors, ['disconnected'])

            let fake = await startFake(() => {})
            let c = tr.client(await openClient(fake.url, { reconnectionAttempts: 1 }))
            let done = waitEvent(c.wo, 'error', (m) => m === 'disconnected')
            await fake.close()
            await done
            assert.deepEqual(fails(c).map((e) => e.attempt), [1])
            assert.deepEqual(c.errors, ['disconnected'])
        })

        it('已有確定原因而永久關閉者(權杖取得失敗、驗證不過、協定錯誤、版本不合): 不發connect-failed與can not connect', async function() {
            let s = await srv({ verifyConn: () => false })
            let denied = cli(s.url)
            await waitEvent(denied.wo, 'error')

            let token = cli(s.url, {
                getToken: () => {
                    throw new Error('no token')
                },
            })
            await waitEvent(token.wo, 'error')

            let list = [[denied, 'permission denied'], [token, 'getToken failed']]
            for (let [code, reason] of [[4003, 'protocol error'], [4004, 'protocol version mismatch']]) {
                let f = await startFake((p) => p.close(code, 'x'), { autoHello: false })
                tr.onEnd(() => f.close())
                let c = cli(f.url)
                await waitEvent(c.wo, 'error')
                list.push([c, reason])
            }
            for (let [c, reason] of list) {
                await assert.rejects(c.wo.execute('f', 1), (e) => e === reason)
                assert.deepEqual(c.errors, [reason])
                assert.deepEqual(fails(c), [], reason)
                assert.equal(started(c), 0, reason)
            }
        })

        it('連線途中close()者: 不發connect-failed與error', async function() {
            let f = await bad('silent')
            let c = cli(f.url)
            await c.wo.close()
            await assert.rejects(c.wo.execute('f', 1), (e) => e === 'closed')
            assert.deepEqual(fails(c), [])
            assert.deepEqual(c.errors, [])
            assert.deepEqual(c.logs, [])
        })

    })

    describe('通知途中之同步再入', function() {

        for (let [at, errors, logs] of [['trace', [], 0], ['log', [], 1], ['error', [MSG], 1]]) {
            it(`於${at}內同步close(): 不多發、不再重連、終態為closed(殘留之計時器由收尾檢查)`, async function() {
                let f = await bad(503)
                let evs = []
                let labels = []
                let hit = null
                let got = new Promise((resolve) => {
                    hit = resolve
                })
                let cut = (x) => {
                    if (x === at) {
                        c.wo.close()
                        hit()
                    }
                }
                let c = cli(f.url, {
                    onTrace: (e) => {
                        evs.push(e)
                        if (e.type === 'connect-failed') {
                            cut('trace')
                        }
                    },
                    funLog: (label) => {
                        labels.push(label)
                        cut('log')
                    },
                })
                c.wo.on('error', () => cut('error'))
                let pm = settle(c.wo.execute('f', 1))
                await got
                await assert.rejects(c.wo.execute('f', 1), (e) => e === 'closed')
                assert.equal(pm.value, 'closed')
                assert.deepEqual(plain(evs.filter((e) => e.type === 'connect-failed')), [{ attempt: 1, status: 503 }])
                assert.equal(evs.some((e) => e.type === 'reconnect-schedule'), false)
                assert.deepEqual(c.errors, errors)
                assert.equal(labels.length, logs)
                assert.equal(f.count(), 1)
            })
        }

        it('於error內同步execute(): 照排隊政策於連上後完成', async function() {
            let port = await getFreePort()
            let c = cli(`ws://127.0.0.1:${port}`)
            let pm = null
            c.wo.on('error', () => {
                pm = c.wo.execute('f', 'in')
            })
            await waitFail(c, 2)
            let s = await srv({ port })
            s.wo.on('execute', (func, input, p) => p.resolve(input))
            assert.equal(await pm, 'in')
            assert.deepEqual(c.errors, [MSG])
        })

    })

})
