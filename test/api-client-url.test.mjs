import assert from 'assert'
import { newClient, waitEvent, createTracker } from './tools/harness.mjs'
import { startFake } from './tools/peer.mjs'


//用戶端之網址與權杖(規則帳本〈用戶端傳輸〉T8; 設計稿W5、W18): 網址原樣交給傳輸, 權杖只經握手之hello訊框送出, 不入網址.
describe('api-client-url', function() {
    this.timeout(60000)

    let tr = createTracker()
    beforeEach(() => tr.begin())
    afterEach(async () => {
        await tr.end()
    })

    //fake, 假伺服器(自動收尾)
    async function fake(onConn = () => {}, opt = {}) {
        let f = await startFake(onConn, opt)
        tr.onEnd(() => f.close())
        return f
    }

    it('含路徑與查詢之網址原樣到達伺服器(不加斜線、不改寫查詢、不附token參數)', async function() {
        let f = await fake()
        let url = `${f.url}/api/v1?x=1&y=%E4%B8%AD`
        let c = tr.client(newClient(url, { getToken: () => 'tk-url' }))
        await waitEvent(c.wo, 'connOpen')
        assert.strictEqual(f.conns[0].req.url, '/api/v1?x=1&y=%E4%B8%AD')
    })

    it('權杖含 & # % 空白與非ASCII: 網址不含權杖, 連線成功, hello之authorization為Bearer加原權杖', async function() {
        let f = await fake()
        let token = 'a&role=admin#frag %2F 中'
        let c = tr.client(newClient(f.url, { getToken: () => token }))
        await waitEvent(c.wo, 'connOpen')
        let req = f.conns[0].req
        assert.strictEqual(req.url, '/', '網址維持根路徑, 無查詢')
        assert.ok(!req.url.includes('role') && !req.url.includes('frag'), '權杖未進網址')
        let h = f.conns[0].frames.find((x) => x.kind === 'control' && x.obj.t === 'hello')
        assert.strictEqual(h.obj.authorization, `Bearer ${token}`)
    })
})
