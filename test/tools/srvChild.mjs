//以子行程啟動WConverwsServer, 供api測試於子行程內驗證「遠端輸入不使行程結束」; 設定經環境變數CHILD_CONFIG(JSON)傳入: { opt }
//stdout每行一個JSON事件: { ev: 'ready', port } | { ev: 'error', msg } | { ev: 'connChange', n } | { ev: 'execute', func } | { ev: 'protoProbe', polluted }
//stdin每行一個JSON命令: { cmd: 'probe' } | { cmd: 'quit' }
import WConverwsServer from '../../src/WConverwsServer.mjs'


let cfg = JSON.parse(process.env.CHILD_CONFIG || '{}')


function log(o) {
    process.stdout.write(JSON.stringify(o) + '\n')
}


//行程層之未捕捉例外一律回報(測試以此判定「不使行程結束」; 此處不吞掉, 回報後照常結束)
process.on('uncaughtException', (err) => {
    log({ ev: 'uncaught', msg: String(err && err.message) })
    process.exit(2)
})
process.on('unhandledRejection', (err) => {
    log({ ev: 'unhandled', msg: String(err && err.message) })
    process.exit(2)
})


let protoBefore = Object.getOwnPropertyNames(Object.prototype).sort().join(',')

let wo = new WConverwsServer({
    port: 0,
    host: '127.0.0.1',
    ...(cfg.opt || {}),
    funLog: (label, safe) => {
        if (label === 'listening' && safe) {
            log({ ev: 'ready', port: safe.port })
        }
    },
})
wo.on('error', (msg) => log({ ev: 'error', msg }))
wo.on('connChange', (ids) => log({ ev: 'connChange', n: ids.length }))
wo.on('execute', (func, input, pm) => {
    log({ ev: 'execute', func })
    pm.resolve(input)
})
wo.ready.then((ok) => {
    if (!ok) {
        log({ ev: 'notReady' })
    }
})


let buf = ''
process.stdin.on('data', (d) => {
    buf += d.toString()
    let ls = buf.split(/\r?\n/)
    buf = ls.pop()
    for (let l of ls) {
        if (l === '') {
            continue
        }
        let c = JSON.parse(l)
        if (c.cmd === 'quit') {
            wo.stop().then(() => process.exit(0))
        }
        else if (c.cmd === 'probe') {
            let now = Object.getOwnPropertyNames(Object.prototype).sort().join(',')
            log({ ev: 'protoProbe', same: now === protoBefore, extra: ({}).polluted })
        }
    }
})
process.stdin.on('end', () => {
    process.exit(0)
})


//防懸置: 父行程未結束本行程時自行結束
setTimeout(() => {
    process.exit(3)
}, 120000).unref()
