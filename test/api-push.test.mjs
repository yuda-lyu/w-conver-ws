import assert from 'assert'
import { startServer, openClient, waitEvent, waitConns, createTracker } from './tools/harness.mjs'
import { wireClient } from './tools/peer.mjs'
import { encodeAck } from '../src/frame.mjs'


//推送(伺服器pushAll/pushTo, 用戶端push): 連線清單、名額、視窗、停止中之處置、mode(規則帳本〈推送〉).
describe('api-push', function() {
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

    //ackAll, 對端逐片回ok之ack(關閉autoAck者手動放行); 回傳放行之片數
    function ackNext(p, n = 1) {
        let chunks = p.frames.filter((f) => f.kind === 'chunk')
        let done = p.__acked || 0
        for (let i = 0; i < n && done + i < chunks.length; i++) {
            p.send(encodeAck(chunks[done + i].ackId, true))
        }
        p.__acked = done + n
    }

    describe('pushAll', function() {

        it('無連線: resolve { total: 0, ok: 0, failed: 0 }', async function() {
            let s = await srv()
            assert.deepStrictEqual(await s.wo.pushAll('x'), { total: 0, ok: 0, failed: 0 })
        })

        it('已升級但未hello之連線不計入total', async function() {
            let s = await srv()
            await peerOf(s)
            assert.deepStrictEqual(await s.wo.pushAll('x'), { total: 0, ok: 0, failed: 0 })
        })

        it('10次連線/斷線之後: 只對現存1條連線送出, total為1(舊連線不殘留), 用戶端恰收到1次', async function() {
            let s = await srv()
            for (let i = 0; i < 10; i++) {
                let c = await openClient(s.url)
                await waitConns(s, (x) => x.length === 1)
                await c.wo.close()
                await waitConns(s, (x) => x.length === 0)
            }
            let c = tr.client(await openClient(s.url))
            await waitConns(s, (x) => x.length === 1)
            let got = []
            c.wo.on('serverPush', (data, ctx) => got.push({ data, ctx }))
            let r = await s.wo.pushAll({ n: 1 })
            assert.deepStrictEqual(r, { total: 1, ok: 1, failed: 0 })
            await s.wo.pushAll({ n: 2 })
            assert.deepStrictEqual(got.map((x) => x.data), [{ n: 1 }, { n: 2 }])
            assert.strictEqual(got[0].ctx.mode, 'broadcast')
        })

        it('3條連線: 大資料(1MB)只序列化一次、各連線收到相同內容, 進度回調以ack計至100', async function() {
            let s = await srv()
            let cs = []
            for (let i = 0; i < 3; i++) {
                cs.push(tr.client(await openClient(s.url)))
            }
            await waitConns(s, (x) => x.length === 3)
            let big = 'q'.repeat(1048576)
            let gots = cs.map((c) => {
                let g = []
                c.wo.on('serverPush', (data) => g.push(data))
                return g
            })
            let progs = []
            let r = await s.wo.pushAll(big, (p) => progs.push(p))
            assert.deepStrictEqual(r, { total: 3, ok: 3, failed: 0 })
            assert.deepStrictEqual(gots.map((g) => g.length), [1, 1, 1])
            assert.ok(gots.every((g) => g[0] === big))
            assert.ok(progs.length > 0)
            assert.strictEqual(progs[progs.length - 1].prog, 100)
            assert.ok(progs.every((p) => p.m === 'upload' && p.prog >= 0 && p.prog <= 100))
            assert.deepStrictEqual(progs.map((p) => p.prog), [...progs.map((p) => p.prog)].sort((a, b) => a - b))
        })

        it('不可序列化之資料reject invalid output: must be serializable', async function() {
            let s = await srv()
            tr.client(await openClient(s.url))
            await waitConns(s, (x) => x.length === 1)
            let cyc = {}
            cyc.self = cyc
            assert.strictEqual(await s.wo.pushAll(cyc).catch((e) => e), 'invalid output: must be serializable')
            assert.strictEqual(await s.wo.pushTo(s.conn.ids[0], cyc).catch((e) => e), 'invalid output: must be serializable')
            assert.strictEqual(await s.wo.pushAll(10n).catch((e) => e), 'invalid output: must be serializable')
        })

        it('名額已滿之連線計入failed(maxInflightPerConn=1, 對端不ack): total 1, ok 0, failed 1', async function() {
            let s = await srv({ maxInflightPerConn: 1 })
            let p = await peerOf(s, { autoAck: false })
            await p.hello()
            let [id] = await waitConns(s, (x) => x.length === 1)
            let first = s.wo.pushTo(id, 'one')
            await p.until(() => p.frames.some((f) => f.kind === 'chunk'))
            assert.strictEqual(await s.wo.pushTo(id, 'two').catch((e) => e), 'server busy')
            assert.deepStrictEqual(await s.wo.pushAll('three'), { total: 1, ok: 0, failed: 1 })
            ackNext(p, 1)
            assert.strictEqual(await first, undefined)
            //名額釋放後可再送
            let again = s.wo.pushTo(id, 'four')
            await p.until(() => p.frames.filter((f) => f.kind === 'chunk').length === 2)
            ackNext(p, 1)
            assert.strictEqual(await again, undefined)
        })
    })

    describe('pushTo', function() {

        it('不存在之連線id: reject disconnected', async function() {
            let s = await srv()
            assert.strictEqual(await s.wo.pushTo('no-such-id', 'x').catch((e) => e), 'disconnected')
        })

        it('已斷線之連線id: reject disconnected', async function() {
            let s = await srv()
            let c = await openClient(s.url)
            let [id] = await waitConns(s, (x) => x.length === 1)
            await c.wo.close()
            await waitConns(s, (x) => x.length === 0)
            assert.strictEqual(await s.wo.pushTo(id, 'x').catch((e) => e), 'disconnected')
        })

        it('途中斷線: 對端不ack而連線被關閉, 在途之pushTo reject disconnected', async function() {
            let s = await srv()
            let p = await peerOf(s, { autoAck: false })
            await p.hello()
            let [id] = await waitConns(s, (x) => x.length === 1)
            let pm = s.wo.pushTo(id, 'x').catch((e) => e)
            await p.until(() => p.frames.some((f) => f.kind === 'chunk'))
            p.terminate()
            assert.strictEqual(await pm, 'disconnected')
        })

        it('ctx.clientId即連線id: 用戶端push之後, 伺服器依clientIdpushTo回送, 用戶端收到', async function() {
            let s = await srv()
            let c = tr.client(await openClient(s.url))
            let pr = waitEvent(c.wo, 'serverPush')
            s.wo.on('clientPush', (data, ctx) => {
                s.wo.pushTo(ctx.clientId, { echo: data })
            })
            await c.wo.push('hi')
            let [data, ctx] = await pr
            assert.deepStrictEqual(data, { echo: 'hi' })
            assert.strictEqual(ctx.mode, 'deliver')
        })
    })

    describe('視窗(window)與ack節流', function() {

        it('window=2: 對端不ack時只送出2片, 每ack一片才送下一片; 全部ack後resolve', async function() {
            let s = await srv({ window: 2, chunkBytes: 16384 })
            let p = await peerOf(s, { autoAck: false })
            await p.hello({ chunkBytes: 16384 })
            let [id] = await waitConns(s, (x) => x.length === 1)
            let nChunks = () => p.frames.filter((f) => f.kind === 'chunk').length
            let pm = s.wo.pushTo(id, 'z'.repeat(16384 * 5)) //封套>5片
            await p.until(() => nChunks() === 2)
            await new Promise((resolve) => setTimeout(resolve, 100)) //否定斷言之短暫觀察窗: 未獲ack不再送
            assert.strictEqual(nChunks(), 2)
            let total = p.frames.find((f) => f.kind === 'chunk').meta.total
            assert.ok(total >= 6, `片數 ${total}`)
            //每ack一片, 已送出之片數 = min(total, 2 + 已ack片數), 不多不少
            for (let i = 0; i < total; i++) {
                ackNext(p, 1)
                let want = Math.min(total, 2 + i + 1)
                await p.until(() => nChunks() >= want)
                assert.strictEqual(nChunks(), want, `ack ${i + 1} 片後已送出片數`)
            }
            assert.strictEqual(await pm, undefined)
        })
    })

    describe('stop()與推送', function() {

        it('stop()之同一同步堆疊內再pushAll/pushTo: 皆reject disconnected, 對端不收到任何push封套', async function() {
            let s = await srv()
            let p = await peerOf(s)
            await p.hello()
            let [id] = await waitConns(s, (x) => x.length === 1)
            let stopPm = s.wo.stop()
            let a = s.wo.pushAll('after-stop').catch((e) => e)
            let b = s.wo.pushTo(id, 'after-stop').catch((e) => e)
            assert.strictEqual(await a, 'disconnected')
            assert.strictEqual(await b, 'disconnected')
            await stopPm
            assert.strictEqual(p.envs.filter((e) => e.t === 'push').length, 0)
            assert.strictEqual(await s.wo.pushAll('later').catch((e) => e), 'disconnected')
        })

        it('stop()前已在途(對端未ack)之pushTo: stop後reject disconnected', async function() {
            let s = await srv()
            let p = await peerOf(s, { autoAck: false })
            await p.hello()
            let [id] = await waitConns(s, (x) => x.length === 1)
            let pm = s.wo.pushTo(id, 'x').catch((e) => e)
            await p.until(() => p.frames.some((f) => f.kind === 'chunk'))
            await s.wo.stop()
            assert.strictEqual(await pm, 'disconnected')
        })
    })

    describe('用戶端push', function() {

        it('mode: 預設deliver; broadcast原樣; 其他值視為deliver; resolve undefined', async function() {
            let s = await srv()
            let got = []
            s.wo.on('clientPush', (data, ctx) => got.push({ data, mode: ctx.mode }))
            let c = tr.client(await openClient(s.url))
            assert.strictEqual(await c.wo.push('a'), undefined)
            assert.strictEqual(await c.wo.push('b', undefined, { mode: 'broadcast' }), undefined)
            assert.strictEqual(await c.wo.push('c', undefined, { mode: 'weird' }), undefined)
            assert.strictEqual(await c.wo.push('d', undefined, { mode: 'deliver' }), undefined)
            assert.deepStrictEqual(got, [
                { data: 'a', mode: 'deliver' },
                { data: 'b', mode: 'broadcast' },
                { data: 'c', mode: 'deliver' },
                { data: 'd', mode: 'deliver' },
            ])
        })

        it('伺服器沒有clientPush監聽者: push仍resolve(以ack為準, 不要求有人處理)', async function() {
            let s = await srv()
            let c = tr.client(await openClient(s.url))
            assert.strictEqual(await c.wo.push({ k: 1 }), undefined)
        })
    })
})
