import assert from 'assert'
import { startServer, openClient, waitEvent, createTracker } from './tools/harness.mjs'


//值之往返(核心之序列化規則, 轉接層不另作轉換; 規則帳本〈值之往返〉): 0、false、''、null原值; undefined為undefined; NaN與±Infinity為null; -0為0; 空陣列與空物件原樣.
//兩個方向、四條通道(execute輸出、execute輸入、push、pushAll/pushTo)皆走真實ws.
describe('api-falsy', function() {
    this.timeout(60000)

    let tr = createTracker()
    beforeEach(() => tr.begin())
    afterEach(async () => {
        await tr.end()
    })

    //[名稱, 送出之值, 收到之預期值(undefined與NaN以名稱特判)]
    let VALUES = [
        ['0', 0, 0],
        ['false', false, false],
        ['空字串', '', ''],
        ['null', null, null],
        ['空陣列', [], []],
        ['空物件', {}, {}],
        ['-0', -0, 0],
        ['NaN', NaN, null],
        ['Infinity', Infinity, null],
        ['-Infinity', -Infinity, null],
        ['含假值之陣列', [0, false, '', null], [0, false, '', null]],
        ['含假值之物件', { a: 0, b: false, c: '', d: null }, { a: 0, b: false, c: '', d: null }],
        ['巢狀之空值', { a: { b: [] }, c: [{}] }, { a: { b: [] }, c: [{}] }],
        ['Uint8Array', new Uint8Array([0, 1, 255]), new Uint8Array([0, 1, 255])],
    ]

    async function pair(opt) {
        let s = tr.server(await startServer(opt))
        let c = tr.client(await openClient(s.url))
        return { s, c }
    }

    it('execute輸出: 伺服器pm.resolve各值, 用戶端resolve規定之值', async function() {
        let { s, c } = await pair()
        s.wo.on('execute', (func, input, pm) => pm.resolve(VALUES[Number(func)][1]))
        for (let i = 0; i < VALUES.length; i++) {
            let r = await c.wo.execute(String(i), 1)
            assert.deepStrictEqual(r, VALUES[i][2], VALUES[i][0])
            assert.strictEqual(Object.is(r, -0), false, VALUES[i][0])
        }
    })

    it('各種型別陣列、DataView、Buffer、ArrayBuffer: 兩個方向皆以原種類往返(README〈值之往返〉)', async function() {
        let bin = () => ({
            f64: new Float64Array([1.5, -0.25]),
            f32: new Float32Array([0.5]),
            i16: new Int16Array([-2, 3]),
            u32: new Uint32Array([4294967295]),
            b64: new BigInt64Array([-5n]),
            dv: new DataView(new Uint8Array([9, 8, 7]).buffer),
            buf: Buffer.from('ab'),
            ab: new Uint8Array([6, 5]).buffer,
            arr: [new Uint8ClampedArray([255])],
        })
        let flat = (o) => Object.entries(o).map(([k, v]) => {
            let x = Array.isArray(v) ? v[0] : v
            let u8 = x instanceof ArrayBuffer ? new Uint8Array(x) : new Uint8Array(x.buffer, x.byteOffset, x.byteLength)
            return `${k}:${x.constructor.name}:${Array.from(u8).join(',')}`
        })
        let { s, c } = await pair()
        let got = null
        s.wo.on('execute', (func, input, pm) => {
            got = flat(input)
            pm.resolve(bin())
        })
        let r = await c.wo.execute('f', bin())
        assert.deepStrictEqual(got, flat(bin()))
        assert.deepStrictEqual(flat(r), flat(bin()))
    })

    it('execute輸出為undefined: 用戶端resolve undefined(不是null、不是reject)', async function() {
        let { s, c } = await pair()
        s.wo.on('execute', (func, input, pm) => pm.resolve(undefined))
        assert.strictEqual(await c.wo.execute('f', 1), undefined)
    })

    it('execute輸入: 用戶端送各值, 伺服器收到規定之值(輸入為undefined者收到undefined)', async function() {
        let { s, c } = await pair()
        let got = []
        s.wo.on('execute', (func, input, pm) => {
            got.push(input)
            pm.resolve(1)
        })
        for (let [, v] of VALUES) {
            await c.wo.execute('f', v)
        }
        await c.wo.execute('f', undefined)
        await c.wo.execute('f')
        assert.deepStrictEqual(got.slice(0, VALUES.length), VALUES.map((x) => x[2]))
        assert.strictEqual(got[VALUES.length], undefined)
        assert.strictEqual(got[VALUES.length + 1], undefined)
    })

    it('用戶端push: 伺服器clientPush收到規定之值', async function() {
        let { s, c } = await pair()
        let got = []
        s.wo.on('clientPush', (data) => got.push(data))
        for (let [, v] of VALUES) {
            await c.wo.push(v)
        }
        assert.deepStrictEqual(got, VALUES.map((x) => x[2]))
    })

    it('伺服器pushAll/pushTo: 用戶端serverPush收到規定之值, mode分別為broadcast與deliver', async function() {
        let { s, c } = await pair()
        let got = []
        c.wo.on('serverPush', (data, ctx) => got.push({ data, mode: ctx.mode }))
        let [id] = s.conn.ids
        if (!id) {
            id = (await waitEvent(s.wo, 'connChange', (ids) => ids.length === 1))[0][0]
        }
        for (let [, v] of VALUES) {
            await s.wo.pushAll(v)
            await s.wo.pushTo(id, v)
        }
        assert.strictEqual(got.length, VALUES.length * 2)
        VALUES.forEach(([name, , exp], i) => {
            assert.deepStrictEqual(got[i * 2], { data: exp, mode: 'broadcast' }, name)
            assert.deepStrictEqual(got[i * 2 + 1], { data: exp, mode: 'deliver' }, name)
        })
    })

    it('0與false與空字串為有效輸出: 不被當成「未回覆」(resolve而非懸置)', async function() {
        let { s, c } = await pair()
        s.wo.on('execute', (func, input, pm) => pm.resolve(input))
        for (let v of [0, false, '', null]) {
            let r = await c.wo.execute('f', v) //懸置時由mocha逾時判失敗
            assert.strictEqual(r, v)
        }
    })

    it('pm.reject之假值(0、false、空字串、null)原樣傳回用戶端reject', async function() {
        let { s, c } = await pair()
        s.wo.on('execute', (func, input, pm) => pm.reject(input))
        for (let v of [0, false, '', null]) {
            await assert.rejects(c.wo.execute('f', v), (e) => e === v)
        }
    })
})
