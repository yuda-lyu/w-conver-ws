import assert from 'assert'
import { startServer, newClient, waitEvent, waitConns, createTracker } from './tools/harness.mjs'
import { wireClient, startFake, makeId } from './tools/peer.mjs'
import { frame, rawClient, rawServer } from './tools/net.mjs'
import { spawnChild } from './tools/child.mjs'
import { encodeEnvelope, splitBytes } from 'w-conver-core/src/WConvercr.mjs'


//畸形與敵意輸入(規則帳本〈遠端輸入〉、T3): 對端送出之任何位元組序列不得使行程結束、不得跨連線拼接、不得寫入原型; 協定違規由核心計數與處置.
describe('api-protocol-malformed', function() {
    this.timeout(60000)

    let uncaught = []
    let onUncaught = (e) => uncaught.push(e)
    let tr = createTracker()
    beforeEach(() => {
        uncaught = []
        tr.begin() //基準取於掛上收集器之前(afterEach先移除收集器再比對)
        process.on('uncaughtException', onUncaught)
        process.on('unhandledRejection', onUncaught)
    })
    afterEach(async () => {
        process.off('uncaughtException', onUncaught)
        process.off('unhandledRejection', onUncaught)
        await tr.end()
        assert.deepStrictEqual(uncaught, [], '不得有未捕捉之例外或拒絕')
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

    //envBytes, 封套 → 位元組 → 以chunkBytes切片(供手動送片)
    function envParts(env, chunkBytes) {
        let r = encodeEnvelope(env)
        assert.strictEqual(r.ok, true)
        return splitBytes(r.bytes, chunkBytes)
    }


    describe('敵意之ws框不使伺服器行程結束(1.x W1之保留案; 伺服器於子行程, 行程不結束且離開碼為0)', function() {

        let child = null
        let port = null
        let good = null

        before(async function() {
            child = spawnChild('srvChild.mjs', { opt: { chunkBytes: 16384 } })
            let r = await child.waitFor((e) => e.ev === 'ready')
            port = r.port
            good = await wireClient(port) //長駐之合法連線, 每個敵意案之後都須仍可呼叫
            await good.hello()
        })

        after(async function() {
            if (good) {
                good.terminate()
            }
            let r = await child.quit()
            assert.strictEqual(r.code, 0, '子行程應自行結束且離開碼為0')
        })

        //[名稱, 框, 預期之ws錯誤對應之關閉碼]
        let hostile = [
            ['未遮罩之框(MASK須設定)', frame('hi', { mask: false })],
            ['無效UTF-8之文字框', frame(Buffer.from([0xff, 0xfe, 0xfd, 0xfc]))],
            ['宣告長度超過maxPayload(chunkBytes+128)之框', frame(Buffer.alloc(8), { len: 20000, op: 2 })],
            ['保留位RSV2', frame('x', { rsv: 2 })],
            ['未知之opcode 3', frame('x', { op: 3 })],
            ['分片之控制框(ping之FIN未設)', frame('x', { op: 9, fin: false })],
            ['無效關閉碼之關閉框', frame(Buffer.from([0x03, 0xed]), { op: 8 })],
            ['無起始之延續框', frame('x', { op: 0 })],
        ]

        for (let [name, buf] of hostile) {
            it(`${name}: 該連線被關閉, 發error(protocol error), 行程存活, 長駐連線與新連線照常呼叫`, async function() {
                let n0 = child.count((e) => e.ev === 'error')
                let c = await rawClient(port)
                c.send(buf)
                await child.waitNth((e) => e.ev === 'error', n0)
                assert.strictEqual(child.events.filter((e) => e.ev === 'error')[n0].msg, 'protocol error')
                await c.waitClose()
                c.destroy()
                assert.ok(child.alive(), '伺服器行程不得結束')
                let r = await good.call('echo', 7)
                assert.strictEqual(r.output, 7)
                let g2 = await wireClient(port)
                await g2.hello()
                assert.strictEqual((await g2.call('echo', 8)).output, 8)
                g2.terminate()
            })
        }

        it('連續10條敵意連線(每條皆送未遮罩框)後伺服器仍服務, 每條各發error一次', async function() {
            let n0 = child.count((e) => e.ev === 'error')
            for (let i = 0; i < 10; i++) {
                let c = await rawClient(port)
                c.send(frame('hi', { mask: false }))
                await c.waitClose()
                c.destroy()
            }
            await child.waitFor(() => child.count((e) => e.ev === 'error') >= n0 + 10)
            assert.strictEqual(child.count((e) => e.ev === 'error'), n0 + 10)
            assert.ok(child.alive())
            assert.strictEqual((await good.call('echo', 9)).output, 9)
        })

        it('連線在升級後隨即被對方重置(TCP RST)不使行程結束', async function() {
            let c = await rawClient(port)
            c.sock.resetAndDestroy()
            let g = await wireClient(port)
            await g.hello()
            assert.strictEqual((await g.call('echo', 2)).output, 2)
            g.terminate()
            assert.ok(child.alive())
        })

        it('原型未被寫入(Object.prototype之自有屬性集不變)', async function() {
            child.send({ cmd: 'probe' })
            let e = await child.waitFor((x) => x.ev === 'protoProbe')
            assert.strictEqual(e.same, true)
        })
    })

    describe('超過maxPayload(chunkBytes + 128): ws層立即以1009關閉, 伺服器存活', function() {

        it('一個資料片之酬載比chunkBytes多500位元組: 對端見1009, 伺服器error(protocol error)一次, 不進核心, 其他連線不受影響', async function() {
            let s = await srv({ chunkBytes: 16384 })
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let good = await peerOf(s)
            await good.hello()
            let p = await peerOf(s)
            await p.hello()
            let mark = s.traces.evs.length
            p.sendChunk({ id: 'big', seq: 0, total: 2 }, new Uint8Array(16384 + 500))
            let ci = await p.waitClose()
            assert.strictEqual(ci.code, 1009)
            assert.deepStrictEqual(s.errors, ['protocol error'])
            assert.strictEqual(s.traces.evs.slice(mark).filter((e) => e.type === 'protocol-violation').length, 0, 'ws層關閉不經核心之違規計數')
            assert.strictEqual((await good.call('echo', 1)).output, 1)
        })

        it('恰為chunkBytes之酬載(框長 = chunkBytes + 標頭 ≤ chunkBytes + 128)可通過', async function() {
            let s = await srv({ chunkBytes: 16384 })
            s.wo.on('execute', (func, input, pm) => pm.resolve(input.length))
            let p = await peerOf(s)
            await p.hello({ chunkBytes: 16384 })
            let r = await p.call('len', 'q'.repeat(16000), { chunkBytes: 16384 })
            assert.strictEqual(r.output, 16000)
        })

        it('用戶端收到超過其maxPayload之框: 以1009結束該連線並依退避重連, 不使行程結束; 握手未完成即中斷者以連不上通知', async function() {
            let rs = await rawServer((conn, n) => {
                if (n === 1) {
                    conn.send(frame(Buffer.alloc(8), { op: 2, mask: false, len: 20000 })) //宣告長度超過chunkBytes + 128
                }
            })
            tr.onEnd(() => rs.close())
            let c = tr.client(newClient(`ws://127.0.0.1:${rs.port}`, { chunkBytes: 16384 }))
            await c.traces.wait((e) => e.type === 'ws-error' && e.code === 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH')
            await c.traces.wait((e) => e.type === 'reconnect-schedule')
            assert.deepStrictEqual(c.errors, ['can not connect'])
        })
    })

    describe('用戶端收到敵意之ws框: 不使行程結束, 視為傳輸異常而依退避重連', function() {

        let hostile = [
            ['遮罩之框(伺服端送出之框不得遮罩)', frame('hi', { mask: true }), 'WS_ERR_UNEXPECTED_MASK'],
            ['無效UTF-8之文字框', frame(Buffer.from([0xff, 0xfe, 0xfd, 0xfc]), { mask: false }), 'WS_ERR_INVALID_UTF8'],
            ['保留位RSV2', frame('x', { rsv: 2, mask: false }), 'WS_ERR_UNEXPECTED_RSV_2_3'],
            ['未知之opcode 3', frame('x', { op: 3, mask: false }), 'WS_ERR_INVALID_OPCODE'],
            ['分片之控制框', frame('x', { op: 9, fin: false, mask: false }), 'WS_ERR_EXPECTED_FIN'],
            ['無起始之延續框', frame('x', { op: 0, mask: false }), 'WS_ERR_INVALID_OPCODE'],
        ]

        for (let [name, buf, code] of hostile) {
            it(`${name}: 該連線被結束(trace ws-error ${code}), 重連成功(伺服器見第二次連線), 行程存活`, async function() {
                let rs = null
                rs = await rawServer((conn, n) => {
                    if (n === 1) {
                        conn.send(buf)
                    }
                })
                tr.onEnd(() => rs.close())
                let c = tr.client(newClient(`ws://127.0.0.1:${rs.port}`))
                await c.traces.wait((e) => e.type === 'ws-error' && e.code === code)
                await c.traces.wait((e) => e.type === 'reconnect-schedule')
                let t0 = Date.now()
                while (rs.conns.length < 2 && Date.now() - t0 < 10000) {
                    await new Promise((resolve) => setTimeout(resolve, 20))
                }
                assert.ok(rs.conns.length >= 2, '應重連')
                assert.deepStrictEqual(c.errors, ['can not connect']) //握手未完成即中斷
            })
        }

        it('trace之ws-error只含固定格式之錯誤碼(不含ws之訊息文字)', async function() {
            let rs = await rawServer((conn, n) => {
                if (n === 1) {
                    conn.send(frame('hi', { mask: true }))
                }
            })
            tr.onEnd(() => rs.close())
            let c = tr.client(newClient(`ws://127.0.0.1:${rs.port}`))
            let ev = await c.traces.wait((e) => e.type === 'ws-error')
            assert.deepStrictEqual(Object.keys(ev).sort(), ['code', 'type'])
            assert.match(ev.code, /^[A-Z0-9_]{1,40}$/)
        })
    })

    describe('協定2之畸形資料片: 核心以ack拒收並計違規, 不派發', function() {

        //[名稱, 送出, 預期ack碼]
        let cases = [
            ['seq ≥ total', (p) => p.sendChunk({ id: 'a1', seq: 5, total: 3 }, new Uint8Array(16384)), 'protocol error'],
            ['total為0', (p) => p.sendChunk({ id: 'a2', seq: 0, total: 0 }, new Uint8Array(16384)), 'protocol error'],
            ['大而有限之total(2^32-1)', (p) => p.sendChunk({ id: 'a3', seq: 0, total: 4294967295 }, new Uint8Array(16384)), null],
            ['id含空白(字元不合RE_ID)', (p) => p.send(rawChunk('a b', 0, 1, 10)), 'protocol error'],
            ['id含路徑字元', (p) => p.send(rawChunk('../x', 0, 1, 10)), 'protocol error'],
            ['id為65字元(超過RE_ID上限64)', (p) => p.sendChunk({ id: 'z'.repeat(65), seq: 0, total: 1 }, new Uint8Array(10)), 'protocol error'],
            ['id含非ASCII位元組', (p) => p.send(rawChunk('Ã©', 0, 1, 10)), 'protocol error'],
            ['單片(total 1)而酬載長度為0', (p) => p.sendChunk({ id: 'a4', seq: 0, total: 1 }, new Uint8Array(0)), 'protocol error'],
            ['非末片短於下限', (p) => p.sendChunk({ id: 'a5', seq: 0, total: 2 }, new Uint8Array(100)), 'protocol error'],
        ]

        //rawChunk, 直接組位元組(繞過encodeChunk對id之檢查)
        function rawChunk(id, seq, total, payloadLen) {
            let n = id.length
            let out = new Uint8Array(14 + n + payloadLen)
            let dv = new DataView(out.buffer)
            out[0] = 1
            dv.setUint32(1, 99)
            out[5] = n
            for (let i = 0; i < n; i++) {
                out[6 + i] = id.charCodeAt(i)
            }
            dv.setUint32(6 + n, seq)
            dv.setUint32(10 + n, total)
            return out
        }

        for (let [name, send, code] of cases) {
            it(`${name}: 回負ack${code ? `(${code})` : ''}並計違規, 不發execute, 連線仍可呼叫`, async function() {
                let s = await srv()
                let ex = 0
                s.wo.on('execute', (func, input, pm) => {
                    ex += 1
                    pm.resolve(input)
                })
                let p = await peerOf(s)
                await p.hello()
                let mark = s.traces.evs.length
                send(p)
                await p.until(() => p.acks.length === 1)
                assert.strictEqual(p.acks[0].ok, false)
                if (code) {
                    assert.strictEqual(p.acks[0].code, code)
                }
                assert.strictEqual(s.traces.evs.slice(mark).filter((e) => e.type === 'protocol-violation').length >= 1 || p.acks[0].code === 'message too large', true)
                assert.strictEqual(ex, 0)
                assert.strictEqual((await p.call('echo', 4)).output, 4)
            })
        }

        it('重複之片(同id同seq再送一次): 第二次回負ack, 該訊息不派發', async function() {
            let s = await srv()
            let ex = 0
            s.wo.on('execute', (func, input, pm) => {
                ex += 1
                pm.resolve(1)
            })
            let p = await peerOf(s)
            await p.hello()
            let parts = envParts({ t: 'req', id: 'dup1', func: 'f', input: 'a'.repeat(40000), authorization: 'Bearer x' }, 16384)
            assert.ok(parts.length >= 3)
            p.sendChunk({ id: 'dup1', seq: 0, total: parts.length }, parts[0], 11)
            p.sendChunk({ id: 'dup1', seq: 0, total: parts.length }, parts[0], 12)
            await p.until(() => p.acks.length === 2)
            assert.strictEqual(p.acks[0].ok, true)
            assert.strictEqual(p.acks[1].ok, false)
            assert.strictEqual(ex, 0)
        })

        it('亂序之片(seq 1早於seq 0): 負ack, 不派發', async function() {
            let s = await srv()
            let ex = 0
            s.wo.on('execute', (func, input, pm) => {
                ex += 1
                pm.resolve(1)
            })
            let p = await peerOf(s)
            await p.hello()
            let parts = envParts({ t: 'req', id: 'ord1', func: 'f', input: 'a'.repeat(40000), authorization: 'Bearer x' }, 16384)
            p.sendChunk({ id: 'ord1', seq: 1, total: parts.length }, parts[1], 21)
            await p.until(() => p.acks.length === 1)
            assert.strictEqual(p.acks[0].ok, false)
            assert.strictEqual(ex, 0)
        })

        it('重複之hello: 第二個hello被核心忽略(只一條connChange、一次connChange通知), 連線可用', async function() {
            let s = await srv()
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let changes = 0
            s.wo.on('connChange', () => {
                changes += 1
            })
            let p = await peerOf(s)
            await p.hello()
            p.sendControl({ t: 'hello', v: 2, chunkBytes: 16384, authorization: 'Bearer y' })
            p.sendControl({ t: 'hello', v: 99, chunkBytes: 1, authorization: 'x' })
            assert.strictEqual((await p.call('echo', 6)).output, 6)
            assert.strictEqual(changes, 1)
            assert.strictEqual(p.isClosed(), false)
        })

        it('控制框欄位型別錯誤(hello之v為字串、chunkBytes為負)由核心判為版本不合/無效並關閉, 不拋出', async function() {
            let s = await srv()
            let p = await peerOf(s)
            p.sendControl({ t: 'hello', v: '2', chunkBytes: -5, authorization: 5 })
            let ci = await p.waitClose()
            assert.ok(ci.code === 4004 || ci.code === 4003, `code ${ci.code}`)
        })
    })

    describe('不跨連線、不跨實例拼接, 不影響原型(1.x案之保留)', function() {

        it('A連線送前半後斷線, B連線送後半: B被負ack拒收且不派發', async function() {
            let s = await srv()
            let ex = 0
            s.wo.on('execute', (func, input, pm) => {
                ex += 1
                pm.resolve(input)
            })
            let a = await peerOf(s)
            await a.hello()
            let b = await peerOf(s)
            await b.hello()
            let parts = envParts({ t: 'req', id: 'xc1', func: 'f', input: 'a'.repeat(40000), authorization: 'Bearer x' }, 16384)
            a.sendChunk({ id: 'xc1', seq: 0, total: parts.length }, parts[0])
            await a.until(() => a.acks.length === 1)
            a.terminate()
            await waitConns(s, (x) => x.length === 1)
            b.sendChunk({ id: 'xc1', seq: 1, total: parts.length }, parts[1])
            await b.until(() => b.acks.length === 1)
            assert.strictEqual(b.acks[0].ok, false)
            assert.strictEqual(ex, 0)
        })

        it('同時在線: A送seq 0、B送seq 1(同id、皆不斷線)亦不拼接', async function() {
            let s = await srv()
            let ex = 0
            s.wo.on('execute', (func, input, pm) => {
                ex += 1
                pm.resolve(input)
            })
            let a = await peerOf(s)
            await a.hello()
            let b = await peerOf(s)
            await b.hello()
            let parts = envParts({ t: 'req', id: 'xc2', func: 'f', input: 'a'.repeat(20000), authorization: 'Bearer x' }, 16384)
            assert.strictEqual(parts.length, 2)
            a.sendChunk({ id: 'xc2', seq: 0, total: 2 }, parts[0])
            b.sendChunk({ id: 'xc2', seq: 1, total: 2 }, parts[1])
            await a.until(() => a.acks.length === 1)
            await b.until(() => b.acks.length === 1)
            assert.strictEqual(a.acks[0].ok, true)
            assert.strictEqual(b.acks[0].ok, false)
            assert.strictEqual(ex, 0)
        })

        it('兩個伺服器實例(同行程)不共用暫存: 實例1收前半、實例2收後半不拼接', async function() {
            let s1 = await srv()
            let s2 = await srv()
            let ex = 0
            for (let s of [s1, s2]) {
                s.wo.on('execute', (func, input, pm) => {
                    ex += 1
                    pm.resolve(input)
                })
            }
            let a = await peerOf(s1)
            await a.hello()
            let b = await peerOf(s2)
            await b.hello()
            let parts = envParts({ t: 'req', id: 'xc3', func: 'f', input: 'a'.repeat(20000), authorization: 'Bearer x' }, 16384)
            a.sendChunk({ id: 'xc3', seq: 0, total: 2 }, parts[0])
            await a.until(() => a.acks.length === 1)
            b.sendChunk({ id: 'xc3', seq: 1, total: 2 }, parts[1])
            await b.until(() => b.acks.length === 1)
            assert.strictEqual(b.acks[0].ok, false)
            assert.strictEqual(ex, 0)
        })

        it('同行程之伺服器與用戶端組裝互不相干: 同id之片, 伺服器收到之前半不與用戶端收到之後半拼接', async function() {
            let s = await srv()
            let f = await startFake(() => {})
            tr.onEnd(() => f.close())
            let c = tr.client(newClient(f.url))
            await waitEvent(c.wo, 'connOpen')
            let a = await peerOf(s)
            await a.hello()
            let parts = envParts({ t: 'push', id: 'xc4', mode: 'deliver', data: 'a'.repeat(20000), authorization: 'Bearer x' }, 16384)
            a.sendChunk({ id: 'xc4', seq: 0, total: 2 }, parts[0])
            await a.until(() => a.acks.length === 1)
            let got = []
            c.wo.on('serverPush', (d) => got.push(d))
            f.conns[0].sendChunk({ id: 'xc4', seq: 1, total: 2 }, parts[1])
            await f.conns[0].until(() => f.conns[0].acks.length === 1)
            assert.strictEqual(f.conns[0].acks[0].ok, false)
            assert.strictEqual(got.length, 0)
        })

        let PROTO = ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf', '__defineGetter__']
        for (let id of PROTO) {
            it(`id=${id}(合於RE_ID): 合法之多片請求照常派發與回覆, Object.prototype未被寫入`, async function() {
                let s = await srv()
                s.wo.on('execute', (func, input, pm) => pm.resolve(input.length))
                let p = await peerOf(s)
                await p.hello({ chunkBytes: 16384 })
                let before = Object.getOwnPropertyNames(Object.prototype).sort().join(',')
                let r = await p.call('len', 'p'.repeat(40000), { id, chunkBytes: 16384 })
                assert.strictEqual(r.output, 40000)
                assert.strictEqual(r.id, id)
                assert.strictEqual(Object.getOwnPropertyNames(Object.prototype).sort().join(','), before)
                assert.strictEqual(({}).polluted, undefined)
            })
        }

        it('1.x之字串封包(文字框JSON)送來: 每個皆為違規, 第3個起以4003關閉(不與新協定互通, 不崩潰)', async function() {
            let s = await srv()
            let p = await peerOf(s)
            for (let i = 0; i < 3; i++) {
                p.sendText(JSON.stringify({ _id: makeId(), _mode: 'execute', _pkid: 'x', _pkn: 1, _pki: 0, _data: 'x' }))
            }
            let ci = await p.waitClose()
            assert.strictEqual(ci.code, 4003)
            assert.deepStrictEqual(s.errors, ['protocol error'])
        })
    })

    describe('伺服器啟動錯誤', function() {

        it('埠被占用: ready為false, 發error(listen failed)一次, 不使行程結束', async function() {
            let a = await srv()
            let s = tr.server(await startServer({ port: a.port }))
            assert.strictEqual(s.ok, false)
            assert.deepStrictEqual(s.errors, ['listen failed'])
            assert.strictEqual(await portFreeCheck(a.port), false, '原伺服器仍占用該埠')
        })

        it('port為無效值(1.5): 取預設8080之外之行為由unit-opt驗證; 此處驗以埠0監聽, 伺服器存活', async function() {
            let s = await srv({ port: 0 })
            assert.ok(s.port > 0)
        })
    })

    async function portFreeCheck(port) {
        let { portFree } = await import('./tools/harness.mjs')
        return portFree(port)
    }
})
