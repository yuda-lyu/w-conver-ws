//以子行程啟動WConverwsClient, 供api測試於子行程內驗證「不使行程結束」與連線行為; 設定經環境變數CHILD_CONFIG(JSON)傳入:
//  { opt, throwOn: ['broadcast', ...] }  throwOn之事件各先掛一個會拋錯之監聽者(掛在記錄用監聽者之前)
//stdout每行一個JSON事件; stdin每行一個JSON命令:
//  { cmd: 'execute', id, func, input } | { cmd: 'broadcast', data } | { cmd: 'deliver', data } | { cmd: 'quit' }
import { pathToFileURL } from 'url'


//CWS_SRC_ROOT: 指定src所在之根(新舊版互通驗證用, 見interop.mjs); 未給則用本套件之src
let srcUrl = process.env.CWS_SRC_ROOT ? pathToFileURL(process.env.CWS_SRC_ROOT + '/src/WConverwsClient.mjs').href : new URL('../../src/WConverwsClient.mjs', import.meta.url).href
let { default: WConverwsClient } = await import(srcUrl)


let cfg = JSON.parse(process.env.CHILD_CONFIG || '{}')


function ser(v) {
    if (v instanceof Error) {
        return { name: v.name, code: v.code, message: v.message }
    }
    return v
}


function log(o) {
    process.stdout.write(JSON.stringify(o, (k, v) => (typeof v === 'bigint' ? `${v}n` : v)) + '\n')
}


//指定src根時回報實際載入之模組位置, 供interop.mjs核對所載入者確為指定版本
if (process.env.CWS_SRC_ROOT) {
    log({ ev: 'src', url: srcUrl })
}


//desc, 描述執行結果之型別(JSON無法表達undefined)
function desc(r) {
    if (r === undefined) {
        return { kind: 'undefined' }
    }
    if (r === null) {
        return { kind: 'null' }
    }
    if (typeof r === 'string') {
        return { kind: 'string', len: r.length, head: r.slice(0, 16), tail: r.slice(-16) }
    }
    return { kind: typeof r, value: r }
}


//opt.debug為true時, 以funLog記錄選項檢測之警告(事件optlog: msg、key、reason)
let cliOpt = cfg.opt || {}
if (cliOpt.debug === true) {
    cliOpt.funLog = function (msg, info) {
        log({ ev: 'optlog', msg, key: info && info.key, reason: info && info.reason })
    }
}
let wo = new WConverwsClient(cliOpt)


//會拋錯之監聽者
for (let name of (cfg.throwOn || [])) {
    wo.on(name, function () {
        throw new Error('boom-in-' + name)
    })
}


for (let name of ['open', 'openOnce', 'close', 'reconn']) {
    wo.on(name, function () {
        log({ ev: name })
    })
}
wo.on('error', function (e) {
    log({ ev: 'error', msg: e.msg, hasErr: Object.prototype.hasOwnProperty.call(e, 'err'), err: ser(e.err), keys: Object.keys(e) })
})
wo.on('broadcast', function (data) {
    log({ ev: 'broadcast', data })
})
wo.on('deliver', function (data) {
    log({ ev: 'deliver', data })
})


//stdin命令
let buf = ''
process.stdin.on('data', function (d) {
    buf += d.toString()
    let ls = buf.split(/\r?\n/)
    buf = ls.pop()
    for (let l of ls) {
        if (l === '') {
            continue
        }
        let c = JSON.parse(l)
        if (c.cmd === 'quit') {
            process.exit(0)
        }
        else if (c.cmd === 'execute') {
            let input = c.input
            if (c.inputKind === 'bigint') {
                input = { v: 10n }
            }
            else if (c.inputKind === 'circular') {
                input = {}
                input.self = input
            }
            wo.execute(c.func, input, function (prog) {
                log({ ev: 'prog', id: c.id, prog })
            })
                .then(function (r) {
                    log({ ev: 'result', id: c.id, ...desc(r) })
                })
                .catch(function (e) {
                    log({ ev: 'reject', id: c.id, reason: ser(e) })
                })
        }
        else if (c.cmd === 'broadcast') {
            wo.broadcast(c.data)
        }
        else if (c.cmd === 'deliver') {
            wo.deliver(c.data)
        }
    }
})
process.stdin.on('end', function () {
    process.exit(0)
})


//防懸置: 父行程未結束本行程時自行結束
setTimeout(function () {
    process.exit(3)
}, 120000).unref()
