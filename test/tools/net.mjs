import net from 'net'
import crypto from 'crypto'


//getFreePort, 以作業系統配發空埠後關閉再傳入(供需要已知埠者, 如同一埠重啟伺服器)
export function getFreePort() {
    return new Promise((resolve, reject) => {
        let s = net.createServer()
        s.on('error', reject)
        s.listen(0, '127.0.0.1', function () {
            let p = s.address().port
            s.close(function () {
                resolve(p)
            })
        })
    })
}


//holdPort, 占住指定埠, 回傳可關閉之server
export function holdPort(port) {
    return new Promise((resolve, reject) => {
        let s = net.createServer()
        s.on('error', reject)
        s.listen(port, '127.0.0.1', function () {
            resolve(s)
        })
    })
}


//frame, 組一個WebSocket框
//  opts: { op=1, fin=true, mask=true, rsv=0, len } 其中len可覆寫標頭宣告之長度(不等於實際payload長度, 供測試超過上限)
export function frame(payload, opts = {}) {
    let { op = 1, fin = true, mask = true, rsv = 0 } = opts
    let body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
    let n = opts.len !== undefined ? opts.len : body.length
    let b0 = (fin ? 0x80 : 0) | ((rsv & 7) << 4) | (op & 15)
    let hs = []
    let mk = mask ? 0x80 : 0
    if (n < 126) {
        hs.push(Buffer.from([b0, mk | n]))
    }
    else if (n < 65536) {
        hs.push(Buffer.from([b0, mk | 126, (n >> 8) & 255, n & 255]))
    }
    else {
        let h = Buffer.alloc(10)
        h[0] = b0
        h[1] = mk | 127
        h.writeBigUInt64BE(BigInt(n), 2)
        hs.push(h)
    }
    if (mask) {
        let k = crypto.randomBytes(4)
        let m = Buffer.alloc(body.length)
        for (let i = 0; i < body.length; i++) {
            m[i] = body[i] ^ k[i % 4]
        }
        hs.push(k)
        hs.push(m)
    }
    else {
        hs.push(body)
    }
    return Buffer.concat(hs)
}


//rawClient, 以原始TCP完成WebSocket握手, 可自行送出任意(含不合規)之框; 回傳 { sock, send, sendText, waitClose, destroy }
export function rawClient(port, path = '/') {
    return new Promise((resolve, reject) => {
        let sock = net.connect(port, '127.0.0.1')
        let recv = Buffer.alloc(0)
        let upgraded = false
        let closed = false
        let waiters = []
        let settle = () => {
            //解析伺服器送來之框, 找到關閉框(opcode 8)即取其關閉碼
            let rest = recv
            let i = rest.indexOf('\r\n\r\n')
            if (!upgraded || i < 0) {
                return
            }
            rest = rest.subarray(i + 4)
            while (rest.length >= 2) {
                let op = rest[0] & 15
                let len = rest[1] & 127
                let off = 2
                if (len === 126) {
                    if (rest.length < 4) break
                    len = rest.readUInt16BE(2)
                    off = 4
                }
                if (rest.length < off + len) break
                if (op === 8) {
                    let code = len >= 2 ? rest.readUInt16BE(off) : 1005
                    api.closeCode = code
                    waiters.forEach((w) => w())
                    waiters = []
                    return
                }
                rest = rest.subarray(off + len)
            }
        }
        sock.on('data', function (d) {
            recv = Buffer.concat([recv, d])
            if (!upgraded && recv.indexOf('\r\n\r\n') >= 0) {
                if (recv.toString('latin1', 0, 12).indexOf('101') < 0) {
                    reject(new Error('handshake failed'))
                    return
                }
                upgraded = true
                resolve(api)
            }
            settle()
        })
        sock.on('error', function () {})
        sock.on('close', function () {
            closed = true
            waiters.forEach((w) => w())
            waiters = []
        })
        let api = {
            sock,
            closeCode: null,
            send: (buf) => sock.write(buf),
            sendText: (txt, opts) => sock.write(frame(txt, opts)),
            //waitClose, 等到收到關閉框或連線關閉, 逾時(預設10秒)則拒絕
            waitClose: (ms = 10000) => new Promise((resolve, reject) => {
                if (api.closeCode !== null || closed) {
                    resolve(api.closeCode)
                    return
                }
                let t = setTimeout(() => reject(new Error('waitClose timeout')), ms)
                waiters.push(() => {
                    clearTimeout(t)
                    resolve(api.closeCode)
                })
            }),
            isClosed: () => closed,
            destroy: () => sock.destroy(),
        }
        let key = crypto.randomBytes(16).toString('base64')
        sock.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`)
    })
}


//rawGet, 以原始TCP送一個一般http請求(不升級), 回傳回應之首行與標頭文字
export function rawGet(port, path = '/') {
    return new Promise((resolve, reject) => {
        let sock = net.connect(port, '127.0.0.1')
        let buf = ''
        let t = setTimeout(() => {
            sock.destroy()
            reject(new Error('rawGet timeout'))
        }, 10000)
        sock.on('data', (d) => {
            buf += d.toString('latin1')
        })
        sock.on('error', () => {})
        sock.on('close', () => {
            clearTimeout(t)
            resolve(buf)
        })
        sock.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`)
    })
}


//rawServer, 以原始TCP扮演WebSocket伺服器(完成握手後交給onConn自行送出任意之框, 含不合規者)
//  回傳 { port, conns, close() }, conns為已接受之連線(依序), 每個連線為 { sock, sendText, send, destroy }
export function rawServer(onConn) {
    return new Promise((resolve, reject) => {
        let conns = []
        let sockets = new Set()
        let server = net.createServer(function (sock) {
            sockets.add(sock)
            sock.on('close', () => sockets.delete(sock))
            sock.on('error', function () {})
            let head = Buffer.alloc(0)
            let upgraded = false
            let conn = {
                sock,
                send: (buf) => sock.write(buf),
                sendText: (txt, opts = {}) => sock.write(frame(txt, { mask: false, ...opts })),
                destroy: () => sock.destroy(),
            }
            sock.on('data', function (d) {
                if (upgraded) {
                    //收到用戶端之關閉框(opcode 8)即回關閉框並結束, 否則用戶端須等closeTimeout(30秒)才會判定關閉
                    if (d.length > 0 && (d[0] & 15) === 8) {
                        sock.write(frame(Buffer.from([0x03, 0xe8]), { op: 8, mask: false }))
                        sock.end()
                    }
                    return
                }
                head = Buffer.concat([head, d])
                let i = head.indexOf('\r\n\r\n')
                if (i < 0) {
                    return
                }
                upgraded = true
                let m = /Sec-WebSocket-Key: (.+)\r\n/i.exec(head.toString('latin1'))
                let accept = crypto.createHash('sha1').update(m[1].trim() + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
                sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
                conns.push(conn)
                onConn(conn, conns.length)
            })
        })
        server.on('error', reject)
        server.listen(0, '127.0.0.1', function () {
            resolve({
                port: server.address().port,
                conns,
                close: () => new Promise((resolve) => {
                    for (let s of sockets) {
                        s.destroy()
                    }
                    server.close(() => resolve())
                }),
            })
        })
    })
}
