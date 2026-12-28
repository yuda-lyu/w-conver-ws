import assert from 'assert'
import { inspect } from 'util'
import WConverwsServer from '../src/WConverwsServer.mjs'
import WConverwsClient from '../src/WConverwsClient.mjs'
import { startServer, newClient, openClient, waitConns, waitEvent, createTracker, killConns } from './tools/harness.mjs'
import { wireClient, startFake } from './tools/peer.mjs'
import { getFreePort } from './tools/net.mjs'


//診斷與觀察(規則帳本〈失敗通道〉〈觀察事件〉): 權杖遮罩、觀察事件凍結且不含資料值、觀察與診斷回調拋錯不影響運作、正常工作階段不輸出至console.
describe('api-diag', function() {
    this.timeout(60000)

    let tr = createTracker()
    beforeEach(() => tr.begin())
    afterEach(async () => {
        await tr.end()
    })

    let TOKEN = 'SECRETTOKEN9999'

    //dump, 「不得出現某文字」類斷言之序列化: 不用JSON.stringify(對Error得{}, 使「不含權杖」對含Error之物恆真); 不限深度與長度
    let dump = (x) => inspect(x, { depth: null, maxArrayLength: null, maxStringLength: null, breakLength: Infinity })

    //spyConsole, 暫時攔截console之各輸出方法
    function spyConsole() {
        let calls = []
        let ori = {}
        for (let k of ['log', 'info', 'warn', 'error', 'debug', 'trace']) {
            ori[k] = console[k]
            console[k] = (...args) => {
                calls.push({
                    k,
                    text: args.map((x) => (typeof x === 'string' ? x : dump(x))).join(' ')
                })
            }
        }
        return {
            calls,
            restore() {
                for (let k of Object.keys(ori)) {
                    console[k] = ori[k]
                }
            },
        }
    }

    describe('權杖遮罩', function() {

        it('pm.reject之值含權杖: 用戶端收到之值不含權杖(Error、字串、物件皆是)', async function() {
            let s = await startServer()
            tr.server(s)
            s.wo.on('execute', (func, input, pm) => {
                if (func === 'e') {
                    pm.reject(new Error(`failed for Bearer ${TOKEN} inside`))
                }
                else if (func === 's') {
                    pm.reject(`str ${TOKEN}`)
                }
                else {
                    pm.reject({ detail: `obj ${TOKEN}`, n: 1 })
                }
            })
            let c = tr.client(await openClient(s.url, { getToken: () => TOKEN }))
            for (let [f, word] of [['e', 'failed for'], ['s', 'str '], ['o', 'obj ']]) {
                let text = dump(await c.wo.execute(f, 1).catch((e) => e))
                assert.ok(text.includes(word), `收到之值帶有其餘內容(否則下列否定斷言為空洞): ${f}: ${text}`)
                assert.ok(!text.includes(TOKEN), `${f}: ${text}`)
            }
        })

        it('execute監聽者拋出含權杖之Error: funLog與console皆不含權杖(logDetail:true亦同), 用戶端收到handler error', async function() {
            let spy = spyConsole()
            try {
                let s = await startServer({ logDetail: true })
                tr.server(s)
                s.wo.on('execute', () => {
                    throw new Error(`boom Bearer ${TOKEN} end`)
                })
                let c = tr.client(await openClient(s.url, { getToken: () => TOKEN, logDetail: true }))
                assert.strictEqual(await c.wo.execute('f', 1).catch((e) => e), 'handler error')
                let hit = s.logs.find((l) => l.label === 'listener threw')
                assert.ok(hit && String(hit.detail && hit.detail.message).includes('boom'), '診斷確實帶出該錯誤(否則下列否定斷言為空洞)')
                let all = dump({ logs: s.logs, clogs: c.logs, console: spy.calls })
                assert.ok(!all.includes(TOKEN), '診斷輸出不含權杖')
            }
            finally {
                spy.restore()
            }
        })

        it('未給funLog而logDetail:true: console輸出該錯誤之細節而權杖已遮罩', async function() {
            let spy = spyConsole()
            try {
                //不給funLog則診斷走預設輸出(harness之funLog會取代它), 故自給固定之空閒埠
                let port = await getFreePort()
                let s = tr.server(await startServer({ port, logDetail: true, funLog: undefined }))
                s.wo.on('execute', () => {
                    throw new Error(`boom Bearer ${TOKEN} end`)
                })
                let c = tr.client(await openClient(`ws://127.0.0.1:${port}`, { getToken: () => TOKEN }))
                assert.strictEqual(await c.wo.execute('f', 1).catch((e) => e), 'handler error')
                let hit = spy.calls.find((x) => x.k === 'error' && x.text.includes('listener threw'))
                assert.ok(hit && /boom .* end/.test(hit.text), `細節確實輸出(否則下列否定斷言為空洞): ${dump(spy.calls)}`)
                assert.ok(!dump(spy.calls).includes(TOKEN))
            }
            finally {
                spy.restore()
            }
        })

        it('用戶端之error監聽者拋出含權杖之Error: 診斷不含權杖, 連線不受影響', async function() {
            let spy = spyConsole()
            try {
                let s = await startServer()
                tr.server(s)
                s.wo.on('execute', (func, input, pm) => pm.resolve('ok'))
                let c = tr.client(newClient(s.url, { getToken: () => TOKEN, logDetail: true }))
                let calls = []
                c.wo.on('error', (msg) => {
                    calls.push(msg)
                    throw new Error(`listener Bearer ${TOKEN}`)
                })
                await waitEvent(c.wo, 'connOpen')
                //實際觸發一次error(signal無效: 只該次呼叫失敗, 連線照常)
                await assert.rejects(c.wo.execute('f', 1, null, { signal: 'x' }), (e) => e === 'invalid opt.signal: must be an AbortSignal')
                assert.deepStrictEqual(calls, ['invalid opt.signal: must be an AbortSignal'], 'error監聽者確實被呼叫一次(其拋錯不再引發error)')
                assert.ok(c.logs.some((l) => l.label === 'invalid opt.signal: must be an AbortSignal'))
                assert.strictEqual(await c.wo.execute('f', 1), 'ok')
                let all = dump({ clogs: c.logs, console: spy.calls })
                assert.ok(!all.includes(TOKEN))
            }
            finally {
                spy.restore()
            }
        })

        it('用戶端之serverPush監聽者拋出含權杖之Error: 診斷帶出該錯誤而權杖已遮罩, 發error(listener threw), 連線不受影響', async function() {
            let s = await startServer()
            tr.server(s)
            let c = tr.client(await openClient(s.url, { getToken: () => TOKEN }))
            let calls = 0
            c.wo.on('serverPush', () => {
                calls += 1
                throw new Error(`listener Bearer ${TOKEN} end`)
            })
            await waitConns(s, (ids) => ids.length === 1)
            assert.deepStrictEqual(await s.wo.pushAll('p'), { total: 1, ok: 1, failed: 0 })
            assert.strictEqual(calls, 1)
            assert.deepStrictEqual(c.errors, ['listener threw'])
            let hit = c.logs.find((l) => l.label === 'listener threw')
            let text = dump(hit.detail)
            assert.ok(/listener .* end/.test(text), text)
            assert.ok(!text.includes(TOKEN))
            assert.deepStrictEqual(await s.wo.pushAll('p'), { total: 1, ok: 1, failed: 0 })
        })
    })

    describe('觀察事件(onTrace)', function() {

        it('事件為凍結物件、皆有字串type, 不含資料值(輸入、輸出、權杖)', async function() {
            let marker = 'DATA-MARKER-4242'
            let s = await startServer()
            tr.server(s)
            s.wo.on('execute', (func, input, pm) => pm.resolve({ back: input }))
            let c = tr.client(await openClient(s.url, { getToken: () => TOKEN }))
            await c.wo.execute('f', { m: marker })
            await c.wo.push(marker)
            await s.wo.pushAll({ m: marker })
            let evs = [...s.traces.evs, ...c.traces.evs]
            assert.ok(evs.length > 0)
            assert.ok(evs.every((e) => Object.isFrozen(e) && typeof e.type === 'string' && e.type.length > 0))
            let text = dump(evs)
            assert.ok(!text.includes(marker), '觀察事件不含資料值')
            assert.ok(!text.includes(TOKEN), '觀察事件不含權杖')
            let types = new Set(evs.map((e) => e.type))
            for (let t of ['send-chunk', 'ack']) {
                assert.ok(types.has(t), `缺 ${t}`)
            }
        })

        it('onTrace拋錯(同步)或回傳rejected promise: 不影響往返、不外洩未處理之拒絕', async function() {
            let unhandled = []
            let h = (e) => unhandled.push(e)
            process.on('unhandledRejection', h)
            try {
                let n = { s: 0, c: 0 }
                let boom = () => {
                    n.s += 1
                    throw new Error('trace boom')
                }
                let s = tr.server(await startServer({ onTrace: boom }))
                s.wo.on('execute', (func, input, pm) => pm.resolve(input))
                let onTrace = () => {
                    n.c += 1
                    return Promise.reject(new Error('trace reject'))
                }
                let c = tr.client(await openClient(s.url, { onTrace }))
                assert.strictEqual(await c.wo.execute('f', 'v'), 'v')
                await s.wo.pushAll('x')
                assert.ok(n.s > 0 && n.c > 0, `兩端之onTrace皆確實被呼叫(${JSON.stringify(n)})`)
                await new Promise((resolve) => setImmediate(resolve))
                await new Promise((resolve) => setImmediate(resolve))
                assert.deepStrictEqual([...new Set(unhandled)], [])
            }
            finally {
                process.off('unhandledRejection', h)
            }
        })

        it('onTrace未給: 零成本(不拋錯), 往返照常; 給了非函數者忽略', async function() {
            let s = tr.server(await startServer({ onTrace: undefined }))
            s.wo.on('execute', (func, input, pm) => pm.resolve(input))
            let c = tr.client(await openClient(s.url, { onTrace: 'not-a-function' }))
            assert.strictEqual(await c.wo.execute('f', 1), 1)
        })
    })

    describe('診斷輸出(funLog)', function() {

        it('funLog拋錯或回傳rejected promise: 不影響運作', async function() {
            let unhandled = []
            let h = (e) => unhandled.push(e)
            process.on('unhandledRejection', h)
            try {
                //funLog被換成會拋錯者, harness即取不到系統配發之埠: 自給固定之空閒埠
                let port = await getFreePort()
                let n = { s: [], c: [] }
                let s = tr.server(await startServer({
                    port,
                    funLog: (label) => {
                        n.s.push(label)
                        throw new Error('log boom')
                    }
                }))
                s.port = port
                s.url = `ws://127.0.0.1:${port}`
                s.wo.on('execute', () => {
                    throw new Error('listener fails')
                })
                let funLog = (label) => {
                    n.c.push(label)
                    return Promise.reject(new Error('log reject'))
                }
                let c = tr.client(await openClient(s.url, { funLog }))
                assert.strictEqual(await c.wo.execute('f', 1).catch((e) => e), 'handler error')
                await assert.rejects(c.wo.execute('f', 1, null, { signal: 'x' }), (e) => e === 'invalid opt.signal: must be an AbortSignal') //用戶端之診斷
                assert.ok(n.s.includes('listener threw') && n.c.includes('invalid opt.signal: must be an AbortSignal'), `兩端之funLog皆確實被呼叫(${JSON.stringify(n)})`)
                await new Promise((resolve) => setImmediate(resolve))
                await new Promise((resolve) => setImmediate(resolve))
                assert.deepStrictEqual([...new Set(unhandled)], [])
            }
            finally {
                process.off('unhandledRejection', h)
            }
        })
    })

    describe('正常工作階段不輸出至console', function() {

        it('預設(無funLog、logDetail:false): 啟動、往返、推送、停止全程console 0次呼叫', async function() {
            let spy = spyConsole()
            try {
                let port = await getFreePort()
                let wo = new WConverwsServer({ port, host: '127.0.0.1' })
                assert.strictEqual(await wo.ready, true)
                wo.on('execute', (func, input, pm) => pm.resolve(input))
                let cl = new WConverwsClient({ url: `ws://127.0.0.1:${port}`, reconnectionDelay: 100, reconnectionDelayMax: 100 })
                await waitEvent(cl, 'connOpen')
                assert.strictEqual(await cl.execute('f', 'v'), 'v')
                await cl.push('p')
                await wo.pushAll('a')
                await cl.close()
                await wo.stop()
                assert.deepStrictEqual(spy.calls, [])
            }
            finally {
                spy.restore()
            }
        })

        it('錯誤情境(拒絕之握手、協定錯誤)之預設輸出亦不含權杖與遠端資料', async function() {
            let spy = spyConsole()
            try {
                //不給funLog則診斷走預設輸出(harness之funLog會取代它), 故自給固定之空閒埠
                let port = await getFreePort()
                let s = tr.server(await startServer({ port, verifyConn: () => false, funLog: undefined }))
                s.port = port
                let p = await wireClient(s.port)
                tr.onEnd(() => p.terminate())
                p.sendControl({ t: 'hello', v: 2, chunkBytes: 524288, authorization: `Bearer ${TOKEN}` })
                await p.waitClose()
                let p2 = await wireClient(s.port)
                tr.onEnd(() => p2.terminate())
                for (let i = 0; i < 3; i++) {
                    p2.sendText(`REMOTE-DATA-${TOKEN}`)
                }
                await p2.waitClose()
                let text = spy.calls.map((x) => x.text).join('\n')
                assert.ok(text.includes('protocol error'), `診斷確實輸出(否則下列否定斷言為空洞): ${text}`)
                assert.ok(!text.includes(TOKEN))
                assert.ok(!text.includes('REMOTE-DATA'))
            }
            finally {
                spy.restore()
            }
        })
    })

    describe('connClose之資訊', function() {

        it('伺服器stop後用戶端之connClose只含固定詞彙, 不含權杖', async function() {
            let s = await startServer()
            tr.server(s)
            let c = tr.client(await openClient(s.url, { getToken: () => TOKEN, reconnection: false }))
            await waitConns(s, (x) => x.length === 1)
            let pr = waitEvent(c.wo, 'connClose')
            await s.wo.stop()
            let [info] = await pr
            assert.ok(!dump(info).includes(TOKEN))
            assert.strictEqual(info, 'disconnected by server') //connClose之值為核心之固定詞彙(連線矩陣之connClose欄)
        })
    })

    describe('轉接層自身之error之診斷輸出(規則帳本〈失敗通道〉: error事件與診斷輸出同發)', function() {

        //killedClient, 傳輸被毀且不再重連(終止): 回傳error('disconnected')已發出之用戶端
        async function killedClient(copt) {
            let s = tr.server(await startServer())
            let c = tr.client(await openClient(s.url, { reconnection: false, ...copt }))
            await waitConns(s, (ids) => ids.length === 1)
            let er = waitEvent(c.wo, 'error', (m) => m === 'disconnected')
            assert.strictEqual(killConns(s.port), 1)
            await er
            return c
        }

        it('終止之error(disconnected)發出時, 診斷輸出(funLog)亦收到同一label, 不含資料值', async function() {
            let c = await killedClient({})
            let hit = c.logs.filter((l) => l.label === 'disconnected')
            assert.ok(hit.length >= 1, `labels: ${c.logs.map((l) => l.label).join(',')}`)
        })

        //每一種使用戶端發error之關閉: 診斷輸出與error事件同值、同次數、診斷在先(只由funLog收診斷者亦得知永久關閉之原因)
        for (let [code, want] of [
            [4001, ['disconnected by server']],
            [4002, ['permission denied']],
            [4003, ['protocol error']],
            [4004, ['protocol version mismatch']],
        ]) {
            it(`收到關閉碼${code}: error(${want[0]})發出時, 診斷輸出亦收到同一label恰一次, 且先於error事件`, async function() {
                let f = await startFake(() => {})
                tr.onEnd(() => f.close())
                let order = []
                let c = tr.client(newClient(f.url, { reconnectionDelay: 60000, reconnectionDelayMax: 60000, funLog: (label) => order.push(`diag:${label}`) }))
                c.wo.on('error', (msg) => order.push(`error:${msg}`))
                await waitEvent(c.wo, 'connOpen')
                let closed = waitEvent(c.wo, 'connClose')
                f.conns[0].close(code, want[0])
                await closed
                assert.deepStrictEqual(order, want.flatMap((m) => [`diag:${m}`, `error:${m}`]))
            })
        }

        it('未給funLog者走console.error(error等級), 訊息含同一label; 不輸出至其他等級', async function() {
            let spy = spyConsole()
            try {
                await killedClient({ funLog: undefined })
                let errs = spy.calls.filter((x) => x.k === 'error')
                assert.ok(errs.some((x) => x.text.includes('disconnected')), JSON.stringify(spy.calls))
                assert.deepStrictEqual(spy.calls.filter((x) => x.k !== 'error'), [])
            }
            finally {
                spy.restore()
            }
        })
    })
})
