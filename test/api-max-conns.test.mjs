import assert from 'assert/strict'
import { startServer, newClient, openClient, waitEvent, waitConns, createTracker } from './tools/harness.mjs'
import { wireClient } from './tools/peer.mjs'
import { rawGet } from './tools/net.mjs'


//同時連線數上限(maxConns): 自連線建立起算(含尚未通過握手者), 達上限時新連線之升級請求回503而已連上者不受影響, 有名額後自動連上
describe('api-max-conns', function() {
    this.timeout(60000)

    let tr = createTracker()
    beforeEach(() => tr.begin())
    afterEach(async () => {
        await tr.end()
    })

    async function srv(opt) {
        let s = tr.server(await startServer(opt))
        assert.equal(s.ok, true)
        s.wo.on('execute', (func, input, pm) => pm.resolve(input))
        return s
    }

    let refused = (s) => s.traces.evs.filter((e) => e.type === 'conn-refused').map(({ type, ...x }) => ({ ...x }))
    let busy = (s) => s.errors.filter((e) => e === 'server busy').length

    //wire, 只連線不握手; 被拒者得其錯誤訊息
    async function wire(s) {
        try {
            let p = await wireClient(s.port)
            tr.onEnd(() => p.terminate())
            return p
        }
        catch (err) {
            return err.message
        }
    }

    for (let max of [1, 2]) {
        it(`上限${max}: 滿載時新連線得503, 已連上者照常; 釋出後自動連上; 每段滿載期間只發一次error(server busy)`, async function() {
            let s = await srv({ maxConns: max })
            let ins = []
            for (let i = 0; i < max; i++) {
                ins.push(tr.client(await openClient(s.url)))
            }
            assert.deepEqual(refused(s), [])
            assert.deepEqual(s.errors, [])

            //等候者: 持續被拒而依退避重試
            let c = tr.client(newClient(s.url))
            let pm = c.wo.execute('f', 'late')
            await c.traces.wait((e) => e.type === 'connect-failed' && e.attempt === 3)
            assert.ok(c.traces.evs.filter((e) => e.type === 'connect-failed').every((e) => e.status === 503))
            assert.deepEqual(c.errors, ['can not connect'])
            assert.ok(refused(s).length >= 3)
            assert.ok(refused(s).every((x) => JSON.stringify(x) === JSON.stringify({ count: max, max })))
            assert.equal(busy(s), 1)
            assert.equal(s.conn.ids.length, max)
            for (let x of ins) {
                assert.equal(await x.wo.execute('f', 1), 1)
                assert.deepEqual(x.errors, [])
            }

            //釋出一個名額
            await ins.shift().wo.close()
            assert.equal(await pm, 'late')
            assert.equal(s.conn.ids.length, max)

            //再度滿載: 重新計
            assert.equal(await wire(s), 'Unexpected server response: 503')
            assert.equal(await wire(s), 'Unexpected server response: 503')
            assert.equal(busy(s), 2)
            assert.deepEqual(s.errors, ['server busy', 'server busy'])
        })
    }

    it('只連線不握手者亦占名額: 逾握手期限而被中斷後釋出, 等候者自動連上', async function() {
        let s = await srv({ maxConns: 2, ackTimeoutMs: 1500 })
        let a = await wire(s)
        let b = await wire(s)
        assert.equal(typeof a, 'object')
        assert.equal(typeof b, 'object')
        assert.equal(s.conn.ids.length, 0)
        let c = tr.client(newClient(s.url))
        await c.traces.wait((e) => e.type === 'connect-failed')
        assert.equal(busy(s), 1)
        await waitEvent(c.wo, 'connOpen')
        assert.equal(await c.wo.execute('f', 1), 1)
        assert.ok(a.isClosed() || b.isClosed())
    })

    it('同時湧入: 建立者恰為上限之數', async function() {
        let s = await srv({ maxConns: 3 })
        let rs = await Promise.all(Array.from({ length: 12 }, () => wire(s)))
        assert.equal(rs.filter((x) => typeof x === 'object').length, 3)
        assert.equal(rs.filter((x) => x === 'Unexpected server response: 503').length, 9)
        assert.equal(refused(s).length, 9)
        assert.equal(busy(s), 1)
    })

    it('一般http請求不計數、不被拒', async function() {
        let s = await srv({ maxConns: 1 })
        let before = await rawGet(s.port)
        let c = tr.client(await openClient(s.url))
        let after = await rawGet(s.port)
        assert.equal(after.split('\r\n')[0], before.split('\r\n')[0])
        assert.deepEqual(refused(s), [])
        assert.equal(await c.wo.execute('f', 1), 1)
    })

    it('滿載時停止: 停止完成, 其後以同一埠重啟者名額重新起算', async function() {
        let s = await srv({ maxConns: 1 })
        let c = tr.client(await openClient(s.url))
        let d = tr.client(newClient(s.url))
        await d.traces.wait((e) => e.type === 'connect-failed')
        await s.wo.stop()
        let s2 = await srv({ maxConns: 2, port: s.port })
        await waitConns(s2, (ids) => ids.length === 2)
        assert.equal(await c.wo.execute('f', 1), 1)
        assert.equal(await d.wo.execute('f', 2), 2)
        assert.equal(busy(s2), 0)
    })

})
