import assert from 'assert'
import { getFreePort, holdPort, rawClient, wsConnect, frame } from './tools/net.mjs'
import { spawnChild, isGone } from './tools/child.mjs'


//任務裁示1(W1)與2(W2、N3): 遠端送不合規之框、伺服器啟動失敗, 皆不得使伺服器行程結束
//  會使行程結束之案一律於子行程內起伺服器, 以「子行程仍存活、離開碼0」與「其後另一條連線仍可execute成功」雙重斷言


let pids = []


after(function() {
    //子行程皆已結束, 無殘留
    for (let pid of pids) {
        assert.ok(isGone(pid), '子行程殘留: ' + pid)
    }
})


describe('api-server-crash', function() {

    describe('裁示1: 每條連線之ws錯誤不得使行程結束', function() {

        let port = null
        let child = null
        let good = null

        before(async function() {
            port = await getFreePort()
            child = spawnChild('srvChild.mjs', { opt: { port, maxMessageBytes: 5000 } })
            pids.push(child.pid)
            await child.waitFor((e) => e.ev === 'open')
            //長駐之合法連線, 每個敵意案之後都須仍可execute
            good = await wsConnect(port)
        })

        after(async function() {
            if (good) {
                good.close()
            }
            let r = await child.quit()
            assert.strict.equal(r.code, 0, '子行程應自行結束且離開碼為0')
        })

        //[名稱, 框(Buffer), 預期之ws錯誤碼]
        let hostile = [
            ['未遮罩之文字框(MASK須設定)', frame('hi', { mask: false }), 'WS_ERR_EXPECTED_MASK'],
            ['無效UTF-8之文字框', frame(Buffer.from([0xff, 0xfe, 0xfd, 0xfc])), 'WS_ERR_INVALID_UTF8'],
            ['宣告長度超過maxPayload之框', frame(Buffer.alloc(8), { len: 6000 }), 'WS_ERR_UNSUPPORTED_MESSAGE_LENGTH'],
            ['保留位RSV2', frame('x', { rsv: 2 }), 'WS_ERR_UNEXPECTED_RSV_2_3'],
            ['未知之opcode 3', frame('x', { op: 3 }), 'WS_ERR_INVALID_OPCODE'],
            ['分片之控制框(ping之FIN未設)', frame('x', { op: 9, fin: false }), 'WS_ERR_EXPECTED_FIN'],
            ['無效關閉碼之關閉框', frame(Buffer.from([0x03, 0xed]), { op: 8 }), 'WS_ERR_INVALID_CLOSE_CODE'],
            ['無起始之延續框', frame('x', { op: 0 }), 'WS_ERR_INVALID_OPCODE'],
        ]

        hostile.forEach(function ([name, buf, code]) {
            it('敵意框不使行程結束: ' + name, async function() {
                let isWsErr = (e) => e.ev === 'error' && e.msg === 'websocket error'
                let nErr = child.count(isWsErr)
                let c = await rawClient(port)
                c.send(buf)

                //伺服器關閉該連線並發出error事件{ msg: 'websocket error', err }
                let e = await child.waitNth(isWsErr, nErr)
                assert.strict.equal(e.err.code, code, '預期之ws錯誤碼')
                assert.ok(e.hasErr)
                await c.waitClose()
                c.destroy()

                //行程仍存活
                assert.ok(child.alive(), '伺服器行程不得結束')

                //其餘連線照常服務, 且其後新連線可execute成功
                assert.strict.equal(await good.execute('add', { p1: 1, p2: 2 }), 3, '長駐連線仍可execute')
                let g2 = await wsConnect(port)
                assert.strict.equal(await g2.execute('add', { p1: 10, p2: 20 }), 30, '新連線可execute')
                g2.close()
            })
        })

        it('連續多條敵意連線(每條皆送未遮罩框)後伺服器仍服務', async function() {
            let n0 = child.count((e) => e.ev === 'error' && e.msg === 'websocket error')
            for (let i = 0; i < 10; i++) {
                let c = await rawClient(port)
                c.send(frame('hi', { mask: false }))
                await c.waitClose()
                c.destroy()
            }
            await child.waitFor(() => child.count((e) => e.ev === 'error' && e.msg === 'websocket error') >= n0 + 10)
            assert.ok(child.alive())
            assert.strict.equal(await good.execute('add', { p1: 4, p2: 5 }), 9)
        })

        it('連線在握手後隨即被對方重置(TCP RST)不使行程結束', async function() {
            let c = await rawClient(port)
            c.sock.resetAndDestroy()
            let g = await wsConnect(port)
            assert.strict.equal(await g.execute('add', { p1: 1, p2: 1 }), 2)
            g.close()
            assert.ok(child.alive())
        })

    })

    describe('裁示2: 伺服器啟動錯誤與open事件', function() {

        it('埠被占用: 發出error事件(can not create websocket, EADDRINUSE)、不發open、行程不結束', async function() {
            let port = await getFreePort()
            let holder = await holdPort(port)
            let child = null
            try {
                child = spawnChild('srvChild.mjs', { opt: { port } })
                pids.push(child.pid)
                let e = await child.waitFor((x) => x.ev === 'error')
                assert.strict.equal(e.msg, 'can not create websocket')
                assert.strict.equal(e.err.code, 'EADDRINUSE')
                //negative: 啟動失敗者不發open(以事件為準, error之後再給open一段時間出現)
                await new Promise((resolve) => setTimeout(resolve, 300))
                assert.strict.equal(child.count((x) => x.ev === 'open'), 0, '啟動失敗者不得發出open')
                assert.ok(child.alive(), 'EADDRINUSE不得使行程結束')
            }
            finally {
                if (child) {
                    let r = await child.quit()
                    assert.strict.equal(r.code, 0, '子行程應自行結束且離開碼為0')
                }
                holder.close()
            }
        })

        it('埠可用: open事件發出一次且發出時已可連線', async function() {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port } })
            pids.push(child.pid)
            try {
                await child.waitFor((x) => x.ev === 'open')
                let g = await wsConnect(port)
                assert.strict.equal(await g.execute('add', { p1: 2, p2: 3 }), 5)
                g.close()
                assert.strict.equal(child.count((x) => x.ev === 'open'), 1)
                assert.strict.equal(child.count((x) => x.ev === 'error'), 0)
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

        it('port為無效值(1.5)之建構失敗: error事件、行程不結束', async function() {
            let child = spawnChild('srvChild.mjs', { opt: { port: 1.5 } })
            pids.push(child.pid)
            try {
                let e = await child.waitFor((x) => x.ev === 'error')
                assert.strict.equal(e.msg, 'can not create websocket')
                assert.ok(child.alive())
                assert.strict.equal(child.count((x) => x.ev === 'open'), 0)
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

    })

})
