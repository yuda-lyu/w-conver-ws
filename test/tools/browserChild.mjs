//以子行程模擬「瀏覽器端」執行WConverwsClient: 設定假之window使環境判定為瀏覽器, 傳輸即由w-websocket-client走瀏覽器分支, 以Node內建之原生WebSocket連線(不經ws套件).
//設定經環境變數CHILD_CONFIG(JSON)傳入: { url, opt }; stdout每行一個JSON事件; stdin每行一個JSON命令: { cmd: 'echo', size } | { cmd: 'push', data } | { cmd: 'quit' }
//window: 使wsemi之環境判定為瀏覽器; self: 使getGlobal()取得頂層物件(其WebSocket為Node內建之原生實作)
globalThis.window = { document: {} }
globalThis.self = globalThis

let { default: WConverwsClient } = await import('../../src/WConverwsClient.mjs')


let cfg = JSON.parse(process.env.CHILD_CONFIG || '{}')


function log(o) {
    process.stdout.write(JSON.stringify(o) + '\n')
}

process.on('uncaughtException', (err) => {
    log({ ev: 'uncaught', msg: String(err && err.message) })
    process.exit(2)
})
process.on('unhandledRejection', (err) => {
    log({ ev: 'unhandled', msg: String(err && err.message) })
    process.exit(2)
})


//記錄實際建立之WebSocket(原生), 供父行程核對binaryType與是否為原生建構子
let OrigWS = globalThis.WebSocket
let recs = []
globalThis.WebSocket = class RecWS extends OrigWS {
    constructor(...args) {
        super(...args)
        recs.push(this)
    }
}


let wo = new WConverwsClient({
    url: cfg.url,
    reconnectionDelay: 100,
    reconnectionDelayMax: 200,
    getToken: () => 'browser-token',
    onTrace: (e) => {
        if (['connect-failed', 'connect-timeout', 'heartbeat-timeout', 'reconnect-schedule', 'ws-error'].includes(e.type)) {
            log({ ev: 'trace', type: e.type, delay: e.delay, attempt: e.attempt, status: e.status })
        }
    },
    ...(cfg.opt || {}),
})
wo.on('connOpen', () => {
    let w = recs[recs.length - 1]
    log({ ev: 'connOpen', n: recs.length, binaryType: w && w.binaryType, native: !!w && w instanceof OrigWS, url: w && w.url })
})
wo.on('connClose', (info) => log({ ev: 'connClose', info }))
wo.on('connReconnect', () => log({ ev: 'connReconnect' }))
wo.on('serverPush', (data, ctx) => log({ ev: 'serverPush', data, mode: ctx.mode }))
wo.on('error', (msg) => log({ ev: 'error', msg }))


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
            wo.close().then(() => process.exit(0))
        }
        else if (c.cmd === 'echo') {
            let s = ''
            for (let i = 0; s.length < c.size; i++) {
                s += (i % 99991).toString(36).padStart(8, '0') + '中😀'
            }
            wo.execute('echo', s).then((r) => log({ ev: 'echo', same: r === s, len: s.length }), (e) => log({ ev: 'echo', err: String(e) }))
        }
        else if (c.cmd === 'push') {
            wo.push(c.data).then(() => log({ ev: 'pushed' }), (e) => log({ ev: 'pushed', err: String(e) }))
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
