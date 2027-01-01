import assert from 'assert'
import http from 'http'
import util from 'util'
import WebSocket, { WebSocketServer } from 'ws'
import { startServer, newClient, waitEvent, waitConns, portFree, killConns, createTracker } from './tools/harness.mjs'
import { wireClient, startFake } from './tools/peer.mjs'
import { getFreePort } from './tools/net.mjs'
import { loadFaulty } from './tools/faultLoad.mjs'
import { fault, clearFaults } from './tools/faultCore.mjs'


//轉接層之故障隔離(規則帳本〈故障隔離〉): 核心入口或傳輸物件非預期同步拋錯時, 不使行程結束、不跳過轉接層之收尾(清理、重連排程、關閉連線、關埠)、不外洩到呼叫端.
//核心之拋錯以faultCore之接縫注入(只換帶'?wcvfault'之src模組), 傳輸物件之拋錯以暫換原型方法注入(案後還原)
describe('api-fault', function() {
    this.timeout(60000)

    let SF = null
    let CF = null
    before(async () => {
        SF = await loadFaulty('WConverwsServer')
        CF = await loadFaulty('WConverwsClient')
    })

    let restores = []
    let tr = createTracker()
    beforeEach(() => {
        clearFaults()
        tr.begin()
    })
    afterEach(async function() {
        clearFaults()
        for (let r of restores.splice(0).reverse()) {
            r()
        }
        try {
            await tr.end()
        }
        catch (err) {
            if (this.currentTest.state === 'passed') {
                throw err //案內通過者之收尾失敗(殘留)照報; 案內已失敗者不另記, 以免鉤子失敗中止其後各案
            }
        }
    })

    //patch, 暫換原型方法(案後還原)
    function patch(obj, key, make) {
        let ori = obj[key]
        let own = Object.prototype.hasOwnProperty.call(obj, key)
        obj[key] = make(ori)
        restores.push(() => {
            if (own) {
                obj[key] = ori
            }
            else {
                delete obj[key]
            }
        })
    }

    async function srv(opt) {
        let s = tr.server(await startServer(opt, SF))
        assert.strictEqual(s.ok, true)
        return s
    }

    async function peerOf(s, o) {
        let p = await wireClient(s.port, o)
        tr.onEnd(() => p.terminate())
        return p
    }

    async function fake(onConn = () => {}, opt = {}) {
        let f = await startFake(onConn, opt)
        tr.onEnd(() => f.close())
        return f
    }

    function cli(url, opt) {
        return tr.client(newClient(url, opt, CF))
    }

    //logged, 診斷輸出含該標籤
    let logged = (x, label) => x.logs.some((l) => l.label === label)

    //detailHas, 該標籤之診斷輸出之細節(funLog第3引數)含該拋錯之訊息: 只有標籤而無成因者無從追查
    let detailHas = (x, label, text) => x.logs.some((l) => l.label === label && util.inspect(l.detail).includes(text))

    //captureConsole, 無funLog時診斷寫console: 收集各通道之呼叫(案後還原)
    function captureConsole() {
        let lines = { error: [], warn: [], log: [] }
        for (let m of Object.keys(lines)) {
            patch(console, m, () => (...args) => {
                lines[m].push(args)
            })
        }
        return lines
    }

    //labelBox, 以funLog等某診斷標籤出現(事件同步; 防懸置上限用真實計時器)
    function labelBox(label) {
        let hit = null
        let seen = new Promise((resolve) => {
            hit = resolve
        })
        return {
            funLog: (l) => {
                if (l === label) {
                    hit()
                }
            },
            wait: () => new Promise((resolve, reject) => {
                let t = setTimeout(() => reject(new Error(`diag label not seen: ${label}`)), 10000)
                seen.then(() => {
                    clearTimeout(t)
                    resolve()
                })
            }),
        }
    }

    //nextTick, 等下一個(自呼叫起新出現之)心跳觀察事件
    function nextTick(s) {
        let mark = s.traces.evs.length
        return s.traces.wait((e) => e.type === 'heartbeat-tick' && s.traces.evs.indexOf(e) >= mark)
    }

    //get, 一般http請求(不升級); 回傳狀態碼, 連線被中斷者reject
    function get(port) {
        return new Promise((resolve, reject) => {
            let req = http.get({ host: '127.0.0.1', port, path: '/', agent: false }, (res) => {
                res.resume()
                res.on('end', () => resolve(res.statusCode))
            })
            req.on('error', reject)
            req.setTimeout(5000, () => req.destroy(new Error('no response')))
        })
    }

    describe('伺服端', function() {

        it('stop(): 核心stopSessions拋錯時仍resolve, 發error(stop failed), 其後之推送仍拒、連線以4001關閉、心跳計時器清除、埠釋放', async function() {
            let s = await srv({ heartbeatMs: 1000 })
            let p = await peerOf(s)
            await p.hello()
            let [id] = s.conn.ids
            let f = fault('ss.stopSessions')
            let pm = s.wo.stop()
            await assert.rejects(s.wo.pushAll(1), (e) => e === 'disconnected') //會期未能結束: 由轉接層擋下
            await assert.rejects(s.wo.pushTo(id, 1), (e) => e === 'disconnected')
            await pm
            assert.strictEqual(f.hits, 1)
            assert.deepStrictEqual(s.errors, ['stop failed'])
            assert.ok(detailHas(s, 'stop failed', 'injected fault: ss.stopSessions'))
            let ci = await p.waitClose()
            assert.strictEqual(ci.code, 4001)
            assert.strictEqual(await portFree(s.port), true)
        })

        it('stop(): 排乾階段(關閉各連線並等其完成)拋錯時仍resolve, 發error(stop failed), 其餘連線被中斷、埠釋放', async function() {
            let s = await srv()
            let p = await peerOf(s)
            await p.hello()
            let n = 0
            patch(WebSocket.prototype, 'once', (ori) => function(ev, fn) {
                if (ev === 'close' && this._isServer && n === 0) {
                    n += 1
                    throw new Error('injected fault: ws.once')
                }
                return ori.call(this, ev, fn)
            })
            await s.wo.stop()
            assert.strictEqual(n, 1)
            assert.deepStrictEqual(s.errors, ['stop failed'])
            await p.waitClose()
            assert.strictEqual(await portFree(s.port), true)
        })

        it('stop(): 中斷殘餘連線前之再列舉拋錯時仍resolve, 發error(stop failed), http伺服器照樣關閉、埠釋放', async function() {
            let clients = null
            Object.defineProperty(WebSocketServer.prototype, 'clients', {
                configurable: true,
                set(v) {
                    clients = v
                    Object.defineProperty(this, 'clients', { value: v, writable: true, configurable: true, enumerable: true })
                },
                get() {
                    return undefined
                },
            })
            let s = null
            try {
                s = await srv()
            }
            finally {
                delete WebSocketServer.prototype.clients
            }
            let p = await peerOf(s)
            await p.hello()
            let n = 0
            clients[Symbol.iterator] = function() {
                n += 1
                if (n === 2) {
                    throw new Error('injected fault: clients')
                }
                return Set.prototype[Symbol.iterator].call(this)
            }
            await s.wo.stop()
            assert.strictEqual(n, 2)
            assert.deepStrictEqual(s.errors, ['stop failed'])
            assert.strictEqual(await portFree(s.port), true)
        })

        it('核心emit拋錯: stop()之錯誤通報不使stop()拒絕, 只進診斷', async function() {
            let s = await srv()
            let f = fault('ss.emit')
            fault('ss.stopSessions')
            await s.wo.stop()
            assert.strictEqual(f.hits, 1)
            assert.ok(detailHas(s, 'emit failed', 'injected fault: ss.emit'))
            assert.strictEqual(await portFree(s.port), true)
        })

        it('核心emit拋錯: ws框錯誤之通報不使行程結束, 伺服器續用', async function() {
            let s = await srv()
            let p = await peerOf(s)
            await p.hello()
            let f = fault('ss.emit')
            p.ws._socket.write(Buffer.from([0x82, 0x01, 0x00])) //未遮罩之用戶端框: ws判為框錯誤
            await p.waitClose()
            assert.strictEqual(f.hits, 1)
            assert.ok(logged(s, 'emit failed'))
            let p2 = await peerOf(s)
            assert.strictEqual((await p2.hello()).t, 'hello')
        })

        it('連線關閉時核心onClose拋錯: 不使行程結束, 該連線仍自連線表清除, 伺服器續用', async function() {
            let s = await srv({ heartbeatMs: 1000 })
            let p = await peerOf(s)
            await p.hello()
            let f = fault('h.onClose')
            p.close(1000)
            await p.waitClose()
            let tk = await nextTick(s)
            assert.strictEqual(f.hits, 1)
            assert.strictEqual(tk.count, 0)
            assert.ok(logged(s, 'close failed'))
            let p2 = await peerOf(s)
            assert.strictEqual((await p2.hello()).t, 'hello')
            await s.wo.stop() //核心未收到onClose之狀態由stopSessions清除
        })

        it('心跳掃描時核心connIds拋錯: 不使行程結束, 該次只略過控制框ping, 其後之間隔照常', async function() {
            let s = await srv({ heartbeatMs: 1000 })
            let p = await peerOf(s)
            await p.hello()
            let f = fault('ss.connIds')
            await nextTick(s)
            assert.strictEqual(f.hits, 1)
            assert.ok(logged(s, 'sweep failed'))
            await p.waitControl('ping')
            assert.strictEqual(p.isClosed(), false)
        })

        it('連線數上限之判定(核心admitConn)拋錯: 該次升級回503而不放行, 診斷含成因, 行程存活, 其後之連線照常', async function() {
            let s = await srv()
            let f = fault('ss.admitConn')
            await assert.rejects(peerOf(s), (err) => err.message === 'Unexpected server response: 503')
            assert.strictEqual(f.hits, 1)
            assert.ok(detailHas(s, 'admit failed', 'injected fault: ss.admitConn'))
            assert.deepStrictEqual(s.errors, [])
            let p2 = await peerOf(s)
            assert.strictEqual((await p2.hello()).t, 'hello')
        })

        it('連線建立中於登記之後非預期拋錯: 該連線被中斷、不留於連線表、核心之握手期限清除, 其後之連線照常', async function() {
            let s = await srv({ heartbeatMs: 1000, ackTimeoutMs: 1000 })
            let n = 0
            patch(WebSocket.prototype, 'on', (ori) => function(ev, fn) {
                if (ev === 'pong' && this._isServer && n === 0) {
                    n += 1
                    throw new Error('injected fault: ws.on')
                }
                return ori.call(this, ev, fn)
            })
            let p = await peerOf(s)
            await p.waitClose()
            assert.strictEqual(n, 1)
            assert.ok(logged(s, 'connection failed'))
            let tk = await nextTick(s)
            assert.strictEqual(tk.count, 0)
            await nextTick(s) //越過ackTimeoutMs: 核心之握手期限若未清除會發hello-timeout
            assert.ok(!s.traces.evs.some((e) => e.type === 'hello-timeout' || e.type === 'heartbeat-timeout'))
            assert.deepStrictEqual(s.errors, [])
            let p2 = await peerOf(s)
            assert.strictEqual((await p2.hello()).t, 'hello')
        })

        it('非升級http請求回覆426失敗(writeHead拋錯): 只中斷該請求, 行程存活, 其後之請求仍回426', async function() {
            let s = await srv()
            let n = 0
            patch(http.ServerResponse.prototype, 'writeHead', (ori) => function(...args) {
                if (n === 0) {
                    n += 1
                    throw new Error('injected fault: writeHead')
                }
                return ori.apply(this, args)
            })
            await assert.rejects(get(s.port), (err) => err.code === 'ECONNRESET')
            assert.ok(detailHas(s, 'http failed', 'injected fault: writeHead'))
            assert.strictEqual(await get(s.port), 426)
        })

        it('無funLog時: 轉接層之故障診斷寫console.error(非console.log)', async function() {
            let port = await getFreePort() //無funLog時取不到系統配發之埠
            let lines = captureConsole()
            let wo = new SF({ port, host: '127.0.0.1' })
            tr.server({ wo, port: null, conn: { ids: [] }, traces: { evs: [] } }) //收尾用: 停止伺服器
            assert.strictEqual(await wo.ready, true)
            let n = 0
            patch(http.ServerResponse.prototype, 'writeHead', (ori) => function(...args) {
                if (n === 0) {
                    n += 1
                    throw new Error('injected fault: writeHead')
                }
                return ori.apply(this, args)
            })
            await assert.rejects(get(port))
            fault('ss.stopSessions')
            fault('ss.emit')
            await wo.stop()
            assert.deepStrictEqual(lines.error.map((a) => a[0]), ['http failed', 'stop failed', 'emit failed'])
            assert.strictEqual(await portFree(port), true)
        })

    })

    describe('用戶端', function() {

        it('close(): 核心close拋錯時不同步拋錯而回傳resolve之Promise, 現行連線照樣關閉、不重連', async function() {
            let s = await srv()
            let c = cli(s.url)
            await waitEvent(c.wo, 'connOpen')
            await waitConns(s, (ids) => ids.length === 1)
            let f = fault('cs.close')
            let pm = c.wo.close()
            assert.ok(pm instanceof Promise, 'close()回傳Promise')
            await pm
            assert.strictEqual(f.hits, 1)
            assert.ok(detailHas(c, 'close failed', 'injected fault: cs.close'))
            await waitConns(s, (ids) => ids.length === 0)
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
        })

        it('終止時核心shutdown拋錯: 仍發error(disconnected); 其後close()(以終態再呼叫shutdown)不拋錯而resolve', async function() {
            let s = await srv()
            let c = cli(s.url, { reconnection: false })
            await waitEvent(c.wo, 'connOpen')
            let f = fault('cs.shutdown', 2)
            let errored = waitEvent(c.wo, 'error', (m) => m === 'disconnected')
            killConns(s.port)
            await errored
            await c.wo.close()
            assert.strictEqual(f.hits, 2)
            assert.strictEqual(c.logs.filter((l) => l.label === 'shutdown failed').length, 2, '終止與close()兩處各記一次')
        })

        it('終止時核心emit拋錯: 不外洩到事件發射端, close()仍resolve', async function() {
            let s = await srv()
            let c = cli(s.url, { reconnection: false })
            await waitEvent(c.wo, 'connOpen')
            let f = fault('cs.emit')
            let gone = waitEvent(s.wo, 'connChange', (ids) => ids.length === 0)
            let closed = waitEvent(c.wo, 'connClose')
            killConns(s.port)
            await closed
            await gone
            assert.strictEqual(f.hits, 1)
            assert.ok(logged(c, 'emit failed'))
            await c.wo.close()
        })

        it('傳輸中斷時核心onDisconnect拋錯: 重連照常排定並重新連上', async function() {
            let s = await srv()
            let c = cli(s.url)
            await waitEvent(c.wo, 'connOpen')
            await waitConns(s, (ids) => ids.length === 1)
            let f = fault('cs.onDisconnect')
            let gone = waitEvent(s.wo, 'connChange', (ids) => ids.length === 0)
            killConns(s.port)
            await c.traces.wait((e) => e.type === 'reconnect-schedule')
            await gone
            await waitConns(s, (ids) => ids.length === 1)
            assert.strictEqual(f.hits, 1)
            assert.ok(logged(c, 'disconnect failed'))
        })

        it('收到4001(伺服器停止)時核心onDisconnect拋錯: 重連照常排定', async function() {
            let s = await srv()
            let c = cli(s.url)
            await waitEvent(c.wo, 'connOpen')
            let f = fault('cs.onDisconnect')
            await s.wo.stop()
            await c.traces.wait((e) => e.type === 'reconnect-schedule')
            assert.strictEqual(f.hits, 1)
            assert.ok(logged(c, 'disconnect failed'))
        })

        it('連不上時核心onConnectFail拋錯: 診斷含成因, 重連照常排定並連上', async function() {
            let port = await getFreePort()
            let f = fault('cs.onConnectFail')
            let c = cli(`ws://127.0.0.1:${port}`)
            await c.traces.wait((e) => e.type === 'reconnect-schedule')
            assert.strictEqual(f.hits, 1)
            assert.ok(detailHas(c, 'connect fail failed', 'injected fault: cs.onConnectFail'))
            let s = await srv({ port })
            await waitConns(s, (ids) => ids.length === 1)
        })

        it('close()而對端不回關閉框: 先等對端, 滿5秒才強制中斷傳輸(不立即中斷, 亦不留置)', async function() {
            let f0 = await fake()
            let c = cli(f0.url)
            await waitEvent(c.wo, 'connOpen')
            let cut = new Promise((resolve, reject) => {
                let t = setTimeout(() => reject(new Error('transport not terminated')), 15000) //防懸置上限
                patch(WebSocket.prototype, 'terminate', (ori) => function() {
                    if (!this._isServer) {
                        clearTimeout(t)
                        resolve(performance.now())
                    }
                    return ori.call(this)
                })
            })
            f0.conns[0].ws._socket.pause() //對端停止讀取: 收不到關閉框, 故不回
            let t0 = performance.now()
            await c.wo.close()
            let ms = await cut - t0
            assert.ok(ms > 4900, `terminated after ${ms} ms`)
        })

        it('握手逾時而結束本次連線時核心onDisconnect拋錯: 不使行程結束, 重連照常排定', async function() {
            let f0 = await fake(() => {}, { autoHello: false })
            let f = fault('cs.onDisconnect')
            let c = cli(f0.url, { ackTimeoutMs: 1000 })
            await c.traces.wait((e) => e.type === 'connect-timeout')
            await c.traces.wait((e) => e.type === 'reconnect-schedule')
            assert.strictEqual(f.hits, 1)
            assert.ok(logged(c, 'disconnect failed'))
        })

        it('握手被拒(4002)時核心onDenied拋錯: 不使行程結束, 不重連, close()仍resolve', async function() {
            let s = await srv({ verifyConn: () => false })
            let f = fault('cs.onDenied')
            let box = labelBox('denied failed')
            let c = cli(s.url, { funLog: box.funLog })
            await box.wait()
            assert.strictEqual(f.hits, 1)
            assert.ok(!c.traces.evs.some((e) => e.type === 'reconnect-schedule'))
            await c.wo.close()
        })

        it('永久關閉之核心入口拋錯, 而於其紀錄函數內同步close(): 排隊中之呼叫以原終態落定而非closed', async function() {
            for (let [at, label, exp, o] of [
                ['cs.onDenied', 'denied failed', 'permission denied', { srv: { verifyConn: () => false } }],
                ['cs.shutdown', 'shutdown failed', 'getToken failed', { cli: { getToken: () => 'x'.repeat(20000) } }],
            ]) {
                let s = await srv(o.srv)
                let f = fault(at)
                let c = null
                let n = 0
                c = cli(s.url, {
                    ...o.cli,
                    funLog: (l) => {
                        if (l === label && n === 0) {
                            n++
                            c.wo.close()
                        }
                    }
                })
                await assert.rejects(c.wo.execute('add', {}), (err) => err === exp)
                assert.deepStrictEqual([f.hits, n], [1, 1], at)
            }
        })

        it('收到4003時核心emit拋錯: 仍永久關閉, 在途呼叫以protocol error落定', async function() {
            let f0 = await fake((p) => {
                p.waitFrame((x) => x.kind === 'chunk').then(() => p.close(4003, 'protocol error'), () => {})
            })
            let c = cli(f0.url)
            await waitEvent(c.wo, 'connOpen')
            let f = fault('cs.emit')
            await assert.rejects(c.wo.execute('add', {}), (err) => err === 'protocol error')
            assert.strictEqual(f.hits, 1)
            assert.ok(logged(c, 'emit failed'))
        })

        it('收到4003時核心shutdown拋錯: 不使行程結束, error(protocol error)照發', async function() {
            let f0 = await fake(() => {})
            let c = cli(f0.url)
            await waitEvent(c.wo, 'connOpen')
            let f = fault('cs.shutdown')
            let errored = waitEvent(c.wo, 'error', (m) => m === 'protocol error')
            ;(await f0.waitConn(1)).close(4003, 'protocol error')
            await errored
            await c.wo.close()
            assert.strictEqual(f.hits, 1)
            assert.ok(detailHas(c, 'shutdown failed', 'injected fault: cs.shutdown'))
        })

        for (let [entry, at] of [['cs.hello', '建立連線之前'], ['cs.onConnect', '連上之後']]) {
            it(`核心${entry}拋錯(${at})而本次握手送不出: 診斷hello failed一次, 依退避重連並連上, 排隊中之呼叫照常完成`, async function() {
                let s = await srv()
                s.wo.on('execute', (func, input, pm) => pm.resolve(input))
                let f = fault(entry)
                let c = cli(s.url, { timeout: 10000 })
                assert.strictEqual(await c.wo.execute('f', 'v'), 'v')
                assert.strictEqual(f.hits, 1)
                assert.ok(detailHas(c, 'hello failed', `injected fault: ${entry}`))
                assert.strictEqual(c.traces.evs.filter((e) => e.type === 'reconnect-schedule').length, 1)
                assert.deepStrictEqual(c.traces.evs.filter((e) => e.type === 'connect-failed').map((e) => e.attempt), [1])
                assert.deepStrictEqual(c.errors, ['can not connect']) //握手未完成即中斷
                if (entry === 'cs.hello') {
                    assert.ok(detailHas(c, 'can not connect', `injected fault: ${entry}`)) //尚無傳輸: 連不上之通報帶該拋錯
                }
            })
        }

        for (let [label, at, make] of [
            ['hello failed', '建立連線之前', async () => {
                fault('cs.hello')
                return 'ws://127.0.0.1:1'
            }],
            ['hello failed', '連上之後', async () => {
                let f = await fake()
                fault('cs.onConnect')
                return f.url
            }],
            ['can not create websocket', '建立時', async () => {
                patch(http, 'request', () => () => {
                    throw new Error('injected fault: request') //WebSocket建構子拋錯
                })
                return 'ws://127.0.0.1:1'
            }],
        ]) {
            it(`停用重連而本次連線失敗(${label}, ${at}): 終態disconnected, 診斷與error(disconnected)各一次; 於該診斷之funLog內同步close()者終態不變`, async function() {
                for (let closing of [false, true]) {
                    let url = await make()
                    let ref = {}
                    let labels = []
                    let c = cli(url, {
                        reconnection: false,
                        timeout: 5000, //未落定者以timeout現形, 不懸置至檔內之時限
                        funLog: (l) => {
                            labels.push(l)
                            if (closing && l === label) {
                                ref.wo.close()
                            }
                        },
                    })
                    ref.wo = c.wo
                    await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
                    await assert.rejects(c.wo.execute('g', 1), (e) => e === 'disconnected')
                    assert.deepStrictEqual(labels, closing ? [label] : [label, 'disconnected'])
                    assert.deepStrictEqual(c.errors, closing ? [] : ['disconnected'])
                }
            })

            it(`無funLog時: 本次連線失敗(${label}, ${at})之診斷寫console.error, 不寫其他等級`, async function() {
                let url = await make()
                let lines = captureConsole()
                let c = cli(url, { reconnection: false, funLog: null })
                await assert.rejects(c.wo.execute('f', 1), (e) => e === 'disconnected')
                assert.deepStrictEqual(lines.error.map((a) => a[0]), [label, 'disconnected'])
                assert.deepStrictEqual([lines.warn, lines.log], [[], []])
            })
        }

        it('無funLog時: 用戶端之故障診斷寫console.error(非console.log)', async function() {
            let s = await srv()
            let lines = captureConsole()
            let c = cli(s.url, { reconnection: false, funLog: null })
            await waitEvent(c.wo, 'connOpen')
            fault('cs.shutdown')
            fault('cs.emit')
            let gone = waitEvent(s.wo, 'connChange', (ids) => ids.length === 0)
            let closed = waitEvent(c.wo, 'connClose')
            killConns(s.port)
            await closed
            await gone
            await c.wo.close()
            let labels = lines.error.map((a) => a[0])
            assert.ok(labels.includes('shutdown failed') && labels.includes('emit failed'), util.inspect(labels))
        })

    })

})
