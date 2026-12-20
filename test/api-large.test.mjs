import assert from 'assert'
import { startServer, newClient, openClient, createTracker } from './tools/harness.mjs'
import { wireClient, startFake } from './tools/peer.mjs'
import { encodeEnvelope } from 'w-conver-core/src/WConvercr.mjs'


//大訊息與切片(規則帳本〈上限與資源〉〈線上格式〉): 片界±1、兩端chunkBytes不同、maxMessageBytes±1、代理對跨片、同連線多個大訊息交錯、不協商permessage-deflate.
describe('api-large', function() {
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

    //reqBytes, 以ASCII填充使req封套恰為target位元組(id固定4字元, 與peer.call所送之封套同形)
    function reqOfSize(target) {
        let make = (k) => ({ t: 'req', func: 'echo', input: 'a'.repeat(k), authorization: 'Bearer x', id: 'idid' })
        let k = target
        for (let i = 0; i < 3; i++) {
            let n = encodeEnvelope(make(k)).bytes.length
            k += target - n
        }
        let r = encodeEnvelope(make(k))
        assert.strictEqual(r.bytes.length, target, '填充後之封套長度須恰等於目標')
        return { input: 'a'.repeat(k), len: r.bytes.length }
    }

    describe('片界±1(伺服端以原始ws對端驅動, 片長16384)', function() {
        for (let L of [16383, 16384, 16385, 32767, 32768, 32769]) {
            it(`req封套 ${L} 位元組: 片數為ceil(${L}/16384), 非末片恆16384, 回覆完整相同`, async function() {
                let s = await srv({ chunkBytes: 16384 })
                s.wo.on('execute', (func, input, pm) => pm.resolve(input))
                let p = await peerOf(s)
                await p.hello({ chunkBytes: 16384 })
                let { input } = reqOfSize(L)
                let n0 = p.acks.length
                let r = await p.call('echo', input, { id: 'idid', chunkBytes: 16384 })
                assert.strictEqual(r.state, 'success')
                assert.strictEqual(r.output, input)
                let want = Math.ceil(L / 16384)
                await p.until(() => p.acks.length - n0 >= want)
                assert.strictEqual(p.acks.length - n0, want, '請求每片一個ack')
                assert.ok(p.acks.slice(n0).every((a) => a.ok === true))
                //回覆之片: 回覆封套 = req封套去掉t/func/authorization之差, 以重新編碼求長度
                let replyLen = encodeEnvelope({ t: 'res', id: 'idid', state: 'success', output: input }).bytes.length
                let chunks = p.frames.filter((f) => f.kind === 'chunk' && f.meta.id === 'idid' && f.bytes.length > 0)
                assert.strictEqual(chunks.length, Math.ceil(replyLen / 16384))
                assert.ok(chunks.slice(0, -1).every((c) => c.bytes.length === 16384))
                let last = chunks[chunks.length - 1]
                assert.ok(last.bytes.length >= 1 && last.bytes.length <= 16384)
                assert.strictEqual(chunks.reduce((a, c) => a + c.bytes.length, 0), replyLen)
            })
        }
    })

    describe('兩端chunkBytes不同(取較小者)', function() {
        for (let [sc, cc] of [[16384, 1048576], [1048576, 16384], [65536, 262144]]) {
            it(`伺服器${sc}、用戶端${cc}: 2MB字串雙向往返相同`, async function() {
                let s = await srv({ chunkBytes: sc })
                s.wo.on('execute', (func, input, pm) => pm.resolve(input))
                let c = tr.client(await openClient(s.url, { chunkBytes: cc }))
                let str = ''
                for (let i = 0; i < 2097152; i += 8) {
                    str += (i % 99991).toString(36).padStart(8, '0') //逐位置相異, 錯位即不等
                }
                assert.strictEqual(await c.wo.execute('echo', str), str)
                assert.strictEqual(await c.wo.execute('echo', { a: [str.slice(0, 100000)] }).then((x) => x.a[0]), str.slice(0, 100000))
            })
        }
    })

    describe('跨片之內容', function() {

        it('代理對(😀, UTF-8為4位元組)與中文跨片: 片長16384、內容20萬位元組以上, 往返相同', async function() {
            let s = await srv({ chunkBytes: 16384 })
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let c = tr.client(await openClient(s.url, { chunkBytes: 16384 }))
            //封套以UTF-8位元組切片, 切點可落在碼點之中間; 組回後再解碼, 不得出現U+FFFD
            let a = '😀'.repeat(50000)
            let b = '中文é'.repeat(30000)
            let mix = 'x' + '😀' + 'y'.repeat(16380) + '😀' + '中'.repeat(9000) //切點貼近多位元組字元
            for (let v of [a, b, mix]) {
                let r = await c.wo.execute('echo', v)
                assert.strictEqual(r, v)
                assert.ok(!r.includes('�'))
            }
        })

        it('特殊字元(NUL、U+2028、U+2029、引號與反斜線)往返相同', async function() {
            let s = await srv()
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let c = tr.client(await openClient(s.url))
            let v = ['a\u0000b', '\u2028\u2029', '"\\"\\\\', '\n\r\t', '</script>', '\u007f\u0080\u009f ']
            assert.deepStrictEqual(await c.wo.execute('echo', v), v)
        })

        it('同一連線10個大訊息(各約100KB, 片長16384)並行: 各自回覆為自己之輸入(不跨訊息拼接)', async function() {
            let s = await srv({ chunkBytes: 16384 })
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let c = tr.client(await openClient(s.url, { chunkBytes: 16384 }))
            let ins = []
            for (let i = 0; i < 10; i++) {
                ins.push(String.fromCharCode(65 + i).repeat(100000 + i * 17))
            }
            let rs = await Promise.all(ins.map((x) => c.wo.execute('echo', x)))
            assert.deepStrictEqual(rs, ins)
        })
    })

    describe('maxMessageBytes±1', function() {

        it('伺服器maxMessageBytes=20000: 對端送恰20000位元組之req成功, 20001位元組被nack(message too large), 連線不斷、其後之呼叫照常', async function() {
            let s = await srv({ chunkBytes: 16384, maxMessageBytes: 20000 })
            s.wo.on('execute', (func, input, pm) => pm.resolve('ok'))
            let p = await peerOf(s)
            let h = await p.hello({ chunkBytes: 16384 })
            assert.strictEqual(h.maxMessageBytes, 20000)
            let ok = reqOfSize(20000)
            let r = await p.call('echo', ok.input, { id: 'idid', chunkBytes: 16384 })
            assert.strictEqual(r.output, 'ok')
            let big = reqOfSize(20001)
            let n0 = p.acks.length
            p.sendEnv({ t: 'req', func: 'echo', input: big.input, authorization: 'Bearer x' }, { id: 'idi2', chunkBytes: 16384 })
            await p.until(() => p.acks.slice(n0).some((a) => a.ok === false), 5000)
            let nack = p.acks.slice(n0).find((a) => a.ok === false)
            assert.strictEqual(nack.code, 'message too large')
            assert.strictEqual(p.isClosed(), false)
            let r2 = await p.call('echo', 'small', { id: 'idi3' })
            assert.strictEqual(r2.output, 'ok')
        })

        it('用戶端依伺服器hello之maxMessageBytes於送出前拒絕: 恰等於者成功, 多1位元組者reject message too large, 被拒後連線仍可用', async function() {
            let s = await srv({ chunkBytes: 16384, maxMessageBytes: 20000 })
            s.wo.on('execute', (func, input, pm) => pm.resolve('ok'))
            let c = tr.client(await openClient(s.url, { chunkBytes: 16384 }))
            //用戶端req封套含其自行產生之id(長度不定)與authorization; 以二分法找出恰通過之input長度, 再驗+1被拒
            let lo = 0
            let hi = 30000
            while (lo < hi) {
                let mid = Math.ceil((lo + hi) / 2)
                let r = await c.wo.execute('echo', 'a'.repeat(mid)).catch((e) => e)
                if (r === 'ok') {
                    lo = mid
                }
                else {
                    assert.strictEqual(r, 'message too large')
                    hi = mid - 1
                }
            }
            assert.ok(lo > 19000 && lo < 20000, `臨界input長度 ${lo}`)
            assert.strictEqual(await c.wo.execute('echo', 'a'.repeat(lo)), 'ok')
            assert.strictEqual(await c.wo.execute('echo', 'a'.repeat(lo + 1)).catch((e) => e), 'message too large')
            assert.strictEqual(await c.wo.execute('echo', 'a'.repeat(lo)), 'ok', '被拒後連線仍可用')
        })
    })

    describe('permessage-deflate不協商', function() {

        it('原始ws對端提議deflate: 伺服器不協商(extensions為空), 往返照常', async function() {
            let s = await srv()
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let p = await peerOf(s, { deflate: true })
            assert.strictEqual(p.ws.extensions, '')
            await p.hello()
            let r = await p.call('echo', 'z'.repeat(100000))
            assert.strictEqual(r.output.length, 100000)
        })

        it('用戶端之升級請求不帶sec-websocket-extensions', async function() {
            let f = await startFake(() => {})
            tr.onEnd(() => f.close())
            tr.client(newClient(f.url))
            let p = await f.waitConn(1)
            assert.strictEqual(p.req.headers['sec-websocket-extensions'], undefined)
        })
    })

})
