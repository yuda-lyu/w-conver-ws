import WConverwsClient from './src/WConverwsClient.mjs'
//import WConverwsClient from './dist/w-converws-client.umd.js'

let opt = {
    url: 'ws://127.0.0.1:8080',
    getToken: () => 'demo-token', //每次(重)連線與每則請求前呼叫, 送出 authorization: 'Bearer demo-token'
}

//new
let wo = new WConverwsClient(opt)

wo.on('connOpen', async function() {
    console.log('client nodejs[port:8080]: connOpen')

    //execute
    try {
        let r = await wo.execute('add', { p1: 1, p2: 2 },
            function ({ prog }) {
                console.log('client nodejs[port:8080]: execute prog=', prog)
            })
        console.log('client nodejs[port:8080]: execute: add=', r)
    }
    catch (err) {
        console.log('client nodejs[port:8080]: execute failed', err) //固定詞彙(如'disconnected'、'timeout'、'permission denied')或伺服端pm.reject之值
        return //呼叫失敗(連線中斷、被拒、已close等)即不續做push
    }

    //push, mode為'broadcast'或'deliver'(預設); push之失敗(如'closed'、'disconnected')同樣以reject通知
    try {
        await wo.push('client nodejs[port:8080] push hi', function ({ prog }) {
            console.log('client nodejs[port:8080]: push prog=', prog)
        }, { mode: 'broadcast' })
        console.log('client nodejs[port:8080]: pushed')
    }
    catch (err) {
        console.log('client nodejs[port:8080]: push failed', err)
    }

})
wo.on('connClose', function(reason) {
    console.log('client nodejs[port:8080]: connClose', reason)
})
wo.on('connReconnect', function() {
    console.log('client nodejs[port:8080]: connReconnect')
})
wo.on('error', function(msg) {
    console.log('client nodejs[port:8080]: error=', msg)
})
wo.on('serverPush', async function(data, ctx) {
    console.log('client nodejs[port:8080]: serverPush=', ctx.mode, data)

    //示範用: 收到第一則伺服端推送後關閉並結束
    await wo.close()
})

//node scla.mjs
