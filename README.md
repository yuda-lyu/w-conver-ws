# w-conver-ws
An operator for websocket in nodejs and browser.

![language](https://img.shields.io/badge/language-JavaScript-orange.svg) 
[![npm version](http://img.shields.io/npm/v/w-conver-ws.svg?style=flat)](https://npmjs.org/package/w-conver-ws) 
[![license](https://img.shields.io/npm/l/w-conver-ws.svg?style=flat)](https://npmjs.org/package/w-conver-ws) 
[![npm download](https://img.shields.io/npm/dt/w-conver-ws.svg)](https://npmjs.org/package/w-conver-ws) 
[![npm download](https://img.shields.io/npm/dm/w-conver-ws.svg)](https://npmjs.org/package/w-conver-ws) 
[![jsdelivr download](https://img.shields.io/jsdelivr/npm/hm/w-conver-ws.svg)](https://www.jsdelivr.com/package/npm/w-conver-ws)

## 定位
以WebSocket提供前後端函數執行、廣播與交付之通訊器

本套件為**WebSocket轉接層**:只負責傳輸(`http`伺服器與`ws`升級、原生WebSocket、重連與退避、心跳、握手期限、關閉碼、線上格式、握手時之`verifyConn`呼叫與停止時之拆除).協定與會期核心(封套、分片與組裝、握手協商、請求與回覆、推送、取消、逾時、資源上限、違規處置、監聽者隔離、診斷遮罩)由共用套件[`w-conver-core`](https://github.com/yuda-lyu/w-conver-core)負責,本套件不含第二份實作;換用其他傳輸(如`w-conver-socketio`)者共用同一個核心.

與`w-conver-socketio`(socket.io轉接層)之介面與協定2相同:兩者之`execute`、`push`、`pushAll`、`pushTo`、事件、失敗詞彙、`verifyConn`、上限與預設值同名同義,只有傳輸專屬之部分不同(見下表).

## 何時用 / 不適用
- 適用:瀏覽器或Node.js前端以原生WebSocket呼叫Node.js伺服端函數(`execute`),並接收伺服端之推送(`pushAll`、`pushTo`)
- 適用:斷線時由用戶端依退避自動重連;伺服器重啟後自動恢復
- 與`w-conver-socketio`之選用:網路環境可能擋WebSocket、需要長輪詢退路者用`w-conver-socketio`;不需要socket.io層(不想多一層套件與其握手)、只要原生WebSocket者用本套件.兩者之應用層程式(`execute`、`push`、`pushAll`、`pushTo`之寫法與失敗處理)可共用
- 不適用:瀏覽器端要把通訊放進Web Worker請用`w-conver-ws-client-webworker`;大檔上傳下載請用`w-conver-hapi`;只需把伺服端函數映射到前端呼叫,可用`w-comor-websocket`
- 不適用:本套件不驗證token,身分驗證由使用方之`verifyConn`完整負責(見〈身分驗證責任〉)

### 與`w-conver-socketio`之差異(傳輸專屬)
| 項目 | `w-conver-ws` | `w-conver-socketio` |
| --- | --- | --- |
| 傳輸 | 原生WebSocket(伺服端`http`＋`ws`,瀏覽器原生) | socket.io(Hapi,含長輪詢退路) |
| 網址 | `ws://`、`wss://`;預設`ws://localhost:8080` | `http://`、`https://` |
| 伺服端綁定 | `opt.port`、`opt.host`(預設`127.0.0.1`)、自建`http`伺服器;一般HTTP請求回426 | `opt.port`、`opt.host`、`opt.serverHapi`、`opt.pathPolling`、`opt.corsOrigins` |
| 重連設定 | 頂層`reconnection`、`reconnectionAttempts`、`reconnectionDelay`、`reconnectionDelayMax`、`randomizationFactor` | `ioSettings` |
| 心跳 | 伺服端`opt.heartbeatMs`(ws ping＋控制框ping,連續兩個間隔無任何訊框即中斷) | socket.io自帶 |
| 關閉碼 | 見〈重連與關閉碼〉 | 無(socket.io之斷線原因) |
| 用戶端`close()`後之呼叫 | reject `'closed'` | reject `'disconnected'` |
| 壓縮 | 不協商permessage-deflate | socket.io設定 |

## API 一覽
<!-- wpt:api:start files=WConverwsServer.mjs,WConverwsClient.mjs -->

| 名稱 | 參數 | 說明 |
| --- | --- | --- |
| WConverwsServer | [opt], [opt.port], [opt.host], [opt.heartbeatMs], [opt.verifyConn], [opt.chunkBytes], [opt.maxMessageBytes], [opt.maxPendingPerConn], [opt.maxPendingBytesPerConn], [opt.maxPendingBytesTotal], [opt.maxInflightPerConn], [opt.maxConns], [opt.window], [opt.ackTimeoutMs], [opt.partialTtlMs], [opt.onTrace], [opt.funLog], [opt.logDetail], [opt.debug] | 建立WebSocket伺服器(協定版本2; 與1.x不互通) |
| WConverwsClient | [opt], [opt.url], [opt.getToken], [opt.tokenType], [opt.reconnection], [opt.reconnectionAttempts], [opt.reconnectionDelay], [opt.reconnectionDelayMax], [opt.randomizationFactor], [opt.chunkBytes], [opt.maxMessageBytes], [opt.maxPendingPerConn], [opt.maxPendingBytesPerConn], [opt.window], [opt.ackTimeoutMs], [opt.partialTtlMs], [opt.timeout], [opt.onTrace], [opt.funLog], [opt.logDetail], [opt.debug] | 建立WebSocket使用者(Node.js與Browser)端物件(協定版本2; 與1.x不互通) |

<!-- wpt:api:end -->

## Parts
`w-conver-ws` includes 2 parts: 
* `w-conver-ws-server`: for nodejs server(`src/WConverwsServer.mjs`)
* `w-conver-ws-client`: for nodejs(`src/WConverwsClient.mjs`) and browser(`dist/w-converws-client.umd.js`) client

The transport-agnostic core of protocol 2(serialize, chunk, assemble, windowed send, sessions) is provided by `w-conver-core`(`import { … } from 'w-conver-core/src/WConvercr.mjs'`); `w-conver-ws` does not export it.

## Installation

### Using npm(ES6 module):
```alias
npm i w-conver-ws
```

#### Example for w-conver-ws-server:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-conver-ws/blob/master/srv.mjs)]
```alias
import WConverwsServer from 'w-conver-ws/src/WConverwsServer.mjs'

let wo = new WConverwsServer({
    port: 8080, //預設只綁定 127.0.0.1; 需對外服務者明給 host: '0.0.0.0'
    verifyConn: ({ apiType, authorization }) => {
        //身分驗證責任在使用方: 此處僅示範, 實務須完整驗證token(有效、使用者存在且啟用、部署方授權)
        return authorization === 'Bearer demo-token'
    },
})
wo.on('error', (msg) => {
    console.log('Server: error', msg)
})
wo.on('connChange', (ids) => {
    console.log(`Server: now clients: ${ids.length}`)
})
wo.on('execute', (func, input, pm, ctx) => {
    if (func === 'add') {
        pm.resolve(input.p1 + input.p2)
    }
    else {
        pm.reject('unknown func')
    }
})
wo.on('clientPush', (data, ctx) => {
    console.log('Server: clientPush', ctx.mode, data)
})
let ok = await wo.ready //true: 已監聽; false: 啟動失敗(原因見error事件)

//推送給全部連線, resolve { total, ok, failed }
let r = await wo.pushAll({ text: 'server push hi', data: new Uint8Array([66, 97, 115]) })

//停止: 取消處理中之請求、以關閉碼4001斷開全部連線並釋放埠
await wo.stop()
```

#### Example for w-conver-ws-client:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-conver-ws/blob/master/scla.mjs)]
```alias
import WConverwsClient from 'w-conver-ws/src/WConverwsClient.mjs' //Node.js請用src版; dist之用戶端為瀏覽器版

let wo = new WConverwsClient({
    url: 'ws://127.0.0.1:8080',
    getToken: () => 'demo-token', //每次(重)連線與每則請求前呼叫, 送出 authorization: 'Bearer demo-token'(不放網址)
})
wo.on('connOpen', () => {
    console.log('client: connOpen')
})
wo.on('connClose', (reason) => {
    console.log('client: connClose', reason)
})
wo.on('connReconnect', () => {
    console.log('client: connReconnect')
})
wo.on('error', (msg) => {
    console.log('client: error', msg)
})
wo.on('serverPush', (data, ctx) => {
    console.log('client: serverPush', ctx.mode, data)
})

try {
    let r = await wo.execute('add', { p1: 1, p2: 2 }, ({ prog, p, m }) => {
        console.log('client: progress', m, prog)
    })
    console.log('client: add=', r) //3
    await wo.push('client push hi', null, { mode: 'broadcast' })
}
catch (err) {
    console.log('client: failed', err) //固定詞彙(如'disconnected'、'timeout'、'permission denied'), 或伺服器pm.reject之值(見〈失敗通道〉)
}

await wo.close()
```

### In a browser(UMD module):

Add script for w-conver-ws-client.
```alias
<script src="https://yuda-lyu.github.io/w-conver-ws/dist/w-converws-client.umd.js"></script>
```

#### Example for w-conver-ws-client:
> **Link:** [[dev source code](https://github.com/yuda-lyu/w-conver-ws/blob/master/web.html)]
```alias
let WConverwsClient = window['w-converws-client']
let wo = new WConverwsClient({
    url: 'ws://127.0.0.1:8080',
    getToken: function() {
        return 'demo-token'
    },
})
wo.on('serverPush', function(data, ctx) {
    console.log('client web: serverPush', ctx.mode, data)
})
wo.execute('add', { p1: 1, p2: 2 })
    .then(function(r) {
        console.log('client web: add=', r) //3
    })
    .catch(function(err) {
        console.log('client web: failed', err)
    })
```

## 用法

伺服端與Node.js用戶端寫在同一支程式(以系統配發之埠啟動, 埠由`funLog`之`'listening'`取得).Node.js用戶端請匯入`src`版:`dist`之用戶端為瀏覽器版.

```alias
import WConverwsServer from 'w-conver-ws/src/WConverwsServer.mjs'
import WConverwsClient from 'w-conver-ws/src/WConverwsClient.mjs'

//伺服端
let port = null
let wos = new WConverwsServer({
    port: 0,
    funLog: (label, safe) => {
        if (label === 'listening') {
            port = safe.port
        }
    },
})
wos.on('execute', (func, input, pm) => {
    if (func === 'add') {
        pm.resolve(input.p1 + input.p2)
    }
    else {
        pm.reject('unknown func')
    }
})
await wos.ready

//用戶端
let woc = new WConverwsClient({ url: `ws://127.0.0.1:${port}` })
let r = await woc.execute('add', { p1: 1, p2: 2 })
console.log(r)
// => 3

await woc.close()
await wos.stop()
```

### 身分驗證責任
本套件不驗證token,只於各關卡呼叫使用方注入之函數;未注入時之預設為放行或無身分.使用方須自行完整驗證——`verifyConn`驗連線與每則請求之token(含本系統使用者存在、啟用、部署方授權),於握手(`apiType:'connect'`)與每則請求(`'execute'`、`'push'`)各呼叫一次,回傳(或resolve)嚴格等於`true`才放行,其他值、拋錯或reject一律拒絕(`'permission denied'`),token撤銷於下一則請求即生效;本套件不提供依token反查執行身分之關卡與表操作授權.處理函數之`ctx`不含token(`execute`為`{ clientId, address }`、`clientPush`為`{ clientId, address, mode }`),需依身分授權之函數,由使用方於請求之`input`內帶應用層token,於`execute`、`clientPush`之處理函數內自行反查並同等完整驗證(不可只解碼或只查id),含函數層級之角色或成員檢查.
- **未給`verifyConn`時,全部連線與請求一律放行(無任何身分檢查)**;生產環境一律須給`verifyConn`,並於上層另行控管存取(綁定位址、防火牆、反向代理).給了而不是函數者全部拒絕並發一則`error('invalid verifyConn: …')`.
- 權杖由用戶端於握手之hello訊框以`authorization`送出,**不放網址**(不進伺服器之存取紀錄與代理紀錄);1.x之`token`選項(附於網址、伺服端不驗證)已移除.
- 伺服端**不檢查升級請求之`Origin`**:瀏覽器之跨站連線與其他連線同樣只以`verifyConn`判定,升級請求之標頭(含`origin`)於`verifyConn`之`headers`可取得,需限制來源者於`verifyConn`內判斷.`query`與`headers`為每次呼叫各一份之複本,於`verifyConn`內改動不影響其後之呼叫.
- `tokenType`為空字串或只含空白者視為未給,用預設`'Bearer'`;`getToken`回傳非字串者以空字串組之(`'Bearer '`).
- 診斷細節(`funLog`、`logDetail`)以該請求之token(`tokenType`之後至少4字元者)為秘密遮罩;`pm.reject`之值亦同.

### 失敗通道
- 詞彙以`w-conver-core`之`ERR_CODES`為準(`import { ERR_CODES } from 'w-conver-core/src/WConvercr.mjs'`);reject值、`error`事件值與`connClose`之值皆屬其中,本套件不增列(例外:使用方自行給出之值——伺服器`pm.reject`之值[遮罩後]、`{ signal }`之`signal.reason`——原樣或遮罩後交給呼叫者,不屬固定詞彙).
- 用戶端`execute`、`push`:成功resolve任何值(含`0`、`false`、`''`、`null`);失敗reject固定詞彙`'disconnected'`、`'disconnected by server'`、`'closed'`、`'timeout'`、`'permission denied'`、`'message too large'`、`'too many pending'`、`'server busy'`、`'partial expired'`、`'no handler'`、`'handler error'`、`'protocol error'`、`'protocol version mismatch'`、`'getToken failed'`、`'invalid …: …'`(參數無效),或伺服器`pm.reject`之值(遮罩後);以`{ signal }`中止者reject該`signal.reason`.
- 斷線:傳輸中斷時,已送出任一片之`execute`、`push` reject `'disconnected'`(不於重連後補送),用戶端依退避自動重連;尚在等候握手(伺服器hello)之呼叫保留至重連後送出(各受自身`timeout`、`signal`約束).不會再重連者(`reconnection`為`false`,或重連次數耗盡)視為終止:排隊與其後之呼叫皆reject `'disconnected'`,用戶端發一次`error('disconnected')`,須另建用戶端.
- 連不上:每一次建立連線失敗(連線被拒、逾時、升級請求得101以外之回應、握手完成前中斷)發觀察事件`connect-failed`(`{ attempt, status }`);每一段連不上之期間只發一次`error('can not connect')`,自第一次失敗起算,握手完成後才重新計.該事件表示**仍在重試**,不是關閉:用戶端依退避繼續重連,等候中之呼叫不因此落定(各受自身`timeout`、`signal`約束),伺服器可連上後自動恢復.已連上而中斷者照舊發`connClose`,其後第一次重連失敗時才發.`status`為HTTP狀態碼(如`401`、`503`),取不到者無此鍵(連線被拒、逾時,與瀏覽器之全部情形).原錯誤只進診斷(`funLog`、`logDetail`).不再重試者(`reconnection:false`之首次失敗、最後一次重試失敗)不發此事件而發`error('disconnected')`;已有確定原因而永久關閉者(握手被拒、協定錯誤、版本不合、`getToken`失敗、`close()`)亦不發.
- 伺服器停止(`stop()`,關閉碼4001):已送出任一片之在途呼叫reject `'disconnected by server'`,用戶端發`error('disconnected by server')`、`connClose`之值為`'disconnected by server'`,**隨後仍依退避自動重連**;尚未送出者與其後之新呼叫排隊至重連後送出(伺服器於同一位址重啟後自動恢復,各受自身`timeout`、`signal`約束).不會再重連者(`reconnection:false`、重連次數耗盡)為終止:在途呼叫同樣reject `'disconnected by server'`,其後用戶端再發一次`error('disconnected')`並永久關閉(`connClose`仍為`'disconnected by server'`),排隊與其後之呼叫reject `'disconnected'`.握手被拒(4002)、協定錯誤(4003)、版本不合(4004)為永久關閉(見〈重連與關閉碼〉).
- `close()`:恆resolve、冪等;其後之呼叫reject `'closed'`(用戶端已因他因永久關閉者,`close()`不改寫既有之終態;傳輸已中斷而不會再重連者,於該次之通知內呼叫亦同).
- 邊界:①握手逾時(自建立WebSocket起`ackTimeoutMs`內未完成升級與hello)計為一次連不上(見上列),中斷該連線並依退避重連;另有`funLog`之診斷`handshake timeout`與`onTrace`之`connect-timeout`.②`stop()`只通知已完成握手之用戶端;尚在握手中者以4001關閉,同樣依退避重連(計為一次連不上).③單一片之ack逾時(`ackTimeoutMs`)時,已交給傳輸之位元組無從收回,核心以異常中斷整條連線:該則呼叫reject `'timeout'`,同連線其他在途呼叫reject `'disconnected'`,用戶端自動重連;核心先以原原因完成本次斷線(`connClose`),重連之排程(或不會再重連時之`error('disconnected')`與永久關閉)才於其後發生.
- 用戶端`push`成功resolve `undefined`;伺服器之`clientPush`不自動轉送其他用戶端(需轉送者於處理函數內呼叫`pushAll`或`pushTo`).
- 建構時同步拋錯者只有:`opt`給了而非一般物件、已移除之鍵給了值、連線目標(用戶端`url`,伺服端`port`、`host`)給了而無效;訊息為`invalid opt.<鍵>: …`,不含所給之值.`undefined`與`null`為未給,取預設.其餘之鍵給了而無效者取預設,不拋錯;`opt.debug`為`true`時以console警告(每鍵每行程一次,不含值),未宣告之鍵(如拼錯者)亦同.
- 用戶端握手前之`getToken`拋錯或reject:發`error('getToken failed')`並永久關閉(不以空token握手),其後之呼叫reject `'getToken failed'`;權杖過長使握手之hello訊框逾16384位元組者處置相同(不建立連線,診斷輸出載明訊框之長度);每則請求前之`getToken`失敗則該則reject `'getToken failed'`並發`error('getToken failed')`,用戶端不關閉.
- 用戶端`connOpen`於握手完成(收到伺服端hello)後才發出;呼叫於hello完成後才送出.
- 伺服端`error`事件與用戶端`error`事件:只發固定詞彙字串(1.x為`{ msg, err }`物件);細節經`funLog`(wsemi getDiag,遮憑證).
- 伺服端啟動失敗(如埠被占用):`ready`resolve `false`(恆不reject)並發`error('listen failed')`,行程不結束.
- `pushAll`先檢查資料可否序列化,0連線時亦reject `'invalid output: must be serializable'`;可序列化而0連線時resolve `{ total: 0, ok: 0, failed: 0 }`.`pushAll`只有整體性之失敗才reject(不可序列化、`'message too large'`、停止中`'disconnected'`),**個別連線之失敗**(外送達`maxInflightPerConn`、途中斷線、ack逾時)計入`failed`而不reject;`pushTo`對單一連線,不存在或途中斷線reject `'disconnected'`、外送達`maxInflightPerConn`reject `'server busy'`、ack逾時reject `'timeout'`.`stop()`之後(含同一同步堆疊內)之`pushAll`、`pushTo`reject `'disconnected'`,`connChange`、`execute`、`clientPush`亦不再發出.
- `onTrace`:觀察事件(凍結物件,不含資料值),供測試同步與監看.

### 重連與關閉碼
用戶端依下表處置伺服端送來之關閉碼;關閉碼與原因字串皆固定,原因只用`ERR_CODES`之詞彙.

| 碼 | 送方與時機 | 原因 | 用戶端之處置 |
| --- | --- | --- | --- |
| 1000 | 用戶端`close()` | `closed` | 不重連 |
| 4001 | 伺服端`stop()` | `disconnected by server` | `connClose`、`error`後**依退避重連** |
| 4002 | 伺服端,握手驗證不過 | `permission denied` | `error('permission denied')`,永久關閉 |
| 4003 | 任一端,協定錯誤(轉接層或核心之違規累計3次、握手前收資料片) | `protocol error` | `error('protocol error')`,永久關閉 |
| 4004 | 任一端,版本不合 | `protocol version mismatch` | 同上,永久關閉 |
| 4000 | 表外之原因(核心交來之其他`ERR_CODES`詞彙)之固定碼 | 原詞彙(寫於關閉框) | 不讀原因字串,視為傳輸異常:以`disconnected`通知核心,依退避重連 |
| 其他(1006、1001、1011、伺服端送來之1000等) | 傳輸異常 | — | `connClose`('disconnected')後依退避重連;握手完成前者無`connClose`,計為一次連不上 |

升級請求得101以外之回應者(如伺服端同時連線數已滿之503、反向代理之401)沒有關閉碼,計為一次連不上而依退避重連(見〈失敗通道〉).

- `ws`接收層自行偵測之框錯誤(未遮罩框、超長框、非法UTF-8、保留位元、非法opcode等)不計入違規次數、不用4003:由`ws`立即以1002、1007、1009(緩衝片段數超限為1008)關閉該連線.伺服端偵測者發一次`error('protocol error')`;用戶端視為傳輸異常,依退避重連.
- 退避:先取`base = min(reconnectionDelayMax, reconnectionDelay × 2^n)`(`n`為連續失敗次數,握手通過後歸零),加上`±randomizationFactor × base`之隨機偏移,結果再夾在0～`reconnectionDelayMax`(故偏移後不超過上限).`reconnectionDelay`≥100、預設1000;`reconnectionDelayMax`≥`reconnectionDelay`、預設`max(5000, reconnectionDelay)`.`reconnection:false`或連續失敗達`reconnectionAttempts`者不再重連(終止,見〈失敗通道〉).
- 握手期限:自建立WebSocket起`ackTimeoutMs`(預設30秒)內未完成升級與hello,用戶端中斷該連線(丟棄其後全部事件)並依退避重連;伺服端對已升級而未完成握手者亦以`ackTimeoutMs`為限.
- 心跳:伺服端每`heartbeatMs`(預設30000,0為停用)對連線送ws ping(已握手者另送控制框ping),連續兩個完整間隔未收到該連線之任何來訊(訊框、ws ping或pong)者強制中斷(間隔之相位與連線建立時刻無關,故完全無聲之連線於建立後約2～3個間隔內被切斷);用戶端依伺服端hello帶來之`heartbeatMs`(傳輸專屬鍵:未帶或0者不啟動偵測;帶了而非0或1000～600000之整數者計一次協定違規且不啟動偵測)自建立計時器起算,連續兩個完整間隔無任何來訊即中斷並依退避重連(瀏覽器看不到ws ping,以控制框ping判定).
- 舊連線之遲到事件(關閉、訊息、錯誤)於重連後一律丟棄,不轉交核心.

### 線上格式(僅供除錯與互通參考;協定2)
所有訊框皆為二進位,首位元組為種類;文字框一律視為違規.

| 種類 | 位元組 | 格式 |
| --- | --- | --- |
| `0x01` 資料片 | `[1][ackId u32BE][idLen u8][id][seq u32BE][total u32BE][payload]` | 一片;`id`符合`/^[A-Za-z0-9_-]{1,64}$/` |
| `0x02` ack | `[2][ackId u32BE][ok u8][codeLen u8][code]` | `ok`為0或1;成功之ack無`code`;拒收之`code`為1～255個ASCII位元組(屬`ACK_CODES`;空碼或含非ASCII位元組之拒收ack為違規) |
| `0x03` 控制框 | `[3][UTF-8 JSON]` | 整框至多16384位元組之純物件,含字串`t`:`hello`(兩端各一)、`ping`、`partial expired`(伺服端→用戶端,含`id`) |

- 用戶端hello:`{ t:'hello', v:2, chunkBytes, authorization }`;伺服端hello:`{ t:'hello', v:2, chunkBytes, maxMessageBytes, heartbeatMs }`.握手前收到資料片者以`'protocol error'`處置(見核心).
- 單一ws訊框上限為`chunkBytes + 128`,**只有Node.js端能於接收時限制**(超過者由ws以1009關閉,不進核心);瀏覽器之原生`WebSocket`沒有此上限可設,會先緩衝整框才交給本套件,超長者其後依內容計違規(控制框逾16384位元組、資料片之payload逾`chunkBytes`),故瀏覽器端單框之記憶體占用不受本套件限制.不協商`permessage-deflate`;瀏覽器端`binaryType`為`arraybuffer`.
- 無法解成合法訊框者(文字框、空框、未知種類、截斷之標頭、畸形或超長之控制框、未知`t`)各計一次違規,與核心之違規計數共用,累計3次以`4003`關閉(`ws`接收層之框錯誤不在此列,見〈重連與關閉碼〉).

### 上限與資源
- 單一訊息、組裝中訊息數與位元組、請求名額、外送視窗等上限與惡意輸入之處置依核心,見`w-conver-core`之README〈資源上限與惡意輸入〉;預設值與`w-conver-socketio`相同(`chunkBytes` 512 KiB、`maxMessageBytes` 100 MiB[`chunkBytes`更大時取`chunkBytes`]、`maxPendingPerConn` 16、`maxInflightPerConn` 64、`window` 4、`ackTimeoutMs` 30秒、`partialTtlMs` 60秒).
- 伺服器`maxInflightPerConn`(每連線,預設64):**請求名額**——`execute`自收到起占用一個名額,至其回覆之全部片段獲對端ack(或被取消、ack逾時、連線結束)才釋放,監聽者落定`pm`並不釋放;故慢速連線可能使新請求得`'too many pending'`(預期之背壓).**外送上限**——`pushAll`、`pushTo`於該連線之外送達此數時以`'server busy'`落定.
- 伺服器`maxConns`(同時連線數上限,1～1000000,預設10000):自升級完成起算,**含尚未通過握手者**,連線結束即扣除;達上限時新連線之升級請求回HTTP 503,已連上者不受影響,用戶端視為暫時失敗而依退避重試,有名額後自動連上.每次拒絕發觀察事件`conn-refused`(`{ count, max }`),每一段滿載期間只發一次`error('server busy')`,連線數低於上限後才重新計.須調整者以`new WConverwsServer({ maxConns: 2000 })`設定;每條閒置連線之記憶體約7 KB(行程之常駐記憶體約20 KB;Node.js 26,Windows,已握手而無呼叫,由500條與2000條之差得出),據以乘上連線數估計.
- 兩端hello之`chunkBytes`須為16384～1048576,不合者`'protocol version mismatch'`;兩端取較小者.
- 伺服端對未完成握手之連線以`ackTimeoutMs`為限,逾時關閉(`onTrace`:`hello-timeout`);`verifyConn`於期限後才回覆者(`verify-late`)不補進連線清單.
- 伺服端`stop()`以4001關閉全部連線後至多等2秒完成關閉交握,逾時強制中斷(`onTrace`:`stop-drain-timeout`)並關閉`http`伺服器,埠隨即可再監聽.

### 限制
- `maxConns`為單一伺服器實例全部連線之合計,不分來源;依來源或跨多個行程限制者,於上層(反向代理、防火牆等)設定.
- 上列各上限多為每連線之預算,全部連線共用者為同時連線數(`maxConns`)與組裝中位元組(`maxPendingBytesTotal`).
- 瀏覽器之用戶端取不到升級請求被拒之狀態碼(原生`WebSocket`不提供),`connect-failed`無`status`.

### 值之往返
序列化規則依核心(wsemi obj2u8arr):`0`、`false`、`''`、`null`、`{}`、`[]`與各種型別陣列、`DataView`、`Buffer`、`ArrayBuffer`(直接、為物件屬性值或陣列元素)以原種類往返(`Buffer`於瀏覽器得`Uint8Array`;兩端皆須為晚於1.0.131之版本,較舊者只有`Uint8Array`、`Uint16Array`、`ArrayBuffer`如此);值為`undefined`之鍵消失;`NaN`、`±Infinity`成`null`;`-0`成`0`;`Date`成ISO字串;`Error`成`'Error: 訊息'`;`BigInt`與循環參照為`'invalid input: must be serializable'`(伺服端回覆與推送為`'invalid output: must be serializable'`).轉接層不另作轉換.

## Breaking changes

### 晚於1.0.132之版本(線上格式不變,與先前之協定2版本互通)

| 項目 | 改前 | 改後 | 使用端該怎麼改 |
|---|---|---|---|
| 用戶端連不上而仍在重試 | 不發`error` | 每一段連不上之期間發一次`error('can not connect')`,每次失敗發觀察事件`connect-failed` | 收到`error`即當成已關閉(如立即另建用戶端、結束行程)者,排除此詞彙:用戶端仍在重試,會自行恢復 |
| 伺服端同時連線數 | (新增之上限) | 上限`maxConns`預設10000,達上限時新連線回HTTP 503並發`error('server busy')` | 須同時逾10000條連線者給`maxConns`;`error`監聽者若對任何值皆結束服務,排除`'server busy'` |
| 以產生器函數(`function*`)作為`verifyConn`、`getToken`、`onTrace`、`funLog` | 視為函數,但其內容不會執行 | 視為給了而無效(`verifyConn`全部拒絕並發`error`,其餘不使用) | 改用一般函數或`async`函數 |
| `funLog`回傳只有`then`之物件(非Promise) | 會呼叫其`then` | 不呼叫(本套件不等候亦不使用其結果) | 不必改;靠該呼叫才執行之工作改為於函數內直接執行 |

### 晚於1.0.131之版本(線上格式不變,與先前之協定2版本互通)

| 項目 | 改前 | 改後 | 使用端該怎麼改 |
|---|---|---|---|
| 資料內之型別陣列(`Uint8Array`以外)、`DataView`、`Buffer` | 收到者為一般物件(`Buffer`為`{ type: 'Buffer', data: [...] }`),`BigInt64Array`、`BigUint64Array`被拒 | 收到者為原種類(`Buffer`於瀏覽器為`Uint8Array`) | 移除自行轉回之程式;兩端一起更新,較舊之一端不能讀這些型別 |

### 晚於1.0.129之版本(線上格式不變,與先前之協定2版本互通)

| 項目 | 改前 | 改後 | 使用端該怎麼改 |
|---|---|---|---|
| 用戶端`opt.url`給了而無效(非`ws:`、`wss:`之絕對網址,或含片段`#`) | 改連預設之`ws://localhost:8080`(只於`debug`時警告) | 建構時同步拋錯`invalid opt.url: must be a ws: or wss: URL string without a fragment` | 給完整之網址;要用預設者不給該鍵(或給`undefined`、`null`),不以空字串代替;網址來自設定或使用者輸入者,以`try/catch`包住建構或先以`WConverwsClient.parseOpt(opt)`檢查 |
| 伺服端`opt.port`、`opt.host`給了而無效(`port`非0～65535之整數或數字字串;`host`非字串或為空白) | 改聽預設之埠`8080`、位址`127.0.0.1`(只含空白字元之`host`則為啟動失敗) | 建構時同步拋錯`invalid opt.port: must be an integer from 0 to 65535`、`invalid opt.host: must be a non-blank string` | 同上(`WConverwsServer.parseOpt(opt)`);以環境變數給埠而可能為空字串者,為空時不給該鍵 |
| `opt`本身給了而非一般物件(陣列、字串、類別實例等) | 全部取預設 | 同步拋錯`invalid opt: must be a readable object` | 傳入一般物件,或不給 |
| 已移除之鍵(`maxPending`、`maxPayload`)讀取時拋錯 | 視同未給 | 視同給了值,拋出該鍵原有之錯誤 | 移除該鍵 |
| 伺服端`opt.heartbeatMs`、用戶端`opt.reconnectionAttempts`給數字字串 | 視為無效而取預設 | 轉為數值採用(如`'5000'`為`5000`) | 通常不必改;原以數字字串給而實際以預設值運作者,確認該值為所要 |
| `opt.debug`為`true`而有未宣告之鍵 | 無訊息 | 每個鍵警告一次(只列鍵名) | 改正拼錯之鍵;另有用途之鍵不必移除 |
| 用戶端之權杖過長(握手之hello訊框逾16384位元組) | 反覆重連,呼叫等到逾時 | 同`getToken`失敗:發一次`error('getToken failed')`並永久關閉 | 縮短權杖(如改以不含明細之識別碼) |
| 用戶端傳輸中斷而不會再重連,於該次之通知(`connClose`、`error`、`onTrace`、`funLog`)內呼叫`close()` | 其後之呼叫reject `'closed'` | reject `'disconnected'`(已發生之原因);`getToken`失敗之通知內呼叫者同理為`'getToken failed'` | 以`'closed'`判斷為自行關閉者,一併處理上列兩詞 |
| 用戶端收到關閉碼4003、4004 | 只發`error`事件,無診斷輸出 | 先輸出診斷(`funLog`或console)再發`error`,與4001、4002一致 | 不必改 |
| 伺服端`stop()` | 會期於返回後之微任務才結束,其間仍可能發`connChange`、`execute`、`clientPush` | 返回之前即已結束,其後不再發 | 不必改 |
| `verifyConn`所收之`query`、`headers` | 同一連線各次呼叫為同一物件,於其內改動會影響其後之驗證 | 每次呼叫各一份複本 | 以改動該物件在各次呼叫之間傳遞資料者,改為自行保存 |
| `execute`、`push`、`pushAll`、`pushTo`、`pm.resolve`、`pm.reject`之資料 | 送出前才編碼:呼叫後改動原物件會改變送出之內容;不可序列化者待連線後才拒收 | 呼叫當下即編碼;不可序列化者當下即拒收,離線時亦同 | 填妥資料後才呼叫 |
| 伺服端`connChange` | 送出伺服端hello之期間連線已結束或伺服器已停止者仍發 | 不發;未公告過之連線結束時亦不發 | 以`connChange`次數推算連線數者改讀其`ids` |

### 自1.x升級(協定2,與1.x不互通)
**本版為破壞性改版,不提供1.x相容**(不留轉換層、不留舊鍵之別名).線上協定自字串封包`pkid|pki|pkn|字串`改為二進位框＋ack之協定2,1.x之用戶端連本版伺服器、本版用戶端連1.x之伺服器皆無法通話(一次性實測,兩端皆不崩潰):前者之文字框被本版伺服端視為違規(累計3次以`4003`關閉),且握手期限(`ackTimeoutMs`)內收不到hello,伺服端發`error('protocol error')`並中斷該連線;1.x用戶端不認關閉碼,仍依其固定1秒間隔重連,其`execute`不落定(1.x行為).後者之二進位hello被1.x伺服器以`'invalid packet'`回應並關閉,本版用戶端見`connClose('disconnected')`,依退避重連(間隔倍增至`reconnectionDelayMax`,不致無限快速重連),`execute`於逾時reject.

| # | 1.x | 本版 |
|---|---|---|
| 1 | 字串封包`pkid\|pki\|pkn\|字串` | 協定2:二進位框(資料片、ack、控制框),與1.x不互通 |
| 2 | 伺服端預設綁定全部介面 | `opt.host`預設`'127.0.0.1'`(只接受本機連線),需對外服務者明給`host: '0.0.0.0'` |
| 3 | `open`於監聽後發出 | 移除;以`ready`(Promise\<boolean\>,恆resolve)判斷;新增`stop()` |
| 4 | `error`事件為`{ msg, err }`物件 | `error`事件為固定詞彙字串(`ERR_CODES`),細節經`funLog` |
| 5 | 用戶端`token`附於網址、伺服端不驗證 | `token`移除(給了即同步拋錯);`getToken`＋`tokenType`於握手hello與每則請求送出`authorization`,伺服端以`verifyConn`驗證 |
| 6 | 固定每1秒重連(無退避、無上限) | 退避重連(`reconnection*`);4002、4003、4004為永久關閉 |
| 7 | 無心跳 | `heartbeatMs`(伺服端)與用戶端存活判定 |
| 8 | 協商permessage-deflate | 不協商 |
| 9 | `execute`之`callback`落定;用戶端`execute`輸出假值不落定 | `pm.resolve`/`pm.reject`;resolve任何值;失敗reject |
| 10 | `broadcast`/`deliver`無回傳 | `pushAll`/`pushTo`/`push`回傳Promise |
| 11 | 進度為數字百分比 | 進度為`{ prog, p, m }` |
| 12 | `maxMessageBytes`以字串長度計且兼作ws之`maxPayload` | `maxMessageBytes`為單一訊息位元組上限;單一ws訊框上限由`chunkBytes + 128`推得 |
| 13 | 內部模組`mergeSplitData`、`sendSplitData`、`genEeEmit` | 移除;核心由`w-conver-core`提供 |
| 14 | 依賴`lodash-es`等 | 依賴`w-conver-core`、`w-websocket-client`、`ws`、`wsemi`(`dist`之伺服端UMD外部依賴`http`、`ws`) |

### Upgrade Notes
- 自建伺服器預設只綁定`127.0.0.1`(只接受本機連線);**`host`預設改為`127.0.0.1`**,需對外服務者明給 `host: '0.0.0.0'`;用戶端預設網址仍為`ws://localhost:8080`(如本機之`localhost`解析為其他位址而連不上,請明給`ws://127.0.0.1:<port>`).
- 伺服端與用戶端須同時升級(協定不互通).
- **未給`verifyConn`時,全部連線與請求一律放行**:無任何身分檢查.生產環境務必給`verifyConn`並於上層控管存取.
- 握手被拒(`'permission denied'`)後用戶端永久關閉、不再自動重試;換權杖後須另建用戶端.
- 伺服器`stop()`時用戶端**不永久關閉**,依退避重連,故伺服器於同一位址重啟後可自動恢復(`reconnection:false`或重連次數已耗盡者例外:視為終止,見〈失敗通道〉).
- `connClose`之值為`ERR_CODES`詞彙(`'disconnected'`、`'disconnected by server'`、`'permission denied'`等);`pm.reject`之值與`signal.reason`不屬`ERR_CODES`(見〈失敗通道〉).
- 核心之函數(`encodeEnvelope`、`createAssembler`、`sendChunks`、`ERR_CODES`等)請由`w-conver-core/src/WConvercr.mjs`匯入;本套件之匯入路徑`w-conver-ws/src/WConverwsServer.mjs`、`w-conver-ws/src/WConverwsClient.mjs`與`main`不變.

#### 1.x → 本版 對照表(opt、事件、方法;供下游改寫)

伺服端`WConverwsServer`:

| 1.x | 本版 |
|---|---|
| `opt.port` | `opt.port`(同;0為系統配發,實際之埠見`funLog`之`'listening'`) |
| (無) | `opt.host`(預設`'127.0.0.1'`)、`opt.heartbeatMs`、`opt.verifyConn`、`opt.chunkBytes`、`opt.maxInflightPerConn`、`opt.window`、`opt.ackTimeoutMs`、`opt.partialTtlMs`、`opt.maxPendingBytesPerConn`、`opt.maxPendingBytesTotal`、`opt.onTrace`、`opt.logDetail` |
| `opt.strSplitLength` | **移除,給了即同步拋錯**(改用`opt.chunkBytes`,單位為位元組) |
| `opt.maxMessageBytes`(字串長度,兼作ws `maxPayload`) | `opt.maxMessageBytes`(位元組,≥`chunkBytes`,預設104857600) |
| `opt.maxPending` | **移除,給了即同步拋錯**(改用`opt.maxPendingPerConn`,預設16,範圍1～256) |
| `opt.maxPayload` | **移除,給了即同步拋錯**(單一ws訊框上限由`chunkBytes + 128`推得) |
| `opt.debug` | `opt.debug`(同;僅於opt無效或有未宣告之鍵時警告,不含值) |
| `opt.funLog`(`(msg, { fn, reason, key })`) | `opt.funLog`(`(label, safe, detail)`,wsemi getDiag) |
| 事件`open` | **移除**;改`await wo.ready`(`true`已監聽、`false`啟動失敗) |
| 事件`error({ msg, err })` | 事件`error(msg)`:固定詞彙字串 |
| 事件`clientChange(clients)` | 事件`connChange(ids)`(連線id陣列之副本) |
| 事件`execute(func, input, callback)` | 事件`execute(func, input, pm, ctx)`:`pm.resolve(value)`、`pm.reject(value)`;`ctx`為`{ clientId, address }` |
| 事件`broadcast(data)`(用戶端broadcast) | 事件`clientPush(data, ctx)`,`ctx.mode === 'broadcast'` |
| 事件`deliver(data)`(用戶端deliver) | 事件`clientPush(data, ctx)`,`ctx.mode === 'deliver'` |
| 方法`broadcast(data, cbProgress)` | `pushAll(data, cbProgress)` → Promise\<`{ total, ok, failed }`\> |
| (無法對單一用戶端送) | `pushTo(clientId, data, cbProgress)` → Promise |
| (無) | `stop()` → Promise(恆resolve,冪等)、`ready` |

用戶端`WConverwsClient`:

| 1.x | 本版 |
|---|---|
| `opt.url`(預設`'ws://localhost:8080'`) | `opt.url`(同) |
| `opt.token`(附於網址) | **移除,給了即同步拋錯**;改`opt.getToken`(函數,每次連線與每則請求前呼叫)與`opt.tokenType`(預設`'Bearer'`) |
| `opt.strSplitLength` | **移除,給了即同步拋錯**(改`opt.chunkBytes`) |
| `opt.maxMessageBytes`、`opt.maxPending`、`opt.maxPayload` | `opt.maxMessageBytes`、`opt.maxPendingPerConn`(`maxPending`、`maxPayload`給了即同步拋錯) |
| `opt.debug`、`opt.funLog` | 同伺服端 |
| (重連固定1秒) | `opt.reconnection`、`opt.reconnectionAttempts`、`opt.reconnectionDelay`、`opt.reconnectionDelayMax`、`opt.randomizationFactor` |
| (無) | `opt.timeout`(閒置逾時,預設300000)、`opt.ackTimeoutMs`、`opt.window`、`opt.partialTtlMs`、`opt.maxPendingBytesPerConn`、`opt.onTrace`、`opt.logDetail` |
| 事件`open` | 事件`connOpen`(握手完成、可呼叫時;每次(重)連線發出) |
| 事件`openOnce` | **移除**;改`wo.once('connOpen', fn)` |
| 事件`close` | 事件`connClose(reason)`(`ERR_CODES`詞彙) |
| 事件`reconn` | 事件`connReconnect` |
| 事件`error({ msg, err })` | 事件`error(msg)`:固定詞彙字串 |
| 事件`broadcast(data)`(伺服端broadcast) | 事件`serverPush(data, ctx)`,`ctx.mode === 'broadcast'` |
| 事件`deliver(data)` | 事件`serverPush(data, ctx)`,`ctx.mode === 'deliver'` |
| 方法`execute(func, input, cbProgress)` | `execute(func, input, cbProgress, { signal })` → Promise;`cbProgress`收`{ prog, p, m }`(原為數字百分比) |
| 方法`broadcast(data, cbProgress)` | `push(data, cbProgress, { mode: 'broadcast' })` → Promise\<`undefined`\> |
| 方法`deliver(data, cbProgress)` | `push(data, cbProgress, { mode: 'deliver' })`(`mode`預設`'deliver'`) |
| (無) | `close()` → Promise(恆resolve,冪等;其後之呼叫reject `'closed'`) |

## Documentation
To view documentation or get support, visit [docs](https://yuda-lyu.github.io/w-conver-ws/WConverwsServer.html).
