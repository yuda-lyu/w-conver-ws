# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

## 0. 不變量(任何修改皆不得破壞)

- 傳輸協定: 每片字串為`pkid|pki|pkn|內容`,切片方式不變.
- `execute/broadcast/deliver/clientChange`之參數與順序、execute監聽器之4個參數、progress值不變.
- 用戶端重連間隔與時機、伺服端監聽位址不變.
- 新舊版本互通(舊用戶端×新伺服端、新用戶端×舊伺服端): `node test/tools/interop.mjs <舊版套件根目錄>`(舊版以`npm pack w-converws@1.0.116`取得),各格結果須與新×新相同.

## 1. 規則表(以規則為單位)

### S1 每條伺服端連線之`error`監聽先於一切處理
- 規則: 伺服端`connection`回調第一行即對該連線掛`error`監聽,發出`error`事件`{msg:'websocket error', err}`,由ws自行關閉連線;用戶端經w-websocket-client已掛.
- 站點全集: `src/WConverwsServer.mjs`內`wss.on('connection')`之`wsc`(唯一).
- 盤點: `git grep -n "wsc.on('error'" -- src`(須在`wsc.on('message'`之前).
- 測試: `test/api-server-crash.test.mjs`〈裁示1〉8種惡意框、重複連線、TCP RST,皆斷言子行程存活且他連線`execute`可用.

### S2 伺服器啟動錯誤與`open`時機
- 規則: `wss.on('error')`發出`error`事件`{msg:'can not create websocket', err}`;`open`僅於`'listening'`後發出;啟動失敗不發`open`.
- 盤點: `git grep -n "wss.on(" -- src`.
- 測試: `test/api-server-crash.test.mjs`〈裁示2〉(EADDRINUSE、正向open、非整數port).

### S3 接收端規則表(每連線一個合併器)
- 實作: `src/mergeSplitData.mjs`之`createMergeSplitData({maxMessageBytes,maxPending})`,伺服端每個連線一個、用戶端每次連線一個,關閉即`clear()`.無模組層共用狀態.
- 站點全集: 伺服端`message`處理、用戶端`message`處理(皆經`merger.merge`);盤點: `git grep -n "mergeSplitData\|createMergeSplitData" -- src`.
- 違規後果: 伺服端`error`事件`{msg:'invalid packet'}`(不含收到之內容)並`wsc.close(1008)`,其後該連線之訊息捨棄;用戶端發出同一`error`事件後關閉連線並依既有方式重連.

| 列 | 規則 | 單元測試(`test/unit-mergeSplitData.test.mjs`) | 連線層測試 |
| --- | --- | --- | --- |
| R1 | 標頭須為`<非空pkid>\|<整數>\|<整數>\|`,整數為`0`或無前導零十進位且為安全整數;二進位框須為有效UTF-8(`TextDecoder`之`fatal`,不以U+FFFD取代後分派;文字框之UTF-8由ws以1007驗證) | `R1 標頭格式` | `api-server-protocol`〈裁示3〉違規列(標頭各列) |
| R2 | `pkn<1`或`pki>=pkn`無效;凡已辨識出pkid之違規(標頭缺欄、非整數、範圍、缺片、pkn變更、逾上限、合併失敗)一律連同該pkid暫存清除,僅「接收中訊息數逾上限」(該pkid尚未存入)與無法辨識pkid者無暫存可清 | `R2 pkn與pki之範圍` | 同上 |
| R3 | `pki`須等於該pkid已收片數(缺片、重複、亂序皆無效並清除該pkid) | `R3 pki須等於該pkid已收片數` | 同上(`[pki須等於已收片數]`各列) |
| R4 | 同pkid之`pkn`改變無效並清除 | `R4 同pkid之pkn須與前片相同` | 同上(`[pkn須同前片]`) |
| R5 | 累計長度(字串長度+pkid長度+固定64/片)逾`maxMessageBytes`或接收中訊息數逾`maxPending`無效並清除 | `R5 上限`(含恰在界線之案) | 同上(`[上限]`各列);用戶端`api-client`〈裁示3〉 |
| R6 | 其餘存入(Map+陣列,不依`pkn`預配置),收滿合併後清除並解析;`pkn===1`直接解析不佔名額;合併時`join`拋錯(字串長度逾執行環境上限)視為違規並清除,不使行程結束 | `R6 存入、收滿合併、清除、解析` | `api-server-protocol`合法5片、連續多則、單片不佔名額 |
| R7 | 合併後須解析為一般物件,否則無效 | `R7 合併後之字串須解析為一般物件` | 同上(`[合併後解析]`各列) |
| R8 | `__proto__`/`constructor`/`toString`等pkid不影響原型 | `R8 pkid不影響任何原型` | `api-server-protocol`〈裁示3〉原型列(含probe) |
| R9 | 每個合併器各自一份,不跨連線、不跨實例拼接 | `R9 每個合併器各自一份` | `api-server-protocol`/`api-client`〈裁示3〉跨連線列 |
| R10 | `clear()`釋放全部暫存 | `R10 clear釋放` | 違規、關閉路徑 |

- 另: `隨機輸入不拋錯`(5000筆模糊輸入與300則合法隨機訊息)釘住「任何輸入皆不拋錯、合法流量不被誤判」.

### S4 新選項
- `opt.maxMessageBytes`(預設104857600,正安全整數;伺服端同時為ws`maxPayload`,但夾制為2147483647:ws以`| 0`取整,超過2^31-1者變負數而使上限失效)、`opt.maxPending`(預設16,範圍1至256);無效值改用預設,`opt.debug===true`時提示(`opt.funLog`可改輸出);不把新鍵寫回呼叫端之`opt`.
- 計量: 合併器累計長度以字串長度(UTF-16單位)計,不是位元組;`maxPayload`則以單一框之位元組計,故含中日韓文字之切片(每單位最多3位元組)須使`maxMessageBytes`不小於約3倍`strSplitLength`加標頭,否則合法大片先被ws以1009關閉.
- 盤點: `git grep -n "maxMessageBytes\|maxPending" -- src`.
- 測試: `api-server-protocol`上限列、`api-client`〈裁示3〉小上限與無效選項改預設列、`api-server-protocol`〈裁示4〉之maxPayload(含大於2^31-1之夾制案);`opt.debug===true`時無效值之警告(經`opt.funLog`,止於`using default <預設值>`,不含傳入之值)由兩端〈裁示4〉debug通報列釘住(`test/tools/srvChild.mjs`、`cliChild.mjs`記為`optlog`事件);合併器預設累計上限104857600之邊界由`unit-mergeSplitData`R5以約100MiB字串驗(不經網路).

### S5 連線關閉即移除該連線之`triggerBroadcast`監聽
- 站點全集: `src/WConverwsServer.mjs`連線之`close`回調(唯一掛載處為`connection`內`ee.on('triggerBroadcast', ...)`).
- 盤點: `git grep -n "triggerBroadcast" -- src`(掛載與移除成對).
- 測試: `api-server-protocol`〈裁示5〉(12次連線斷線後監聽數不增、在線者各收一次、違規連線亦移除).

### S6 假值結果落定
- 規則: 用戶端以「回覆含字串`_id`」判斷是execute結果,不以`output`真值判斷;`0/false/''/null`依原值解析,`undefined`解析`undefined`;缺`_id`才發`error`事件`can not find _id and output in data`.
- 站點: `src/WConverwsClient.mjs`之`parserData`execute分支(唯一).
- 測試: `test/api-client.test.mjs`〈裁示6〉(假值輸出)與其中`_id`缺漏、空字串、非字串(數字、null、物件)一律發`error`事件之案.

### S7 送出前之序列化與切片參數檢查
- 規則: `sendSplitData`對無法序列化(BigInt、循環、`toJSON`拋錯、結果為空字串)回報固定訊息`invalid data: must be serializable`並`return false`;`strSplitLength`非正整數(含`0`、`''`等假值)回報`invalid strSplitLength: must be a positive integer`並改用1000000,只有未給(`undefined`/`null`)才靜默用預設;回報皆不含資料.用戶端`execute`因未送出而以`'can not send message'`拒絕.
- 站點全集: 兩端所有送出皆經`sendSplitData`; 盤點: `git grep -n "sendSplitData" -- src`.
- 測試: `test/unit-sendSplitData.test.mjs`、`api-client`〈裁示7〉、`api-server-protocol`〈裁示7〉.
- 已知限制: 伺服端`execute`回覆無法序列化時,協定無欄位可通知用戶端,該筆`execute`之promise不落定(只發`error`事件於伺服端).

### S8 事件派發逐一隔離
- 規則: 兩端皆經`src/genEeEmit.mjs`之`eeEmit`以wsemi`evEmit`逐一隔離監聽器;某監聽器拋錯改以`error`事件`{msg:'listener error', err}`回報;`error`監聽器自身拋錯不再重發(wsemi以固定標籤印出摘要,不含拋出值).
- 盤點: `git grep -n "ee.emit" -- src`(不得再有直接`ee.emit`,皆走`eeEmit`或execute回覆專用之`ev.emit`).
- 測試: `api-server-protocol`〈裁示8〉(含「其他事件之監聽者拋錯且error之監聽者亦拋錯」:stderr摘要標籤為`[wsemi w-converws] listener threw`、不含拋出值)、`api-client`〈裁示8〉.

## 2. 測試與工具(`test/`)

- 單元: `test/unit-mergeSplitData.test.mjs`、`test/unit-sendSplitData.test.mjs`.
- 連線層(真實ws,127.0.0.1,埠由`listen(0)`取得): `test/api-server-crash.test.mjs`、`test/api-server-protocol.test.mjs`、`test/api-client.test.mjs`.會使行程崩潰之案例皆在子行程執行,斷言離開碼與其後他連線可用.
- 工具(`test/tools/`,不帶`.test.`): `net.mjs`(取空閒埠、原始TCP客戶端/伺服器、手工組框)、`child.mjs`(起子行程、JSON行事件、殘留以PID於exit事件時記錄)、`srvChild.mjs`/`cliChild.mjs`(受stdin指令控制之伺服端/用戶端)、`interop.mjs`(新舊版互通表).
- 執行: `npm test`(`mocha --parallel "test/*.test.mjs" --timeout 180000`);單檔自行以mocha指令執行.
- 環境變數: `TEST_WAIT_MS`(測試內等待事件之上限,預設15000,供修前版紅燈跑時縮短)、`CWS_SRC_ROOT`(子行程改載入指定根目錄之`src`,供互通與修前版對照).
