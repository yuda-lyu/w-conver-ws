import assert from 'assert'
import { startServer, newClient, waitConns, waitEvent, createTracker } from './tools/harness.mjs'
import { wireClient, startFake } from './tools/peer.mjs'
import { encodeAck } from '../src/frame.mjs'
import { ACK_CODES, ERR_CODES } from 'w-conver-core/src/WConvercr.mjs'


//ack之處置(規則帳本〈線上格式〉〈失敗通道〉): 拒收碼之傳遞、遲到/重複/未知之ack、ack逾時.
describe('api-ack', function() {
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

    let codes = Object.values(ACK_CODES)

    describe('拒收碼(nack)之傳遞', function() {

        it('ACK_CODES共10個', function() {
            assert.strictEqual(codes.length, 10)
        })

        for (let code of Object.values(ACK_CODES)) {
            it(`伺服器 → 對端之推送被對端以「${code}」拒收: pushTo reject ${code}, 連線不斷`, async function() {
                let s = await srv()
                let p = await peerOf(s, { autoAck: true })
                p.ackMode = code
                await p.hello()
                let [id] = await waitConns(s, (x) => x.length === 1)
                let r = await s.wo.pushTo(id, 'x').catch((e) => e)
                assert.strictEqual(r, code)
                assert.ok(Object.values(ERR_CODES).includes(r))
                assert.strictEqual(p.isClosed(), false)
                p.ackMode = 'ok'
                assert.strictEqual(await s.wo.pushTo(id, 'y'), undefined, '拒收後連線可再用')
            })

            it(`用戶端 → 伺服器之請求被以「${code}」拒收: execute reject ${code}(不經假伺服器之回覆)`, async function() {
                let f = await startFake(() => {}, { autoAck: true })
                tr.onEnd(() => f.close())
                let c = tr.client(newClient(f.url))
                let p = await f.waitConn(1)
                await waitEvent(c.wo, 'connOpen')
                p.ackMode = code
                let r = await c.wo.execute('f', 1).catch((e) => e)
                assert.strictEqual(r, code)
                assert.ok(Object.values(ERR_CODES).includes(r))
                assert.strictEqual(p.isClosed(), false)
            })
        }
    })

    describe('遲到、重複、未知之ack', function() {

        it('伺服端: 未知ackId、已落定之重複ackId皆忽略, 不發error、不斷線、不影響其後之推送', async function() {
            let s = await srv()
            let p = await peerOf(s, { autoAck: false })
            await p.hello()
            let [id] = await waitConns(s, (x) => x.length === 1)
            let pm = s.wo.pushTo(id, 'a')
            await p.until(() => p.frames.some((f) => f.kind === 'chunk'))
            let ch = p.frames.find((f) => f.kind === 'chunk')
            p.send(encodeAck(99999, true)) //未知
            p.send(encodeAck(ch.ackId, true))
            assert.strictEqual(await pm, undefined)
            p.send(encodeAck(ch.ackId, true)) //重複(已落定)
            p.send(encodeAck(ch.ackId, false, 'server busy')) //重複且改為拒收
            p.send(encodeAck(0, true))
            p.send(encodeAck(4294967295, true))
            let pm2 = s.wo.pushTo(id, 'b')
            await p.until(() => p.frames.filter((f) => f.kind === 'chunk').length === 2)
            let ch2 = p.frames.filter((f) => f.kind === 'chunk')[1]
            assert.notStrictEqual(ch2.ackId, ch.ackId)
            p.send(encodeAck(ch2.ackId, true))
            assert.strictEqual(await pm2, undefined)
            assert.strictEqual(p.isClosed(), false)
            assert.deepStrictEqual(s.errors, [])
        })

        it('用戶端: 未知ackId、重複ackId皆忽略, 請求照常完成', async function() {
            let f = await startFake(() => {}, { autoAck: true })
            tr.onEnd(() => f.close())
            let c = tr.client(newClient(f.url))
            let p = await f.waitConn(1)
            await waitEvent(c.wo, 'connOpen')
            p.send(encodeAck(123456, true))
            p.send(encodeAck(123456, true))
            p.send(encodeAck(0, false, 'timeout'))
            let pm = c.wo.execute('f', 1)
            let env = await p.waitEnv((e) => e.t === 'req')
            p.sendEnv({ t: 'res', state: 'success', output: 'done' }, { id: env.id })
            assert.strictEqual(await pm, 'done')
            assert.deepStrictEqual(c.errors, [])
            assert.strictEqual(p.isClosed(), false)
        })
    })

    describe('ack逾時', function() {

        it('伺服端: 對端不ack, ackTimeoutMs=1000後pushTo reject timeout, 連線被中斷(connChange移除該連線)', async function() {
            let s = await srv({ ackTimeoutMs: 1000 })
            let p = await peerOf(s, { autoAck: false })
            await p.hello()
            let [id] = await waitConns(s, (x) => x.length === 1)
            let pm = s.wo.pushTo(id, 'x').catch((e) => e)
            assert.strictEqual(await pm, 'timeout')
            await waitConns(s, (x) => x.length === 0)
            await p.waitClose()
            let ev = s.traces.evs.find((e) => e.type === 'ack-timeout')
            assert.ok(ev, '核心發ack-timeout觀察事件')
            assert.ok(!('data' in ev))
        })

        it('伺服端: 對端有ack則不逾時(ackTimeoutMs=1000, 連續推送10次皆成功)', async function() {
            let s = await srv({ ackTimeoutMs: 1000 })
            let p = await peerOf(s)
            await p.hello()
            let [id] = await waitConns(s, (x) => x.length === 1)
            for (let i = 0; i < 10; i++) {
                assert.strictEqual(await s.wo.pushTo(id, i), undefined)
            }
            assert.strictEqual(s.traces.evs.filter((e) => e.type === 'ack-timeout').length, 0)
        })
    })
})
