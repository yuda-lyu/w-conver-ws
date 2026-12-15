import assert from 'assert'
import { getFreePort, rawServer } from './tools/net.mjs'
import { spawnChild, isGone } from './tools/child.mjs'


//任務裁示3(用戶端每次連線一份合併暫存、違規之處置)、6(假值輸出)、7(用戶端未送出須reject、切片參數無效)、8(用戶端監聽者隔離)、1(用戶端ws錯誤不使行程結束)
//伺服器與用戶端皆於子行程內起(用戶端無停止函數, 以子行程結束收尾), 真實ws連線(127.0.0.1)


let pids = []


after(function() {
    for (let pid of pids) {
        assert.ok(isGone(pid), '子行程殘留: ' + pid)
    }
})


async function startPair(srvOpt = {}, cliOpt = {}, throwOn = []) {
    let port = await getFreePort()
    let srv = spawnChild('srvChild.mjs', { opt: { port, ...srvOpt } })
    pids.push(srv.pid)
    await srv.waitFor((e) => e.ev === 'open')
    let cli = spawnChild('cliChild.mjs', { opt: { url: `ws://127.0.0.1:${port}`, ...cliOpt }, throwOn })
    pids.push(cli.pid)
    await cli.waitFor((e) => e.ev === 'openOnce')
    return { port, srv, cli }
}


async function stopPair(p) {
    let r1 = await p.cli.quit()
    let r2 = await p.srv.quit()
    assert.strict.equal(r1.code, 0, '用戶端子行程離開碼')
    assert.strict.equal(r2.code, 0, '伺服器子行程離開碼')
}


let idn = 0
//exec, 對用戶端子行程下execute命令並等結果事件
async function exec(cli, func, input, extra = {}) {
    let id = 'x' + (++idn)
    cli.send({ cmd: 'execute', id, func, input, ...extra })
    return cli.waitFor((e) => (e.ev === 'result' || e.ev === 'reject') && e.id === id)
}


describe('api-client', function() {

    describe('裁示6: 假值輸出能落定', function() {

        let p = null

        before(async function() {
            p = await startPair()
        })

        after(async function() {
            await stopPair(p)
        })

        it('輸出0原樣resolve', async function() {
            let r = await exec(p.cli, 'falsy0')
            assert.strict.deepEqual([r.ev, r.kind, r.value], ['result', 'number', 0])
        })

        it('輸出false原樣resolve', async function() {
            let r = await exec(p.cli, 'falsyFalse')
            assert.strict.deepEqual([r.ev, r.kind, r.value], ['result', 'boolean', false])
        })

        it('輸出空字串原樣resolve', async function() {
            let r = await exec(p.cli, 'falsyEmpty')
            assert.strict.deepEqual([r.ev, r.kind, r.len], ['result', 'string', 0])
        })

        it('輸出null原樣resolve', async function() {
            let r = await exec(p.cli, 'falsyNull')
            assert.strict.deepEqual([r.ev, r.kind], ['result', 'null'])
        })

        it('輸出undefined(序列化後無output鍵)resolve為undefined', async function() {
            let r = await exec(p.cli, 'falsyUndef')
            assert.strict.deepEqual([r.ev, r.kind], ['result', 'undefined'])
        })

        it('真值輸出(1、物件、字串)行為不變', async function() {
            let r1 = await exec(p.cli, 'add', { p1: 1, p2: 2 })
            assert.strict.deepEqual([r1.kind, r1.value], ['number', 3])
            let r2 = await exec(p.cli, 'echo', { a: [1, 'b'] })
            assert.strict.deepEqual([r2.kind, r2.value], ['object', { a: [1, 'b'] }])
            let r3 = await exec(p.cli, 'echo', 'abc')
            assert.strict.deepEqual([r3.kind, r3.len, r3.head], ['string', 3, 'abc'])
        })

        it('假值輸出不再發出can not find _id and output in data之error事件', async function() {
            assert.strict.equal(p.cli.count((e) => e.ev === 'error' && e.msg === 'can not find _id and output in data'), 0)
        })

        it('進度回調: 每次execute回報進度, 最後為100', async function() {
            let id = 'prog1'
            p.cli.send({ cmd: 'execute', id, func: 'add', input: { p1: 1, p2: 1 } })
            await p.cli.waitFor((e) => e.ev === 'result' && e.id === id)
            let ps = p.cli.events.filter((e) => e.ev === 'prog' && e.id === id).map((e) => e.prog)
            assert.ok(ps.length >= 1)
            assert.strict.equal(ps[ps.length - 1], 100)
        })

    })

    describe('既有行為: execute/broadcast/deliver、3片以上之大訊息、並行20筆', function() {

        let p = null

        before(async function() {
            //切片長度各1000字元: 大訊息跨3片以上
            p = await startPair({ strSplitLength: 1000 }, { strSplitLength: 1000 })
        })

        after(async function() {
            await stopPair(p)
        })

        it('用戶端送出與伺服器回覆各跨3片以上之訊息', async function() {
            let s = 'x'.repeat(3500) + '中文😀|||' + 'y'.repeat(2000)
            let id = 'bigecho'
            p.cli.send({ cmd: 'execute', id, func: 'echo', input: s })
            let r = await p.cli.waitFor((e) => e.ev === 'result' && e.id === id)
            assert.strict.equal(r.kind, 'string')
            assert.strict.equal(r.len, s.length)
            assert.strict.equal(r.head, s.slice(0, 16))
            assert.strict.equal(r.tail, s.slice(-16))
            //進度: 多片時之進度為遞增且最後為100
            let ps = p.cli.events.filter((e) => e.ev === 'prog' && e.id === id).map((e) => e.prog)
            assert.ok(ps.length >= 3, '至少3片: ' + ps.length)
            assert.strict.equal(ps[ps.length - 1], 100)
            for (let i = 1; i < ps.length; i++) {
                assert.ok(ps[i] > ps[i - 1])
            }
        })

        it('伺服器回覆很大之輸出(5000字元, 跨多片)', async function() {
            let r = await exec(p.cli, 'big', { n: 5000 })
            assert.strict.deepEqual([r.kind, r.len], ['string', 5000])
        })

        it('並行20筆execute結果各自正確', async function() {
            let ids = []
            for (let i = 0; i < 20; i++) {
                let id = 'c' + i
                ids.push(id)
                p.cli.send({ cmd: 'execute', id, func: 'add', input: { p1: i, p2: 100 } })
            }
            for (let i = 0; i < 20; i++) {
                let r = await p.cli.waitFor((e) => e.ev === 'result' && e.id === ids[i])
                assert.strict.equal(r.value, i + 100, ids[i])
            }
        })

        it('用戶端broadcast: 伺服器收到broadcast事件', async function() {
            p.cli.send({ cmd: 'broadcast', data: { b: '用戶端廣播' } })
            let e = await p.srv.waitFor((x) => x.ev === 'broadcast' && x.data && x.data.b === '用戶端廣播')
            assert.strict.deepEqual(e.data, { b: '用戶端廣播' })
        })

        it('用戶端deliver: 伺服器收到deliver事件', async function() {
            p.cli.send({ cmd: 'deliver', data: 'x'.repeat(2500) })
            let e = await p.srv.waitFor((x) => x.ev === 'deliver' && typeof x.data === 'string' && x.data.length === 2500)
            assert.ok(e)
        })

        it('伺服器broadcast: 用戶端收到broadcast事件(3片以上)', async function() {
            let data = { t: 'z'.repeat(2600) }
            p.srv.send({ cmd: 'broadcast', data })
            let e = await p.cli.waitFor((x) => x.ev === 'broadcast' && x.data && x.data.t && x.data.t.length === 2600)
            assert.strict.deepEqual(e.data, data)
        })

    })

    describe('裁示7: 用戶端未送出須reject、切片參數無效', function() {

        let p = null

        before(async function() {
            p = await startPair()
        })

        after(async function() {
            await stopPair(p)
        })

        it('輸入含BigInt: Promise reject can not send message, 並發出error事件(固定訊息不含資料)', async function() {
            let r = await exec(p.cli, 'echo', null, { inputKind: 'bigint' })
            assert.strict.equal(r.ev, 'reject')
            assert.strict.equal(r.reason, 'can not send message')
            //error事件經eeEmit延後1ms發出, 以事件同步
            let e = await p.cli.waitFor((x) => x.ev === 'error' && x.msg === 'can not send message')
            assert.ok(e, '應發出error事件')
            assert.strict.equal(e.err, 'invalid data: must be serializable')
            assert.ok(JSON.stringify(e).indexOf('10n') < 0)
        })

        it('輸入為循環參照: 同上reject', async function() {
            let r = await exec(p.cli, 'echo', null, { inputKind: 'circular' })
            assert.strict.equal(r.ev, 'reject')
            assert.strict.equal(r.reason, 'can not send message')
        })

        it('reject後連線與其後之execute不受影響', async function() {
            let r = await exec(p.cli, 'add', { p1: 5, p2: 6 })
            assert.strict.deepEqual([r.ev, r.value], ['result', 11])
            assert.strict.equal(p.srv.count((e) => e.ev === 'execute' && e.func === 'echo'), 0, '未送出者伺服器不會收到')
        })

    })

    describe('裁示7: 用戶端strSplitLength無效', function() {

        it('strSplitLength為-1: 每次傳送發出error事件, 改用預設仍送達', async function() {
            let p = await startPair({}, { strSplitLength: -1 })
            try {
                let r = await exec(p.cli, 'add', { p1: 1, p2: 9 })
                assert.strict.deepEqual([r.ev, r.value], ['result', 10])
                await p.cli.waitFor((e) => e.ev === 'error' && e.msg === 'can not send message')
                let es = p.cli.events.filter((e) => e.ev === 'error' && e.msg === 'can not send message')
                assert.strict.equal(es.length, 1)
                assert.strict.equal(es[0].err, 'invalid strSplitLength: must be a positive integer')
            }
            finally {
                await stopPair(p)
            }
        })

    })

    describe('裁示7(假值): 用戶端strSplitLength為0', function() {

        it('strSplitLength為0: 與其他無效值同樣通報並改用預設, 不被靜默當成未給', async function() {
            let p = await startPair({}, { strSplitLength: 0 })
            try {
                let r = await exec(p.cli, 'add', { p1: 2, p2: 9 })
                assert.strict.deepEqual([r.ev, r.value], ['result', 11])
                await p.cli.waitFor((e) => e.ev === 'error' && e.msg === 'can not send message')
                let e = p.cli.events.find((x) => x.ev === 'error' && x.msg === 'can not send message')
                assert.strict.equal(e.err, 'invalid strSplitLength: must be a positive integer')
            }
            finally {
                await stopPair(p)
            }
        })

    })

    describe('裁示4: 用戶端選項maxMessageBytes、maxPending之無效值於debug時通報', function() {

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
                let p = await startPair({}, { debug: true, [key]: v })
                try {
                    let es = p.cli.events.filter((x) => x.ev === 'optlog' && x.key === key)
                    assert.strict.equal(es.length, 1)
                    assert.strict.equal(es[0].reason, 'invalid')
                    assert.ok(es[0].msg.indexOf('opt.' + key) >= 0, es[0].msg)
                    assert.ok(es[0].msg.endsWith('using default ' + def), es[0].msg)
                }
                finally {
                    await stopPair(p)
                }
            })
        })

        it('debug為true: 有效之maxMessageBytes、maxPending不通報', async function() {
            let p = await startPair({}, { debug: true, maxMessageBytes: 5000, maxPending: 8 })
            try {
                assert.strict.equal(p.cli.count((x) => x.ev === 'optlog' && (x.key === 'maxMessageBytes' || x.key === 'maxPending')), 0)
            }
            finally {
                await stopPair(p)
            }
        })

    })

    describe('裁示8: 用戶端事件派發逐一隔離', function() {

        it('broadcast與deliver之監聽者拋錯: 行程不結束、其他監聽者照常、error事件listener error', async function() {
            let p = await startPair({}, {}, ['broadcast', 'open', 'close'])
            try {
                p.srv.send({ cmd: 'broadcast', data: 'B-THROW' })
                await p.cli.waitFor((e) => e.ev === 'broadcast' && e.data === 'B-THROW')
                let e = p.cli.events.find((x) => x.ev === 'error' && x.msg === 'listener error' && x.err && x.err.message === 'boom-in-broadcast')
                assert.ok(e, '應有listener error')
                assert.ok(p.cli.alive())
                //open之監聽者亦拋錯(openOnce已過, 但open事件於重連時再發), 行程服務不受影響
                let r = await exec(p.cli, 'add', { p1: 1, p2: 1 })
                assert.strict.deepEqual([r.ev, r.value], ['result', 2])
            }
            finally {
                await stopPair(p)
            }
        })

    })

    describe('裁示3: 用戶端違規封包之處置與每次連線一份合併暫存', function() {

        let port = null
        let srv = null
        let cli = null
        let conns = []

        //hostile: 第n條連線之行為由cases[n-1]決定(函數(conn)), 超過者不送任何東西
        let cases = []

        before(async function() {
            port = await getFreePort()
            srv = await rawServer(port, function (conn, n) {
                conns.push(conn)
                let f = cases[n - 1]
                if (f) {
                    f(conn)
                }
            })
        })

        after(async function() {
            if (cli) {
                let r = await cli.quit()
                assert.strict.equal(r.code, 0)
            }
            await srv.close()
        })

        function startCli(opt = {}) {
            cli = spawnChild('cliChild.mjs', { opt: { url: `ws://127.0.0.1:${port}`, ...opt } })
            pids.push(cli.pid)
            return cli
        }

        it('違規封包: error事件invalid packet(不附內容)、關閉後依原機制重連、其後之連線之合法訊息照常收發', async function() {
            //第1條連線送違規封包, 第2條連線(重連後)送合法之broadcast
            cases[0] = (conn) => {
                conn.sendText('a|Infinity|Infinity|SECRET-PAYLOAD')
            }
            cases[1] = (conn) => {
                conn.sendText('ok1|0|1|{"_mode":"broadcast","data":"AFTER-RECONN"}')
            }
            startCli()
            let e = await cli.waitFor((x) => x.ev === 'error' && x.msg === 'invalid packet')
            assert.strict.deepEqual(e.keys, ['msg'])
            assert.strict.equal(e.hasErr, false)
            assert.ok(JSON.stringify(cli.events).indexOf('SECRET-PAYLOAD') < 0, '不得含收到之內容')
            await cli.waitFor((x) => x.ev === 'close')
            await cli.waitFor((x) => x.ev === 'reconn')
            let b = await cli.waitFor((x) => x.ev === 'broadcast' && x.data === 'AFTER-RECONN')
            assert.ok(b)
            assert.ok(cli.alive())
            assert.strict.equal(conns.length, 2, '重連後共2條連線')
        })

        it('違規後同連線其後收到之合法封包一律丟棄(不分派)', async function() {
            let k = conns.length
            cases[k] = (conn) => {
                conn.sendText('bad|5|2|x') //違規
                conn.sendText('late1|0|1|{"_mode":"broadcast","data":"LATE-SAME-CONN"}')
            }
            cases[k + 1] = (conn) => {
                conn.sendText('sync1|0|1|{"_mode":"broadcast","data":"SYNC-NEXT-CONN"}')
            }
            let n0 = cli.count((x) => x.ev === 'error' && x.msg === 'invalid packet')
            //觸發重連: 伺服器關閉上一條連線
            conns[k - 1].destroy()
            await cli.waitFor((x) => x.ev === 'error' && x.msg === 'invalid packet' && cli.count((y) => y.ev === 'error' && y.msg === 'invalid packet') > n0)
            await cli.waitFor((x) => x.ev === 'broadcast' && x.data === 'SYNC-NEXT-CONN')
            assert.strict.equal(cli.count((x) => x.ev === 'broadcast' && x.data === 'LATE-SAME-CONN'), 0)
        })

        it('不跨連線拼接: 連線1收前半(斷線), 連線2收後半 -> 違規而非分派', async function() {
            let k = conns.length
            let half = '{"_mode":"broadcast","data":"SPLICED-CLIENT"}'
            cases[k] = (conn) => {
                conn.sendText('splice|0|2|' + half.slice(0, 20))
                setTimeout(() => conn.destroy(), 50)
            }
            cases[k + 1] = (conn) => {
                conn.sendText('splice|1|2|' + half.slice(20))
            }
            cases[k + 2] = (conn) => {
                conn.sendText('sync2|0|1|{"_mode":"broadcast","data":"SYNC-SPLICE"}')
            }
            let n0 = cli.count((x) => x.ev === 'error' && x.msg === 'invalid packet')
            conns[k - 1].destroy()
            await cli.waitFor((x) => x.ev === 'broadcast' && x.data === 'SYNC-SPLICE', 20000)
            assert.strict.equal(cli.count((x) => x.ev === 'error' && x.msg === 'invalid packet'), n0 + 1, '後半在新連線為違規')
            assert.strict.equal(cli.count((x) => x.ev === 'broadcast' && x.data === 'SPLICED-CLIENT'), 0)
        })

        it('用戶端收到不合規之ws框(伺服器端遮罩之框)不使行程結束, 並重連', async function() {
            let k = conns.length
            cases[k] = (conn) => {
                conn.send(Buffer.concat([Buffer.from([0x81, 0x85, 1, 2, 3, 4]), Buffer.from('hello')])) //伺服器送出遮罩之框為不合規
            }
            cases[k + 1] = (conn) => {
                conn.sendText('sync3|0|1|{"_mode":"broadcast","data":"SYNC-BADFRAME"}')
            }
            conns[k - 1].destroy()
            await cli.waitFor((x) => x.ev === 'error' && x.msg === 'websocket error', 20000)
            await cli.waitFor((x) => x.ev === 'broadcast' && x.data === 'SYNC-BADFRAME', 20000)
            assert.ok(cli.alive(), '用戶端行程不得結束')
        })

        it('用戶端上限: maxMessageBytes與maxPending(小值)超過即違規', async function() {
            //另起一個設定小上限之用戶端
            let r0 = await cli.quit()
            assert.strict.equal(r0.code, 0)
            let k = conns.length
            cases[k] = (conn) => {
                conn.sendText('m|0|9|' + 'x'.repeat(400))
                conn.sendText('m|1|9|' + 'x'.repeat(400))
                conn.sendText('m|2|9|' + 'x'.repeat(400)) //累計超過1000
            }
            cases[k + 1] = (conn) => {
                conn.sendText('p1|0|2|{')
                conn.sendText('p2|0|2|{')
                conn.sendText('p3|0|2|{') //超過maxPending=2
            }
            cases[k + 2] = (conn) => {
                conn.sendText('sync4|0|1|{"_mode":"broadcast","data":"SYNC-LIMIT"}')
            }
            startCli({ maxMessageBytes: 1000, maxPending: 2 })
            await cli.waitFor((x) => x.ev === 'error' && x.msg === 'invalid packet')
            await cli.waitFor((x) => x.ev === 'broadcast' && x.data === 'SYNC-LIMIT', 20000)
            assert.strict.equal(cli.count((x) => x.ev === 'error' && x.msg === 'invalid packet'), 2, '兩次違規各一次')
        })

        it('用戶端之maxMessageBytes為無效值時改用預設(合法大訊息仍可收)', async function() {
            let r0 = await cli.quit()
            assert.strict.equal(r0.code, 0)
            let k = conns.length
            cases[k] = (conn) => {
                conn.sendText('big|0|1|{"_mode":"broadcast","data":"' + 'x'.repeat(5000) + '"}')
            }
            startCli({ maxMessageBytes: -5, maxPending: 'abc' })
            let e = await cli.waitFor((x) => x.ev === 'broadcast' && x.data && x.data.length === 5000)
            assert.ok(e)
            assert.strict.equal(cli.count((x) => x.ev === 'error' && x.msg === 'invalid packet'), 0)
        })

        //每列: [名稱, maxPending之輸入(undefined表未給), 實際有效之上限]
        let pendingCases = [
            ['未給(預設16)', undefined, 16],
            ['最小值1', 1, 1],
            ['最大值256', 256, 256],
            ['257超過上限, 改用預設16', 257, 16],
            ['0, 改用預設16', 0, 16],
            ['1.5, 改用預設16', 1.5, 16],
        ]
        pendingCases.forEach(function ([name, v, limit], idx) {
            it(`用戶端maxPending ${name}: 有效上限${limit}則(第${limit}則可存, 第${limit + 1}則違規)`, async function() {
                let tag = 'pc' + idx
                let r0 = await cli.quit()
                assert.strict.equal(r0.code, 0)
                let k = conns.length
                cases[k] = (conn) => {
                    for (let i = 0; i < limit; i++) {
                        conn.sendText(`${tag}-${i}|0|2|{`)
                    }
                    //單片訊息不佔名額, 藉其分派確認前面各則皆已處理而未違規
                    conn.sendText(`${tag}-sync|0|1|{"_mode":"broadcast","data":"SYNC-${tag}"}`)
                    conn.sendText(`${tag}-${limit}|0|2|{`) //第limit+1則
                }
                cases[k + 1] = (conn) => {
                    conn.sendText(`${tag}-ok|0|1|{"_mode":"broadcast","data":"AFTER-${tag}"}`)
                }
                startCli(v === undefined ? {} : { maxPending: v })
                //SYNC能分派, 表示前limit則皆未違規(違規即丟棄其後之封包); 同批封包之第limit+1則違規事件可能與SYNC事件幾乎同時到, 故不在此斷言違規次數
                await cli.waitFor((x) => x.ev === 'broadcast' && x.data === 'SYNC-' + tag)
                await cli.waitFor((x) => x.ev === 'error' && x.msg === 'invalid packet')
                await cli.waitFor((x) => x.ev === 'broadcast' && x.data === 'AFTER-' + tag, 20000)
                assert.strict.equal(cli.count((x) => x.ev === 'error' && x.msg === 'invalid packet'), 1)
            })
        })

        it('用戶端之maxMessageBytes為無效值0、1.5、null時改用預設(合法大訊息仍可收)', async function() {
            for (let [i, v] of [0, 1.5, null].entries()) {
                let r0 = await cli.quit()
                assert.strict.equal(r0.code, 0)
                let k = conns.length
                cases[k] = (conn) => {
                    conn.sendText('bigv' + i + '|0|1|{"_mode":"broadcast","data":"' + 'x'.repeat(4000 + i) + '"}')
                }
                startCli({ maxMessageBytes: v })
                await cli.waitFor((x) => x.ev === 'broadcast' && x.data && x.data.length === 4000 + i)
                assert.strict.equal(cli.count((x) => x.ev === 'error' && x.msg === 'invalid packet'), 0)
            }
        })

        it('裁示6: execute回覆之_id缺漏、空字串或非字串(數字、null、物件)時發出error事件can not find _id and output in data, 不使行程結束', async function() {
            if (cli) {
                let r0 = await cli.quit()
                assert.strict.equal(r0.code, 0)
            }
            let k = conns.length
            cases[k] = (conn) => {
                conn.sendText('e1|0|1|{"_mode":"execute","output":1}') //缺_id
                conn.sendText('e2|0|1|{"_mode":"execute","_id":"","output":1}') //空字串
                conn.sendText('e3|0|1|{"_mode":"execute","_id":5,"output":1}') //數字
                conn.sendText('e4|0|1|{"_mode":"execute","_id":null,"output":1}') //null
                conn.sendText('e5|0|1|{"_mode":"execute","_id":{"a":1},"output":1}') //物件
                conn.sendText('e6|0|1|{"_mode":"execute","_id":"no-such-pending-id","output":1}') //字串_id但無人等待: 不通報
                conn.sendText('sync-id|0|1|{"_mode":"broadcast","data":"SYNC-ID"}')
            }
            startCli()
            await cli.waitFor((x) => x.ev === 'broadcast' && x.data === 'SYNC-ID')
            assert.strict.equal(cli.count((x) => x.ev === 'error' && x.msg === 'can not find _id and output in data'), 5)
            assert.ok(cli.alive())
        })

        it('用戶端之maxMessageBytes為有效最小值1: 任何封包之累計長度(含固定成本)皆逾上限而違規(置於最後, 其後會持續重連)', async function() {
            let r0 = await cli.quit()
            assert.strict.equal(r0.code, 0)
            let k = conns.length
            cases[k] = (conn) => {
                conn.sendText('tiny|0|1|{"_mode":"broadcast","data":"TINY-NOT-DISPATCHED"}')
            }
            startCli({ maxMessageBytes: 1 })
            await cli.waitFor((x) => x.ev === 'error' && x.msg === 'invalid packet')
            assert.strict.equal(cli.count((x) => x.ev === 'broadcast'), 0)
        })

    })

})
