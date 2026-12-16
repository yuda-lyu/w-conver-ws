import assert from 'assert'
import { createRequire } from 'module'
import { getFreePort } from './tools/net.mjs'


//建置產物(package.json之main所指之UMD)之載入與往返(規則帳本〈建置〉): 發布後使用端載入的是dist, 入口匯出須以它驗.
describe('api-dist', function() {
    this.timeout(60000)

    let require = createRequire(import.meta.url)

    it('伺服端UMD與用戶端UMD皆可載入為建構函式(含parseOpt靜態屬性)', function() {
        let S = require('../dist/w-converws-server.umd.js')
        let C = require('../dist/w-converws-client.umd.js')
        assert.strictEqual(typeof S, 'function')
        assert.strictEqual(typeof C, 'function')
        assert.strictEqual(typeof S.parseOpt, 'function')
        assert.strictEqual(typeof C.parseOpt, 'function')
        assert.strictEqual(S.parseOpt({}).host, '127.0.0.1')
    })

    it('package.json之main載入之即伺服端UMD', function() {
        let S = require('../dist/w-converws-server.umd.js')
        let M = require('../')
        assert.strictEqual(M, S)
    })

    it('兩個UMD互連完成往返: execute(含中文與代理對之大字串)、clientPush、pushAll, 其後乾淨結束', async function() {
        let S = require('../dist/w-converws-server.umd.js')
        let C = require('../dist/w-converws-client.umd.js')
        let port = await getFreePort()
        let wo = new S({ port, host: '127.0.0.1' })
        assert.strictEqual(await wo.ready, true)
        let c = null
        try {
            wo.on('execute', (func, input, pm) => pm.resolve(input))
            let cp = new Promise((resolve) => wo.on('clientPush', (data, ctx) => resolve({ data, mode: ctx.mode })))
            c = new C({ url: `ws://127.0.0.1:${port}`, reconnection: false })
            let sp = new Promise((resolve) => c.on('serverPush', (data) => resolve(data)))
            let big = { s: '中😀'.repeat(50000), n: [1, 2, 3] }
            assert.deepStrictEqual(await c.execute('echo', big), big)
            await c.push('from-client')
            assert.deepStrictEqual(await cp, { data: 'from-client', mode: 'deliver' })
            assert.deepStrictEqual(await wo.pushAll('from-server'), { total: 1, ok: 1, failed: 0 })
            assert.strictEqual(await sp, 'from-server')
        }
        finally {
            if (c) {
                await c.close()
            }
            await wo.stop()
        }
    })
})
