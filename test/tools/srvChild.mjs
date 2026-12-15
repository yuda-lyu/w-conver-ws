//以子行程啟動WConverwsServer, 供api測試於子行程內驗證「不使行程結束」; 設定經環境變數CHILD_CONFIG(JSON)傳入:
//  { opt, opt2, throwOn: ['execute', ...] }
//    opt2有給時於同一行程另建第二個伺服器實例(事件記錄之inst為2), 供驗證實例間不共用封包暫存
//    throwOn之事件各先掛一個會拋錯之監聽者(掛在記錄用監聽者之前)
//stdout每行一個JSON事件; stdin每行一個JSON命令: { cmd: 'broadcast', data, inst } | { cmd: 'listeners', inst } | { cmd: 'probe' } | { cmd: 'quit' }
import { pathToFileURL } from 'url'


//CWS_SRC_ROOT: 指定src所在之根(新舊版互通驗證用, 見interop.mjs); 未給則用本套件之src
let srcUrl = process.env.CWS_SRC_ROOT ? pathToFileURL(process.env.CWS_SRC_ROOT + '/src/WConverwsServer.mjs').href : new URL('../../src/WConverwsServer.mjs', import.meta.url).href
let { default: WConverwsServer } = await import(srcUrl)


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


function mk(opt, inst) {

    //opt.debug為true時, 以funLog記錄選項檢測之警告(事件optlog: msg、key、reason)
    if (opt && opt.debug === true) {
        opt.funLog = function (msg, info) {
            log({ ev: 'optlog', inst, msg, key: info && info.key, reason: info && info.reason })
        }
    }

    let wo = new WConverwsServer(opt)

    //會拋錯之監聽者
    for (let name of (cfg.throwOn || [])) {
        wo.on(name, function () {
            throw new Error('boom-in-' + name)
        })
    }

    wo.on('open', function () {
        log({ ev: 'open', inst })
    })
    wo.on('error', function (e) {
        log({ ev: 'error', inst, msg: e.msg, hasErr: Object.prototype.hasOwnProperty.call(e, 'err'), err: ser(e.err), keys: Object.keys(e) })
    })
    wo.on('clientChange', function (clients) {
        log({ ev: 'clientChange', inst, n: clients.length })
    })
    wo.on('broadcast', function (data) {
        log({ ev: 'broadcast', inst, data })
    })
    wo.on('deliver', function (data) {
        log({ ev: 'deliver', inst, data })
    })
    wo.on('execute', function (func, input, reply, sendData) {
        log({ ev: 'execute', inst, func })
        if (func === 'add') {
            reply(input.p1 + input.p2)
        }
        else if (func === 'echo') {
            reply(input)
        }
        else if (func === 'falsy0') {
            reply(0)
        }
        else if (func === 'falsyFalse') {
            reply(false)
        }
        else if (func === 'falsyEmpty') {
            reply('')
        }
        else if (func === 'falsyNull') {
            reply(null)
        }
        else if (func === 'falsyUndef') {
            reply(undefined)
        }
        else if (func === 'bigint') {
            reply(10n)
        }
        else if (func === 'big') {
            reply('x'.repeat(input.n))
        }
    })

    return wo
}


let wos = {}
wos[1] = mk(cfg.opt || {}, 1)
if (cfg.opt2) {
    wos[2] = mk(cfg.opt2, 2)
}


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
        let inst = c.inst || 1
        if (c.cmd === 'quit') {
            process.exit(0)
        }
        else if (c.cmd === 'broadcast') {
            wos[inst].broadcast(c.data, function (p) {
                log({ ev: 'broadcastProg', inst, p })
            })
        }
        else if (c.cmd === 'listeners') {
            log({ ev: 'listeners', inst, n: wos[inst].listenerCount('triggerBroadcast') })
        }
        else if (c.cmd === 'probe') {
            //原型是否被寫入(以封包序號鍵_0~_9與0~9為例)
            let keys = []
            for (let i = 0; i < 10; i++) {
                keys.push('_' + i, String(i))
            }
            let polluted = []
            for (let k of keys) {
                if ({}[k] !== undefined) polluted.push('{}.' + k)
                if (Object[k] !== undefined) polluted.push('Object.' + k)
                if (Object.prototype.toString[k] !== undefined) polluted.push('toString.' + k)
                if (Function.prototype[k] !== undefined) polluted.push('Function.prototype.' + k)
                if (Array.prototype[k] !== undefined && k.charAt(0) === '_') polluted.push('Array.prototype.' + k)
            }
            log({ ev: 'probe', polluted })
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
