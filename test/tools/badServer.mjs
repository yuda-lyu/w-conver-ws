//連不上之對端(測試用): 一律以固定狀態碼回應之http伺服器, 與接受連線而不回應之TCP伺服器
import net from 'net'
import http from 'http'


//listen, 聽127.0.0.1之系統配發埠(或指定埠), 回傳{ port, url, count(), close() }, count為已收到之請求數或連線數
function listen(server, state, port) {
    let socks = new Set()
    server.on('connection', (sk) => {
        socks.add(sk)
        sk.on('error', () => {})
        sk.on('close', () => socks.delete(sk))
    })
    return new Promise((resolve, reject) => {
        server.on('error', reject)
        server.listen({ port, host: '127.0.0.1' }, () => {
            let p = server.address().port
            resolve({
                port: p,
                url: `ws://127.0.0.1:${p}`,
                count: () => state.n,
                close: () => new Promise((resolve) => {
                    for (let sk of socks) {
                        sk.destroy()
                    }
                    server.close(() => resolve())
                }),
            })
        })
    })
}


//startStatus, 任何請求(含升級)皆以status回應
function startStatus(status, port = 0) {
    let state = { n: 0 }
    let server = http.createServer((req, res) => {
        state.n += 1
        res.writeHead(status, { Connection: 'close' })
        res.end()
    })
    server.on('upgrade', (req, sk) => {
        state.n += 1
        sk.end(`HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    })
    return listen(server, state, port)
}


//startSilent, 接受連線而不回應
function startSilent(port = 0) {
    let state = { n: 0 }
    let server = net.createServer(() => {
        state.n += 1
    })
    return listen(server, state, port)
}


export { startStatus, startSilent }
