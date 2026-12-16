import WConverwsServer from './src/WConverwsServer.mjs'
//import WConverwsServer from './dist/w-converws-server.umd.js'

let opt = {
    port: 8080, //預設只綁定 127.0.0.1; 需對外服務者明給 host: '0.0.0.0'
    verifyConn: ({ apiType, authorization }) => {
        //身分驗證責任在使用方: 此處僅示範, 實務須完整驗證token(有效、使用者存在且啟用、部署方授權)
        return authorization === 'Bearer demo-token'
    },
}

//new
let wo = new WConverwsServer(opt)

wo.on('error', function(msg) {
    console.log(`Server[port:${opt.port}]: error`, msg)
})
wo.on('connChange', function(ids) {
    console.log(`Server[port:${opt.port}]: now clients: ${ids.length}`)
})
wo.on('execute', function(func, input, pm, ctx) {
    console.log(`Server[port:${opt.port}]: execute`, func, input)

    if (func === 'add') {
        pm.resolve(input.p1 + input.p2)
    }
    else {
        pm.reject('unknown func')
    }

})
wo.on('clientPush', function(data, ctx) {
    console.log(`Server[port:${opt.port}]: clientPush`, ctx.mode, data)
})

//ready: true為已開始監聽, false為啟動失敗(原因見error事件)
wo.ready.then(function(ok) {
    console.log(`Server[port:${opt.port}]: ready`, ok)
    if (!ok) {
        return
    }

    //pushAll, 對全部連線推送, resolve { total, ok, failed }
    let n = 0
    setInterval(() => {
        n += 1
        let o = {
            text: `server push hi(${n})`,
            data: new Uint8Array([66, 97, 115]), //support Uint8Array data
        }
        wo.pushAll(o, function ({ prog }) {
            console.log('pushAll prog', prog)
        })
            .then(function(r) {
                console.log('pushAll result', r)
            })
    }, 1000)

})

//node srv.mjs
