import assert from 'assert'
import { getFreePort, rawClient, wsConnect, frame } from './tools/net.mjs'
import { spawnChild, isGone } from './tools/child.mjs'


//任務裁示3(片段合併每連線一份、違規封包之處置)、4(上限選項)、5(連線關閉即移除triggerBroadcast監聽)、7(伺服器端不得靜默)、8(監聽者隔離)
//伺服器一律於子行程內起, 以真實ws連線(127.0.0.1)驗證


let pids = []


after(function() {
    for (let pid of pids) {
        assert.ok(isGone(pid), '子行程殘留: ' + pid)
    }
})


//pieces, 依序產生合法封包(pkid|pki|pkn|字串)
function pieces(pkid, obj, n) {
    let s = JSON.stringify(obj)
    let size = Math.ceil(s.length / n)
    let ps = []
    for (let i = 0; i < n; i++) {
        ps.push(`${pkid}|${i}|${n}|${s.slice(i * size, (i + 1) * size)}`)
    }
    return ps
}


describe('api-server-protocol', function() {

    describe('裁示3: 違規封包之處置(規則表每列)', function() {

        let port = null
        let child = null

        before(async function() {
            port = await getFreePort()
            child = spawnChild('srvChild.mjs', { opt: { port, maxMessageBytes: 5000, maxPending: 2 } })
            pids.push(child.pid)
            await child.waitFor((e) => e.ev === 'open')
        })

        after(async function() {
            let r = await child.quit()
            assert.strict.equal(r.code, 0)
        })

        //每列: [規則列, 名稱, 依序送出之文字封包]
        let rows = [
            ['標頭', '無分隔', ['abc']],
            ['標頭', '只有兩個|', ['a|0|1']],
            ['標頭', 'pkid為空', ['|0|1|{}']],
            ['標頭', 'pki為空字串', ['a||1|{}']],
            ['標頭', 'pkn為空字串', ['a|0||{}']],
            ['標頭', 'pki為Infinity', ['a|Infinity|Infinity|{}']],
            ['標頭', 'pkn為指數', ['a|0|1e3|{}']],
            ['標頭', 'pki為負數', ['a|-1|1|{}']],
            ['標頭', 'pki為小數', ['a|0.5|1|{}']],
            ['標頭', '整數前後有空白', ['a| 0 |1|{}']],
            ['標頭', 'pkn超過安全整數', ['a|0|9007199254740993|{}']],
            ['pkn<1', 'pkn為0', ['a|0|0|{}']],
            ['pki>=pkn', 'pki等於pkn', ['a|1|1|{}']],
            ['pki>=pkn', 'pki大於pkn', ['a|9|2|{}']],
            ['pki須等於已收片數', '缺片: 只送最後一片', ['a|2|3|x']],
            ['pki須等於已收片數', '缺片: 0,2', ['a|0|3|{', 'a|2|3|x']],
            ['pki須等於已收片數', '重複: 0,0', ['a|0|3|{', 'a|0|3|{']],
            ['pki須等於已收片數', '亂序: 0,2,1', ['a|0|3|{', 'a|2|3|x', 'a|1|3|x']],
            ['pki須等於已收片數', '重送最後一片', ['a|0|2|{"x"', 'a|1|2|:1}', 'a|1|2|:1}']],
            ['pkn須同前片', 'pkn由3變4', ['a|0|3|{', 'a|1|4|x']],
            //單框須小於ws之maxPayload(同maxMessageBytes=5000, 框含標頭), 否則先由ws以1009關閉; 此處驗合併器之累計上限(每片計長度+pkid長度+64)
            ['上限', '單片之累計長度(含固定成本)超過maxMessageBytes', ['a|0|1|' + 'x'.repeat(4950)]],
            ['上限', '多片累計超過maxMessageBytes', ['a|0|9|' + 'x'.repeat(2000), 'a|1|9|' + 'x'.repeat(2000), 'a|2|9|' + 'x'.repeat(2000)]],
            ['上限', '接收中之訊息數超過maxPending(2)', ['a|0|2|{', 'b|0|2|{', 'c|0|2|{']],
            ['合併後解析', '合併後不是JSON', ['a|0|2|not', 'a|1|2| json']],
            ['合併後解析', '合併後是數字', ['a|0|1|5']],
            ['合併後解析', '合併後是陣列', ['a|0|1|[1,2]']],
            ['合併後解析', '合併後是null', ['a|0|1|null']],
        ]

        rows.forEach(function ([rule, name, frames]) {
            it(`[${rule}] ${name}: error事件(不附收到之內容)、關閉碼1008、其餘連線不受影響`, async function() {
                let n0 = child.count((e) => e.ev === 'error' && e.msg === 'invalid packet')
                let nDeliver0 = child.count((e) => e.ev === 'deliver')
                let other = await wsConnect(port)
                let c = await rawClient(port)
                for (let f of frames) {
                    c.sendText(f)
                }
                let code = await c.waitClose()
                assert.strict.equal(code, 1008, '關閉碼')
                let e = await child.waitNth((x) => x.ev === 'error' && x.msg === 'invalid packet', n0)
                assert.strict.deepEqual(e.keys, ['msg'], 'error事件只有msg, 不附收到之內容')
                assert.strict.equal(e.hasErr, false)
                //違規之連線之後再送之合法deliver亦丟棄
                c.sendText(pieces('late', { _mode: 'deliver', data: 'LATE' }, 1)[0])
                //另一條連線照常: execute與deliver
                assert.strict.equal(await other.execute('add', { p1: 1, p2: 2 }), 3)
                other.sendObj({ _mode: 'deliver', data: 'OK-' + name })
                await child.waitFor((x) => x.ev === 'deliver' && x.data === 'OK-' + name)
                assert.strict.equal(child.count((x) => x.ev === 'deliver' && x.data === 'LATE'), 0, '違規後收到之封包須丟棄')
                assert.strict.equal(child.count((x) => x.ev === 'deliver'), nDeliver0 + 1, '違規封包不得進入分派')
                c.destroy()
                other.close()
            })
        })

        it('合法之多片訊息(5片)收滿後合併並分派', async function() {
            let c = await rawClient(port)
            let data = { s: 'a|b||c中文😀' + 'y'.repeat(200), n: [1, 2, 3] }
            let ps = pieces('five', { _mode: 'deliver', data }, 5)
            assert.strict.equal(ps.length, 5)
            for (let p of ps) {
                c.sendText(p)
            }
            let e = await child.waitFor((x) => x.ev === 'deliver' && x.data && x.data.n && x.data.s === data.s)
            assert.strict.deepEqual(e.data, data)
            c.destroy()
        })

        it('同一連線連續多則合法訊息(每則多片)皆正常', async function() {
            let c = await rawClient(port)
            for (let i = 0; i < 6; i++) {
                for (let p of pieces('seq' + i, { _mode: 'deliver', data: 'seq-' + i }, 3)) {
                    c.sendText(p)
                }
            }
            await child.waitFor((x) => x.ev === 'deliver' && x.data === 'seq-5')
            for (let i = 0; i < 6; i++) {
                assert.strict.equal(child.count((x) => x.ev === 'deliver' && x.data === 'seq-' + i), 1)
            }
            assert.strict.equal(c.closeCode, null, '合法流量不得被關閉')
            c.destroy()
        })

        it('單片完整訊息不佔用接收中之名額(maxPending=2)', async function() {
            let c = await rawClient(port)
            c.sendText('p1|0|2|{"_mode":"deliver",')
            c.sendText('p2|0|2|{"_mode":"deliver",')
            for (let i = 0; i < 4; i++) {
                c.sendText(pieces('one' + i, { _mode: 'deliver', data: 'one-' + i }, 1)[0])
            }
            await child.waitFor((x) => x.ev === 'deliver' && x.data === 'one-3')
            assert.strict.equal(c.closeCode, null)
            c.sendText('p1|1|2|"data":"p1"}')
            await child.waitFor((x) => x.ev === 'deliver' && x.data === 'p1')
            c.destroy()
        })

        it('Buffer二進位框亦依文字解析, 合法者分派', async function() {
            let c = await rawClient(port)
            c.sendText(pieces('bin', { _mode: 'deliver', data: 'BIN-OK' }, 1)[0], { op: 2 })
            await child.waitFor((x) => x.ev === 'deliver' && x.data === 'BIN-OK')
            c.destroy()
        })

    })

    describe('裁示3: 不跨連線、不跨實例拼接, 不影響原型', function() {

        let port = null
        let port2 = null
        let child = null

        before(async function() {
            port = await getFreePort()
            port2 = await getFreePort()
            child = spawnChild('srvChild.mjs', { opt: { port }, opt2: { port: port2 } })
            pids.push(child.pid)
            await child.waitFor((e) => e.ev === 'open' && e.inst === 1)
            await child.waitFor((e) => e.ev === 'open' && e.inst === 2)
        })

        after(async function() {
            let r = await child.quit()
            assert.strict.equal(r.code, 0)
        })

        it('A連線送前半後斷線, B連線送後半: B被關閉1008且不分派', async function() {
            let ps = pieces('spliceA', { _mode: 'deliver', data: 'SPLICED-CONN' }, 2)
            let a = await rawClient(port)
            a.sendText(ps[0])
            a.destroy()
            await child.waitFor((e) => e.ev === 'clientChange' && e.inst === 1 && e.n === 0)
            let b = await rawClient(port)
            b.sendText(ps[1])
            assert.strict.equal(await b.waitClose(), 1008)
            b.destroy()
            //以一則完整之合法deliver作為事件同步點: 其分派時前面之違規已處理完
            let c = await rawClient(port)
            c.sendText(pieces('after1', { _mode: 'deliver', data: 'AFTER-1' }, 1)[0])
            await child.waitFor((e) => e.ev === 'deliver' && e.data === 'AFTER-1')
            assert.strict.equal(child.count((e) => e.ev === 'deliver' && e.data === 'SPLICED-CONN'), 0)
            c.destroy()
        })

        it('同一連線不跨連線: A送前半, B送後半(皆不斷線)亦不拼接', async function() {
            let ps = pieces('spliceB', { _mode: 'deliver', data: 'SPLICED-LIVE' }, 2)
            let a = await rawClient(port)
            let b = await rawClient(port)
            a.sendText(ps[0])
            b.sendText(ps[1])
            assert.strict.equal(await b.waitClose(), 1008)
            //A之前半仍屬A: A自己補後半可收滿
            a.sendText(ps[1])
            await child.waitFor((e) => e.ev === 'deliver' && e.data === 'SPLICED-LIVE')
            assert.strict.equal(child.count((e) => e.ev === 'deliver' && e.data === 'SPLICED-LIVE'), 1)
            a.destroy()
            b.destroy()
        })

        it('兩個伺服器實例(同行程)不共用暫存: 實例1收前半、實例2收後半不拼接', async function() {
            let ps = pieces('spliceC', { _mode: 'deliver', data: 'SPLICED-INST' }, 2)
            let a = await rawClient(port)
            a.sendText(ps[0])
            let b = await rawClient(port2)
            b.sendText(ps[1])
            assert.strict.equal(await b.waitClose(), 1008)
            let c = await rawClient(port2)
            c.sendText(pieces('after2', { _mode: 'deliver', data: 'AFTER-2' }, 1)[0])
            await child.waitFor((e) => e.ev === 'deliver' && e.data === 'AFTER-2' && e.inst === 2)
            assert.strict.equal(child.count((e) => e.ev === 'deliver' && e.data === 'SPLICED-INST'), 0)
            a.destroy()
            b.destroy()
            c.destroy()
        })

        let ids = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf']
        ids.forEach(function (id) {
            it('pkid=' + id + ': 合法多片訊息可分派, 原型未被寫入', async function() {
                let c = await rawClient(port)
                for (let p of pieces(id, { _mode: 'deliver', data: 'PROTO-' + id }, 3)) {
                    c.sendText(p)
                }
                await child.waitFor((e) => e.ev === 'deliver' && e.data === 'PROTO-' + id)
                //未收滿即違規
                c.sendText(`${id}|0|3|{"a"`)
                c.sendText(`${id}|2|3|x`)
                assert.strict.equal(await c.waitClose(), 1008)
                c.destroy()
                let n0 = child.count((e) => e.ev === 'probe')
                child.send({ cmd: 'probe' })
                let p = await child.waitFor((e) => e.ev === 'probe' && child.count((x) => x.ev === 'probe') > n0)
                assert.strict.deepEqual(p.polluted, [])
            })
        })

    })

    describe('裁示5: 連線關閉即移除該連線之triggerBroadcast監聽', function() {

        let port = null
        let child = null

        before(async function() {
            port = await getFreePort()
            child = spawnChild('srvChild.mjs', { opt: { port } })
            pids.push(child.pid)
            await child.waitFor((e) => e.ev === 'open')
        })

        after(async function() {
            let r = await child.quit()
            assert.strict.equal(r.code, 0)
        })

        async function listeners() {
            let n0 = child.count((e) => e.ev === 'listeners')
            child.send({ cmd: 'listeners' })
            let e = await child.waitNth((x) => x.ev === 'listeners', n0)
            return e.n
        }

        //waitCC, 等到clientChange事件累計達k筆, 回傳最後一筆之在線數
        async function waitCC(k) {
            await child.waitFor(() => child.count((e) => e.ev === 'clientChange') >= k)
            let ccs = child.events.filter((e) => e.ev === 'clientChange')
            return ccs[k - 1].n
        }

        it('反覆連線斷線後監聽數不增加, 在線者各收一次廣播', async function() {
            //12次連線斷線(每次連線與斷線各一筆clientChange)
            for (let i = 0; i < 12; i++) {
                let c = await wsConnect(port)
                assert.strict.equal(await waitCC(2 * i + 1), 1)
                c.close()
                assert.strict.equal(await waitCC(2 * i + 2), 0)
            }
            assert.strict.equal(await listeners(), 0, '全部斷線後監聽數為0')

            //3條在線
            let cs = []
            for (let i = 0; i < 3; i++) {
                cs.push(await wsConnect(port))
            }
            assert.strict.equal(await waitCC(24 + 3), 3)
            assert.strict.equal(await listeners(), 3, '在線3條, 監聽數為3')

            child.send({ cmd: 'broadcast', data: 'HELLO-ALL' })
            for (let c of cs) {
                let m = await c.waitMsg((x) => x._mode === 'broadcast' && x.data === 'HELLO-ALL')
                assert.strict.equal(m.data, 'HELLO-ALL')
            }
            //各收一次
            for (let c of cs) {
                assert.strict.equal(c.msgs.filter((x) => x._mode === 'broadcast' && x.data === 'HELLO-ALL').length, 1)
            }

            //關一條, 監聽數降為2, 其餘仍收廣播
            cs[0].close()
            assert.strict.equal(await waitCC(28), 2)
            assert.strict.equal(await listeners(), 2)
            child.send({ cmd: 'broadcast', data: 'HELLO-2' })
            for (let c of [cs[1], cs[2]]) {
                await c.waitMsg((x) => x._mode === 'broadcast' && x.data === 'HELLO-2')
            }
            cs[1].close()
            cs[2].close()
            assert.strict.equal(await waitCC(30), 0)
            assert.strict.equal(await listeners(), 0)
        })

        it('違規而被關閉之連線亦移除其監聽', async function() {
            let k0 = child.count((e) => e.ev === 'clientChange')
            let c = await rawClient(port)
            assert.strict.equal(await waitCC(k0 + 1), 1)
            assert.strict.equal(await listeners(), 1)
            c.sendText('garbage')
            assert.strict.equal(await c.waitClose(), 1008)
            c.destroy()
            assert.strict.equal(await waitCC(k0 + 2), 0)
            assert.strict.equal(await listeners(), 0)
        })

    })

    describe('裁示4: 伺服端選項maxMessageBytes、maxPending之預設、界線與無效值', function() {

        //withServer, 起子行程伺服器後執行fn, 結束時關閉並驗離開碼
        async function withServer(opt, fn) {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port, ...opt } })
            pids.push(child.pid)
            try {
                await child.waitFor((e) => e.ev === 'open')
                await fn(port, child)
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        }

        it('maxPayload同maxMessageBytes: 框長逾maxMessageBytes由ws以1009關閉, 不進合併器(不是1008)', async function() {
            await withServer({ maxMessageBytes: 5000 }, async function(port) {
                let c = await rawClient(port)
                c.sendText('a|0|1|' + 'x'.repeat(6000))
                assert.strict.equal(await c.waitClose(), 1009)
                c.destroy()
            })
        })

        //每列: [名稱, maxPending之輸入(undefined表未給), 實際有效之上限]
        let pendingCases = [
            ['未給(預設16)', undefined, 16],
            ['最小值1', 1, 1],
            ['最大值256', 256, 256],
            ['257超過上限, 改用預設16', 257, 16],
            ['0, 改用預設16', 0, 16],
            ['-1, 改用預設16', -1, 16],
            ['1.5, 改用預設16', 1.5, 16],
            ['字串abc, 改用預設16', 'abc', 16],
            ['null, 改用預設16', null, 16],
        ]
        pendingCases.forEach(function ([name, v, limit]) {
            it(`maxPending ${name}: 有效上限${limit}則(第${limit}則可存, 第${limit + 1}則違規)`, async function() {
                let opt = v === undefined ? {} : { maxPending: v }
                await withServer(opt, async function(port, child) {
                    let c = await rawClient(port)
                    for (let i = 0; i < limit; i++) {
                        c.sendText(`q${i}|0|2|{`)
                    }
                    //單片訊息不佔名額, 藉其分派確認前面各則皆已處理而未違規
                    c.sendText(pieces('sync', { _mode: 'deliver', data: 'SYNC-LIMIT' }, 1)[0])
                    await child.waitFor((x) => x.ev === 'deliver' && x.data === 'SYNC-LIMIT')
                    assert.strict.equal(c.closeCode, null, `前${limit}則不得違規`)
                    c.sendText(`q${limit}|0|2|{`)
                    assert.strict.equal(await c.waitClose(), 1008)
                    c.destroy()
                })
            })
        })

        it('maxMessageBytes大於2^31-1(ws之maxPayload以32位元運算): 夾制為2147483647, 宣告長度3e9之框仍由ws以1009關閉而非被當成不設限', async function() {
            await withServer({ maxMessageBytes: 3000000000 }, async function(port) {
                let c = await rawClient(port)
                //只送框頭(宣告payload長3e9, 實際僅8位元組): ws於讀完標頭即依maxPayload判定
                c.send(frame(Buffer.alloc(8), { len: 3000000000 }))
                assert.strict.equal(await c.waitClose(), 1009)
                c.destroy()
            })
        })

        it('maxMessageBytes為有效最小值1: 任何封包之累計長度(含固定成本)皆逾上限, 被關閉', async function() {
            await withServer({ maxMessageBytes: 1 }, async function(port) {
                let c = await rawClient(port)
                c.sendText(pieces('tiny', { _mode: 'deliver', data: 'x' }, 1)[0])
                let code = await c.waitClose()
                assert.ok(code === 1008 || code === 1009, '關閉碼: ' + code)
                c.destroy()
            })
        })

        let bytesCases = [
            ['0', 0],
            ['-1', -1],
            ['1.5', 1.5],
            ['字串abc', 'abc'],
            ['null', null],
        ]
        bytesCases.forEach(function ([name, v]) {
            it(`maxMessageBytes為無效值${name}: 改用預設, 合法之3片訊息照常分派而不被關閉`, async function() {
                await withServer({ maxMessageBytes: v }, async function(port, child) {
                    let c = await rawClient(port)
                    let data = 'big-' + name + '-' + 'z'.repeat(3000)
                    for (let p of pieces('okb', { _mode: 'deliver', data }, 3)) {
                        c.sendText(p)
                    }
                    await child.waitFor((x) => x.ev === 'deliver' && x.data === data)
                    assert.strict.equal(c.closeCode, null)
                    c.destroy()
                })
            })
        })

    })

    describe('裁示4: 伺服端選項maxMessageBytes、maxPending之無效值於debug時通報', function() {

        //opt.debug為true時, 無效值經opt.funLog通報(訊息只含程式常數與預設值, 不含傳入之值), 並改用預設
        //每列: [名稱, 鍵, 輸入值, 預設值字串]
        let warnCases = [
            ['maxMessageBytes為0', 'maxMessageBytes', 0, '104857600'],
            ['maxMessageBytes為-1', 'maxMessageBytes', -1, '104857600'],
            ['maxMessageBytes為1.5', 'maxMessageBytes', 1.5, '104857600'],
            ['maxMessageBytes為字串abc', 'maxMessageBytes', 'abc', '104857600'],
            ['maxMessageBytes超過安全整數', 'maxMessageBytes', Number.MAX_SAFE_INTEGER + 2, '104857600'],
            ['maxPending為0', 'maxPending', 0, '16'],
            ['maxPending為257', 'maxPending', 257, '16'],
            ['maxPending為1.5', 'maxPending', 1.5, '16'],
            ['maxPending為字串abc', 'maxPending', 'abc', '16'],
        ]
        warnCases.forEach(function ([name, key, v, def]) {
            it(`debug為true: ${name}時通報一次並改用預設${def}`, async function() {
                let port = await getFreePort()
                let child = spawnChild('srvChild.mjs', { opt: { port, debug: true, [key]: v } })
                pids.push(child.pid)
                try {
                    await child.waitFor((e) => e.ev === 'open')
                    let es = child.events.filter((x) => x.ev === 'optlog' && x.key === key)
                    assert.strict.equal(es.length, 1)
                    assert.strict.equal(es[0].reason, 'invalid')
                    assert.ok(es[0].msg.indexOf('opt.' + key) >= 0, es[0].msg)
                    assert.ok(es[0].msg.endsWith('using default ' + def), es[0].msg)
                }
                finally {
                    let r = await child.quit()
                    assert.strict.equal(r.code, 0)
                }
            })
        })

        it('debug為true: 有效之maxMessageBytes、maxPending不通報', async function() {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port, debug: true, maxMessageBytes: 5000, maxPending: 8 } })
            pids.push(child.pid)
            try {
                await child.waitFor((e) => e.ev === 'open')
                assert.strict.equal(child.count((x) => x.ev === 'optlog' && (x.key === 'maxMessageBytes' || x.key === 'maxPending')), 0)
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

        it('debug未給: 無效值不輸出任何警告(stderr無invalid opt)', async function() {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port, maxMessageBytes: 0, maxPending: 0 } })
            pids.push(child.pid)
            try {
                await child.waitFor((e) => e.ev === 'open')
                assert.strict.equal(child.stderr().indexOf('invalid opt'), -1)
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

    })

    describe('裁示7: 伺服器端無法序列化與切片參數無效不得靜默', function() {

        it('回覆輸出為BigInt: 發出error事件(固定訊息、不含資料)、連線與行程不受影響', async function() {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port } })
            pids.push(child.pid)
            try {
                await child.waitFor((e) => e.ev === 'open')
                let c = await wsConnect(port)
                c.sendObj({ _mode: 'execute', _id: 'big1', func: 'bigint', input: null })
                let e = await child.waitFor((x) => x.ev === 'error' && x.msg === 'can not send message')
                assert.strict.equal(e.err, 'invalid data: must be serializable')
                assert.ok(JSON.stringify(e).indexOf('10n') < 0, '不含資料')
                //其後仍可execute
                assert.strict.equal(await c.execute('add', { p1: 1, p2: 1 }), 2)
                assert.ok(!c.msgs.some((x) => x._id === 'big1'), '無法序列化者不送出任何回覆')
                c.close()
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

        it('strSplitLength為-1: 每次送出皆發出error事件並改用預設, 回覆仍送達', async function() {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port, strSplitLength: -1 } })
            pids.push(child.pid)
            try {
                await child.waitFor((e) => e.ev === 'open')
                let c = await wsConnect(port)
                assert.strict.equal(await c.execute('add', { p1: 3, p2: 4 }), 7)
                assert.strict.equal(await c.execute('add', { p1: 5, p2: 6 }), 11)
                //error事件經eeEmit延後1ms發出, 以事件同步
                await child.waitNth((x) => x.ev === 'error' && x.msg === 'can not send message', 1)
                let es = child.events.filter((x) => x.ev === 'error' && x.msg === 'can not send message')
                assert.strict.equal(es.length, 2, '每次送出各通報一次')
                assert.strict.equal(es[0].err, 'invalid strSplitLength: must be a positive integer')
                c.close()
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

        it('strSplitLength為0或空字串(假值): 與其他無效值同樣通報並改用預設, 不被靜默當成未給', async function() {
            for (let v of [0, '']) {
                let port = await getFreePort()
                let child = spawnChild('srvChild.mjs', { opt: { port, strSplitLength: v } })
                pids.push(child.pid)
                try {
                    await child.waitFor((e) => e.ev === 'open')
                    let c = await wsConnect(port)
                    assert.strict.equal(await c.execute('add', { p1: 3, p2: 4 }), 7, JSON.stringify(v))
                    await child.waitFor((x) => x.ev === 'error' && x.err === 'invalid strSplitLength: must be a positive integer')
                    c.close()
                }
                finally {
                    let r = await child.quit()
                    assert.strict.equal(r.code, 0)
                }
            }
        })

        it('strSplitLength未給(undefined)時使用預設且不通報', async function() {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port } })
            pids.push(child.pid)
            try {
                await child.waitFor((e) => e.ev === 'open')
                let c = await wsConnect(port)
                assert.strict.equal(await c.execute('add', { p1: 3, p2: 4 }), 7)
                assert.strict.equal(child.count((x) => x.ev === 'error'), 0)
                c.close()
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

        it('strSplitLength為"1MB": 同上', async function() {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port, strSplitLength: '1MB' } })
            pids.push(child.pid)
            try {
                await child.waitFor((e) => e.ev === 'open')
                let c = await wsConnect(port)
                assert.strict.equal(await c.execute('add', { p1: 3, p2: 4 }), 7)
                await child.waitFor((x) => x.ev === 'error' && x.err === 'invalid strSplitLength: must be a positive integer')
                assert.strict.equal(child.count((x) => x.ev === 'error' && x.err === 'invalid strSplitLength: must be a positive integer'), 1)
                c.close()
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

    })

    describe('裁示8: 事件派發逐一隔離', function() {

        it('execute、deliver、clientChange、broadcast之監聽者拋錯: 行程不結束、其他監聽者照常、以error事件listener error發出', async function() {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port }, throwOn: ['execute', 'deliver', 'clientChange', 'broadcast'] })
            pids.push(child.pid)
            try {
                await child.waitFor((e) => e.ev === 'open')
                let c = await wsConnect(port)
                //execute: 拋錯之監聽者在前, 記錄與回覆之監聽者在後仍被呼叫
                assert.strict.equal(await c.execute('add', { p1: 7, p2: 8 }), 15)
                c.sendObj({ _mode: 'deliver', data: 'D1' })
                await child.waitFor((x) => x.ev === 'deliver' && x.data === 'D1')
                c.sendObj({ _mode: 'broadcast', data: 'B1' })
                await child.waitFor((x) => x.ev === 'broadcast' && x.data === 'B1')
                for (let name of ['execute', 'deliver', 'clientChange', 'broadcast']) {
                    let e = child.events.find((x) => x.ev === 'error' && x.msg === 'listener error' && x.err && x.err.message === 'boom-in-' + name)
                    assert.ok(e, '應有listener error: ' + name)
                    assert.ok(e.hasErr)
                }
                assert.ok(child.alive())
                //服務不受影響
                assert.strict.equal(await c.execute('add', { p1: 1, p2: 2 }), 3)
                c.close()
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

        it('error之監聽者本身拋錯: 不遞迴、行程不結束、其後之error監聽者仍被呼叫、拋出值不寫入stderr', async function() {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port }, throwOn: ['error'] })
            pids.push(child.pid)
            try {
                await child.waitFor((e) => e.ev === 'open')
                let c = await rawClient(port)
                c.sendText('garbage') //違規, 發出error事件
                await c.waitClose()
                c.destroy()
                await child.waitFor((x) => x.ev === 'error' && x.msg === 'invalid packet')
                //再來一則error, 確認遞迴不會發生且仍服務
                let g = await wsConnect(port)
                assert.strict.equal(await g.execute('add', { p1: 2, p2: 2 }), 4)
                g.close()
                assert.ok(child.alive())
                assert.strict.equal(child.count((x) => x.ev === 'error' && x.msg === 'listener error'), 0, 'error之監聽者拋錯不得再發listener error(遞迴)')
                assert.ok(child.stderr().indexOf('boom-in-error') < 0, '拋出值不得原樣寫入stderr')
                assert.ok(child.stderr().indexOf('[wsemi w-converws] listener threw') >= 0, '安全摘要之標籤須帶本套件名: ' + child.stderr().slice(0, 200))
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

        it('其他事件之監聽者拋錯、且error之監聽者亦拋錯: 行程不結束、不遞迴, stderr之安全摘要標籤帶本套件名且不含拋出值', async function() {
            let port = await getFreePort()
            let child = spawnChild('srvChild.mjs', { opt: { port }, throwOn: ['deliver', 'error'] })
            pids.push(child.pid)
            try {
                await child.waitFor((e) => e.ev === 'open')
                let c = await wsConnect(port)
                c.sendObj({ _mode: 'deliver', data: 'D-BOTH' })
                await child.waitFor((x) => x.ev === 'deliver' && x.data === 'D-BOTH')
                //deliver之監聽者拋錯 -> 發出error(listener error) -> 其後之記錄用error監聽者照常收到, 排在前之拋錯者於stderr輸出固定詞彙之摘要
                await child.waitFor((x) => x.ev === 'error' && x.msg === 'listener error' && x.err && x.err.message === 'boom-in-deliver')
                //再經一次往返, 使stderr之輸出必已到達
                assert.strict.equal(await c.execute('add', { p1: 3, p2: 4 }), 7)
                assert.ok(child.alive())
                assert.ok(child.stderr().indexOf('[wsemi w-converws] listener threw') >= 0, '安全摘要之標籤須帶本套件名: ' + child.stderr().slice(0, 200))
                assert.ok(child.stderr().indexOf('boom-in-') < 0, '拋出值不得原樣寫入stderr')
                c.close()
            }
            finally {
                let r = await child.quit()
                assert.strict.equal(r.code, 0)
            }
        })

    })

})
