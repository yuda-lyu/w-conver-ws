# w-converws
An operator for websocket in nodejs and browser.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-converws.svg?style=flat)](https://npmjs.org/package/w-converws) 
[![license](https://img.shields.io/npm/l/w-converws.svg?style=flat)](https://npmjs.org/package/w-converws) 
[![npm download](https://img.shields.io/npm/dt/w-converws.svg)](https://npmjs.org/package/w-converws) 
[![npm download](https://img.shields.io/npm/dm/w-converws.svg)](https://npmjs.org/package/w-converws) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-converws.svg)](https://www.jsdelivr.com/package/npm/w-converws)

## 定位
以WebSocket提供前後端函數執行、廣播與交付之通訊器

## 何時用 / 不適用
- 適用:瀏覽器或Node.js前端以WebSocket呼叫Node.js伺服端函數,並接收伺服端廣播
- 適用:斷線時由用戶端自動重連
- 不適用:瀏覽器端要把通訊放進Web Worker請用`w-converws-client-webworker`;需要socket.io之長輪詢退路請用`w-conversi`
- 不適用:大檔上傳下載請用`w-converhp`;只需把伺服端函數映射到前端呼叫,可用`w-comor-websocket`

## API 一覽
<!-- wpt:api:start files=WConverwsServer.mjs,WConverwsClient.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WConverwsServer | [opt], [opt.port], [opt.strSplitLength], [opt.maxMessageBytes], [opt.maxPending], [opt.debug], [opt.funLog] | 建立WebSocket伺服器 |
| WConverwsClient | opt, [opt.url], [opt.token], [opt.strSplitLength], [opt.maxMessageBytes], [opt.maxPending], [opt.debug], [opt.funLog] | 建立WebSocket使用者(Node.js與Browser)端物件 |

<!-- wpt:api:end -->

## Parts
`w-converws` includes 2 parts: 
* `w-converws-server`: for nodejs server
* `w-converws-client`: for nodejs and browser client

## Installation

### Using npm(ES6 module):
```alias
npm i w-converws
```

#### Example for w-converws-server:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-converws/blob/master/srv.mjs)]
```alias
import WConverwsServer from 'w-converws/dist/w-converws-server.umd.js'

let opt = {
    port: 8080,
}

//new
let wo = new WConverwsServer(opt)

wo.on('open', function() {
    console.log(`Server[port:${opt.port}]: open`)

    //broadcast
    // let n = 0
    // setInterval(() => {
    //     n += 1
    //     let o = {
    //         text: `server broadcast hi(${n})`,
    //         data: new Uint8Array([66, 97, 115]), //support Uint8Array data
    //     }
    //     wo.broadcast(o, function (prog) {
    //         console.log('broadcast prog', prog)
    //     })
    // }, 1000)

})
wo.on('error', function(err) {
    console.log(`Server[port:${opt.port}]: error`, err)
})
wo.on('clientChange', function(clients) {
    console.log(`Server[port:${opt.port}]: now clients: ${clients.length}`)
})
wo.on('execute', function(func, input, callback) {
    console.log(`Server[port:${opt.port}]: execute`, func, input)

    if (func === 'add') {
        let r = input.p1 + input.p2
        callback(r)
    }

})
wo.on('broadcast', function(data) {
    console.log(`Server[port:${opt.port}]: broadcast`, data)
})
wo.on('deliver', function(data) {
    console.log(`Server[port:${opt.port}]: deliver`, data)
})

// Server running at: ws://localhost:8080
// Server[port:8080]: now clients: 1
// Server[port:8080]: execute add { p1: 1, p2: 2 }
// Server[port:8080]: broadcast client nodejs[port:8080] broadcast hi
// Server[port:8080]: deliver client deliver hi
// Server[port:8080]: now clients: 2
// Server[port:8080]: execute add { p1: 1, p2: 2 }
// Server[port:8080]: broadcast client web: broadcast: hi
// Server[port:8080]: deliver client web: deliver: hi
```

#### Example for w-converws-client:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-converws/blob/master/scla.mjs)]
```alias
import WConverwsClient from 'w-converws/dist/w-converws-client.umd.js'

let opt = {
    url: 'ws://localhost:8080',
    token: '*',
}

//new
let wo = new WConverwsClient(opt)

wo.on('open', function() {
    console.log('client nodejs[port:8080]: open')
})
wo.on('openOnce', function() {
    console.log('client nodejs[port:8080]: openOnce')

    //execute
    wo.execute('add', { p1: 1, p2: 2 },
        function (prog) {
            console.log('client nodejs[port:8080]: execute prog=', prog)
        })
        .then(function(r) {
            console.log('client nodejs[port:8080]: execute: add=', r)
        })

    //broadcast
    wo.broadcast('client nodejs[port:8080] broadcast hi', function (prog) {
        console.log('client nodejs[port:8080]: broadcast prog=', prog)
    })

    //deliver
    wo.deliver('client deliver hi', function (prog) {
        console.log('client nodejs[port:8080]: deliver prog=', prog)
    })

})
wo.on('close', function() {
    console.log('client nodejs[port:8080]: close')
})
wo.on('error', function(err) {
    console.log('client nodejs[port:8080]: error=', err)
})
wo.on('reconn', function() {
    console.log('client nodejs[port:8080]: reconn')
})
wo.on('broadcast', function(data) {
    console.log('client nodejs[port:8080]: broadcast=', data)
})
// wo.on('deliver', function(data) { //伺服器目前無法針對client直接deliver
//     console.log('client nodejs[port:8080]: deliver=', data)
// })

// client nodejs[port:8080]: open
// client nodejs[port:8080]: openOnce
// client nodejs[port:8080]: execute prog= 100
// client nodejs[port:8080]: broadcast prog= 100
// client nodejs[port:8080]: deliver prog= 100
// client nodejs[port:8080]: execute: add= 3
```

### In a browser(UMD module):

Add script for w-converws-client.
```alias
<script src="https://yuda-lyu.github.io/w-converws/dist/w-converws-client.umd.js"></script>
```

#### Example for w-converws-client:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-converws/blob/master/web.html)]
```alias
let opt = {
    url: 'ws://localhost:8080',
    token: '*',
}

//new
let WConverwsClient=window['w-converws-client']
let wo = new WConverwsClient(opt)

wo.on('open', function() {
    console.log('client web: open')
})
wo.on('openOnce', function() {
    console.log('client web: openOnce')

    //execute
    wo.execute('add', { p1: 1, p2: 2 },
        function (prog) {
            console.log('client web: execute prog=', prog)
        })
        .then(function(r) {
            console.log('client web: execute: add=', r)
        })

    //broadcast
    wo.broadcast('client web: broadcast: hi', function (prog) {
        console.log('client web: broadcast prog=', prog)
    })

    //deliver
    wo.deliver('client web: deliver: hi', function (prog) {
        console.log('client web: deliver prog=', prog)
    })

})
wo.on('close', function() {
    console.log('client web: close')
})
wo.on('error', function(err) {
    console.log('client web: error=', err)
})
wo.on('reconn', function() {
    console.log('client web: reconn')
})
wo.on('broadcast', function(data) {
    console.log('client web: broadcast=', data)
})
// wo.on('deliver', function(data) { //伺服器目前無法針對client直接deliver
//     console.log('client web: deliver=', data)
// })

// client web: open
// client web: openOnce
// client web: execute prog=100
// client web: broadcast prog=100
// client web: deliver prog=100
// client web: execute: add=3
```

## 用法

伺服端與Node.js用戶端寫在同一支程式(取自`srv.mjs`與`scla.mjs`之精簡):

```alias
import WConverwsServer from 'w-converws/dist/w-converws-server.umd.js'
import WConverwsClient from 'w-converws/dist/w-converws-client.umd.js'

//伺服端
let wos = new WConverwsServer({ port: 8080 })
wos.on('execute', (func, input, callback) => {
    if (func === 'add') {
        callback(input.p1 + input.p2)
    }
})

//用戶端
let woc = new WConverwsClient({ url: 'ws://localhost:8080', token: '*' })
woc.on('openOnce', async () => {
    let r = await woc.execute('add', { p1: 1, p2: 2 })
    console.log(r)
    // => 3
    process.exit(0) //示範用: 伺服端物件未提供停止方法
})
```

## 接收端防護選項
伺服端與用戶端皆可設定下列選項,限制單一連線接收中(尚未收滿)之訊息所佔資源,封包格式與函數介面皆不變:

| 選項 | 預設 | 說明 |
| --- | --- | --- |
| maxMessageBytes | 104857600 (100 MiB) | 單一連線接收中之訊息累計長度上限(字串長度,每片另計固定開銷);伺服端同時作為ws之`maxPayload`(單一框之位元組數,超過2147483647者以2147483647計)。須為正安全整數,無效值改用預設 |
| maxPending | 16 | 單一連線同時接收中之多片訊息數上限,範圍1至256。無效值改用預設 |
| debug | false | 須為`true`才於選項值無效而改用預設時輸出提示 |
| funLog | null | 提示輸出函數`(msg, { fn, reason, key })=>{}`,未給則用`console.warn` |

```alias
let wos = new WConverwsServer({ port: 8080, maxMessageBytes: 20 * 1024 * 1024, maxPending: 8 })
let woc = new WConverwsClient({ url: 'ws://localhost:8080', token: '*', maxMessageBytes: 20 * 1024 * 1024 })
```

接收端對每個連線各自維護暫存,連線關閉即釋放;伺服端另在連線關閉時移除該連線之廣播監聽。

注意: 累計長度以字串長度計,`maxPayload`則以單一框之位元組計;傳輸中日韓等多位元組文字時,單片最多可達`strSplitLength`之3倍位元組,故調小`maxMessageBytes`時請保持其不小於約3倍`strSplitLength`,否則合法之大片會先被ws以1009關閉。

## Breaking changes
行為變更(傳輸協定`pkid|pki|pkn|字串`、切片方式、`execute/broadcast/deliver/clientChange`之參數皆不變,舊版用戶端與伺服端可互通):

- **違規封包即關閉連線**: 封包表頭不符`<非空pkid>|<整數>|<整數>|`、片序號超出總片數、片序不連續(缺片、重複、亂序)、同一訊息總片數改變、累計長度或接收中訊息數逾上限、合併後非合法JSON物件、二進位框內含無效UTF-8,皆視為違規。伺服端發出`error`事件`{ msg: 'invalid packet' }`(不含收到之內容)並以代碼1008關閉該連線,其後該連線之訊息一律捨棄;用戶端發出同一`error`事件後關閉連線並依既有間隔重連。合法傳送端一則訊息之各片連續送出,不受影響;但單一訊息(序列化後之字串長度,另加每片固定開銷)超過預設100 MiB者,須於接收端以`maxMessageBytes`調高(用戶端傳往伺服端者設伺服端,伺服端傳往用戶端者設用戶端;伺服端同時為ws之`maxPayload`)。
- **`open`於實際開始監聽後才發出**: 伺服端綁定失敗(如埠被占用)時發出`error`事件`{ msg: 'can not create websocket', err }`且不發`open`,程序不再因此崩潰。
- **連線層錯誤不再使程序崩潰**: 伺服端對每個連線掛上錯誤處理,協定層錯誤(如未遮罩之框)發出`error`事件`{ msg: 'websocket error', err }`,由ws關閉該連線。
- **假值結果可正常回傳**: 用戶端`execute`之結果為`0`、`false`、`''`、`null`時改為依原值解析(以往誤判為無結果);結果為`undefined`時解析`undefined`。
- **無法序列化之資料**(BigInt、循環參照)或無效之`strSplitLength`(非正整數,含`0`與空字串,改用預設1000000;只有未給或`null`才靜默用預設): 透過`error`事件回報固定訊息,不送出該資料;用戶端`execute`因而未送出時以`'can not send message'`拒絕。
- **事件監聽器拋錯互相隔離**: 某監聽器拋錯不影響同事件之其他監聽器,改以`error`事件`{ msg: 'listener error', err }`回報;`error`監聽器自身拋錯時不再重發事件,僅輸出固定文字提示。

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-converws/WConverwsServer.html).