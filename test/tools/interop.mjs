//新舊版互通驗證工具(非測試檔): 對「新舊伺服器 x 新舊用戶端」四種組合各跑同一組情境, 結果須與「新 x 新」相同
//
//用法: node test/tools/interop.mjs <舊版根> [--out <結果json路徑>]
//  <舊版根>: 含src/之資料夾, 如以npm pack取得舊版tgz解開後之package資料夾; 其node_modules以本庫者解析(解開於本庫之樹下)
//  只連127.0.0.1; 子行程皆windowsHide; 以事件同步; 離開碼非0表示有組合失敗或與新x新不同
//情境: execute、並行20筆execute、跨3片以上之大訊息(兩方向)、用戶端broadcast、用戶端deliver、伺服器broadcast
import fs from 'fs'
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import { getFreePort } from './net.mjs'
import { spawnChild } from './child.mjs'


let args = process.argv.slice(2)
let oldRoot = args[0] ? path.resolve(args[0]) : args[0]
let iOut = args.indexOf('--out')
let outPath = iOut >= 0 ? args[iOut + 1] : null
if (!oldRoot) {
    console.log('usage: node test/tools/interop.mjs <old root containing src/> [--out <json>]')
    process.exit(2)
}
let newRoot = fileURLToPath(new URL('../../', import.meta.url)).replace(/[\\/]$/, '')


let idn = 0
async function exec(cli, func, input) {
    let id = 'i' + (++idn)
    cli.send({ cmd: 'execute', id, func, input })
    return cli.waitFor((e) => (e.ev === 'result' || e.ev === 'reject') && e.id === id, 30000)
}


//runCombo, 跑一個組合, 回傳 { name: 結果摘要 }
async function runCombo(srvRoot, cliRoot) {
    let port = await getFreePort()
    let srv = spawnChild('srvChild.mjs', { opt: { port, strSplitLength: 1000 } }, { CWS_SRC_ROOT: srvRoot })
    let cli = null
    let res = {}
    try {
        await srv.waitFor((e) => e.ev === 'open')
        cli = spawnChild('cliChild.mjs', { opt: { url: `ws://127.0.0.1:${port}`, strSplitLength: 1000 } }, { CWS_SRC_ROOT: cliRoot })
        await cli.waitFor((e) => e.ev === 'openOnce')

        //核對兩端實際載入之模組確為指定版本(不是悄悄載入了本庫之src)
        let urlS = pathToFileURL(srvRoot + '/src/WConverwsServer.mjs').href
        let urlC = pathToFileURL(cliRoot + '/src/WConverwsClient.mjs').href
        if (srv.count((e) => e.ev === 'src' && e.url === urlS) !== 1) {
            throw new Error('server loaded unexpected module')
        }
        if (cli.count((e) => e.ev === 'src' && e.url === urlC) !== 1) {
            throw new Error('client loaded unexpected module')
        }

        //execute
        let r = await exec(cli, 'add', { p1: 1, p2: 2 })
        res.execute = [r.ev, r.value]

        //並行20筆
        let ids = []
        for (let i = 0; i < 20; i++) {
            let id = 'p' + i
            ids.push(id)
            cli.send({ cmd: 'execute', id, func: 'add', input: { p1: i, p2: 100 } })
        }
        let vs = []
        for (let id of ids) {
            let e = await cli.waitFor((x) => x.ev === 'result' && x.id === id, 30000)
            vs.push(e.value)
        }
        res.concurrent20 = vs

        //大訊息, 兩方向皆跨3片以上(strSplitLength 1000)
        let s = 'x'.repeat(3500) + '中文😀|||' + 'y'.repeat(2000)
        let rb = await exec(cli, 'echo', s)
        res.bigEcho = [rb.ev, rb.kind, rb.len, rb.head === s.slice(0, 16), rb.tail === s.slice(-16)]
        let rb2 = await exec(cli, 'big', { n: 5000 })
        res.bigReply = [rb2.ev, rb2.kind, rb2.len]

        //用戶端broadcast
        cli.send({ cmd: 'broadcast', data: { b: '廣播' } })
        let eb = await srv.waitFor((x) => x.ev === 'broadcast' && x.data && x.data.b === '廣播', 30000)
        res.clientBroadcast = eb.data

        //用戶端deliver(多片)
        cli.send({ cmd: 'deliver', data: 'd'.repeat(2500) })
        let ed = await srv.waitFor((x) => x.ev === 'deliver' && typeof x.data === 'string' && x.data.length === 2500, 30000)
        res.clientDeliver = ed.data.length

        //伺服器broadcast(多片)
        srv.send({ cmd: 'broadcast', data: { t: 'z'.repeat(2600) } })
        let es = await cli.waitFor((x) => x.ev === 'broadcast' && x.data && x.data.t && x.data.t.length === 2600, 30000)
        res.serverBroadcast = es.data.t.length

        //全程無error事件
        res.errors = cli.count((e) => e.ev === 'error') + srv.count((e) => e.ev === 'error')
    }
    catch (err) {
        res.failure = String(err && err.message ? err.message : err).slice(0, 300)
    }
    finally {
        if (cli) {
            await cli.quit().catch(() => {})
        }
        await srv.quit().catch(() => {})
    }
    return res
}


let combos = [
    ['新伺服器 x 新用戶端', newRoot, newRoot],
    ['新伺服器 x 舊用戶端', newRoot, oldRoot],
    ['舊伺服器 x 新用戶端', oldRoot, newRoot],
    ['舊伺服器 x 舊用戶端(基準)', oldRoot, oldRoot],
]


let results = {}
for (let [name, s, c] of combos) {
    results[name] = await runCombo(s, c)
}


//比對
let base = JSON.stringify(results['新伺服器 x 新用戶端'])
let bad = 0
let lines = []
for (let [name] of combos) {
    let r = results[name]
    let same = JSON.stringify(r) === base
    let ok = !r.failure && r.errors === 0
    if (!ok || !same) {
        bad++
    }
    lines.push(`${ok && same ? 'PASS' : 'FAIL'}  ${name}  ${r.failure ? 'failure=' + r.failure : ''}${same ? '' : ' (與新x新不同)'}`)
}
console.log(lines.join('\n'))
console.log('新x新結果: ' + base)
if (outPath) {
    fs.writeFileSync(outPath, JSON.stringify({ combos: results, bad }, null, 2))
}
process.exit(bad === 0 ? 0 : 1)
