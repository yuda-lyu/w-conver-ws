# 規則帳本:轉接層與核心之接線、中斷與生命週期

本檔為 `rulebook.md` 之分冊(2026-12-30 起,只搬移),總說明與索引見該檔.內文之「本檔」「上節」「下表」等為拆分前之說法,所引之條號與節依索引找到所在之檔.

## T1 傳輸事件 → 核心入口(單一擁有者:兩個轉接檔之事件接線區)

- **規則**:每個傳輸事件只轉成一個核心入口,不另寫判斷:
  - 伺服端:`wss.on('connection')` → `ss.attach(conn)`(握手由客戶端 hello 之 `authorization` 經 `verifyConn` 驗證;`conn` 含 `id`、`address`、`query`、`headers`、`sendChunk`、`sendControl`、`close`、`terminate`);`message` 之資料片 → `h.onChunk(meta, bytes, ackCb)`(`ackCb` 回 ack 框,冪等);ack 框 → 以 `ackId` 找回 `sendChunk` 之 `ackCb`(遲到、重複、未知者靜默忽略);控制框 `hello` → `h.onHello({ v, chunkBytes, authorization })`;文字框、解不出之框、未知之 `t` → `h.onViolation()`(T3);`close` → `h.onClose()`;`wo.pushAll`/`pushTo` → `ss.pushAll`/`pushTo`(轉接層之 `stopping` 旗標已立者先 reject `'disconnected'`:核心停止後本即拒,此閘門涵蓋 `stopSessions` 非預期拋錯而會期仍在者);`wo.stop` → `ss.stopSessions()`(於 `stop()` 返回之前同步呼叫,先於任何傳輸之拆除).
  - 用戶端:`connect()` 內先 `cs.getAuthorization()`(取權杖耗時不計入握手期限,失敗 → 永久關閉),編好 hello 控制框(`{ t:'hello', ...cs.hello(), authorization }`;逾 `MAX_CONTROL_BYTES` 者同取權杖失敗,見〈身分驗證責任〉),再建立 WebSocket;`open` → `cs.onConnect(conn)` 後送該 hello;資料片 → `cs.onChunk`;ack → 對回 `ackCb`;控制框 `hello` → `cs.onHello({ v, chunkBytes, maxMessageBytes })`;`partial expired`(字串 `id`)→ `cs.onPartialExpired(id)`;`ping` → 無動作(僅重置活性);其餘 → `cs.onViolation()`;`close` → 依〈關閉碼〉(`cs.onDenied`/`cs.shutdown`/`cs.onDisconnect`);`wo.execute`/`push` → `cs.execute`/`push`;`wo.close` → `cs.close()`.
  - **舊連線之遲到事件以世代比對後才轉交核心**(補正 8):用戶端每次連線一個 `att`,事件處理一律先檢查 `att.dead || att !== cur`;重連後舊連線之 `close`、`message`、`error`、`open` 全部丟棄.
  - **終態先於通知**:`terminalPending` 先記下永久關閉之原因,再通知監聽者;監聽者於通知內同步 `close()` 時 `wo.close` 以 `cs.shutdown(terminalPending)` 保留該終態,不改寫為 `'closed'`.「通知」含四種外部函數:事件監聽者、`onTrace`、`funLog`、核心於本層呼叫期間所發之事件.傳輸已中斷而不會再重連者(`willRetry()` 為 `false`)於第一個通知之前以 `markEnd()` 定案為 `'disconnected'`;其後另有確定之原因者(4002、4003、4004)由 `onClose` 覆寫;仍會重連者不定案(通知內之 `close()` 為使用端之關閉,終態 `'closed'`).`close()` 之後不另發 `error('disconnected')`.
  - **呼叫外部函數之後不使用先前讀得之狀態**(同核心 R-CR-18 ⑦):返回後還要作用於該連線者以現行狀態重查(用戶端 `ended`、`att.dead || att !== cur`,伺服端 `rec.closing`、`stopping`),不另設旗標.站點全集(2026-12-28 以下列盤點指令逐站判定,同函數者併為一列):

    | 站點 | 外部函數 | 返回後 | 判定 |
    |---|---|---|---|
    | 用戶端 `emitError`、`terminal` | `funLog`、`error` 監聽者、`cs.shutdown` | 只發固定字串;`ended`、`terminalPending` 已先記 | 已套 |
    | 用戶端 `afterDisconnect`(通報連不上) | `onTrace`(`connect-failed`)、`funLog`、`error` 監聽者(經 `cs.onConnectFail`) | 重查 `ended`:通知內同步 `close()` 者不排定重連 | 已套 |
    | 用戶端 `afterDisconnect`(排定重連) | `onTrace`(`reconnect-schedule`) | 無後續;計時器先登記 | 已套 |
    | 用戶端 `failAttempt`、`onClose`(4001、其他) | `connClose`、`error` 監聽者(經 `cs.onDisconnect`) | `afterDisconnect` 重查 `ended`;`markEnd()` 先定案(`failAttempt` 由其呼叫端於第一個通知之前為之) | 已套 |
    | 用戶端 `onClose`(4002、4003、4004) | 同上 | 終態先記;`cs.shutdown` 以首個原因為準 | 已套 |
    | 用戶端心跳逾時、握手逾時 | `onTrace`、`funLog` | `failAttempt` 重查 `att.dead`;`markEnd()` 先定案 | 已套 |
    | 用戶端 `onHello` | `connOpen` 監聽者、`cs.onViolation` | 每次返回後重查 `ended || att.dead || att !== cur` | 已套 |
    | 用戶端 `conn.terminate` | 無(核心於返回後才發 `connClose`) | 重連或終止延至微任務;`markEnd()` 先定案 | 已套 |
    | 用戶端 `connect` | `getToken`、`error` 監聽者(經 `cs.getAuthorization`) | 重查 `ended || g !== gen` | 已套 |
    | 用戶端 hello 組不出(`cs.hello()` 非預期拋錯)或送不出、無法建立 WebSocket、`ws-error` | `funLog`、`onTrace` | `failAttempt`、`afterDisconnect` 重查;`markEnd()` 先定案 | 已套 |
    | 用戶端 `wo.close` | 核心所發之事件 | `cur !== null` 為現值 | 已套 |
    | 伺服端 `sweep` | `onTrace`(`heartbeat-tick`、`heartbeat-timeout`) | `connIds()` 於其後才讀;`terminateWs`、`sendFrame` 以現值判斷 | 已套 |
    | 伺服端 `ws.on('error')` | `onTrace`、`funLog`、`error` 監聽者 | `errEmitted` 先記;其後無狀態 | 已套 |
    | 伺服端 `ws.on('close')`、`ws.on('message')` | 核心所發之事件、`verifyConn` | 記帳先改完;每則來訊只呼叫一個核心入口,ack 回呼以現值判斷 | 已套 |
    | 伺服端 `listening`、`listen failed` | `funLog`、`error` 監聽者 | 只落定 `ready` 之定值 | 已套 |
    | 伺服端 `wo.stop` | `onTrace`(`stop`)、`stop failed` 之通報 | `stopPm` 先賦值;其餘步驟於微任務以現值執行 | 已套 |

- **盤點**:`git grep -nE "trace\(|diag\(|emitError\(|guardCore\(|stopStep\(|po\.funLog\(|markEnd\(" -- src`(外部函數之呼叫站點;新增者逐一列入上表);`git grep -n "\.on('\|ws\.on(\|wss\.on(" -- src/WConverwsServer.mjs`;`git grep -n "onChunk\|onHello\|onViolation\|onClose\|onConnect\|onDenied\|onDisconnect\|onPartialExpired\|shutdown(\|\.attach(" -- src`(核心入口之呼叫點;每一站點對應上列一個傳輸事件).
- **判準**:已套=上列每一事件各有接線案(下列測試);未套=轉接層於轉入核心之前自行解析封套、計數或改寫落定值.
- **測試**:`test/api-wiring.test.mjs`「伺服端: 傳輸事件 → 核心入口(T1)」「客戶端: 傳輸事件 → 核心入口(T1)與核心 → 傳輸函數(T2)」(走真實 ws;對端為原始 `ws` 或假伺服器,以線上位元組觀察)、`test/api-connection.test.mjs`「舊連線之遲到事件被丟棄(補正8)」「已發生之終止原因先定案再通知」(每一種通知一案,含仍會重連之對照).

## T2 核心 → 傳輸函數(單一擁有者:兩個轉接檔之 `conn` 物件)

- **規則**:核心只經 `conn`(伺服端:`sendChunk`、`sendControl`、`close`、`terminate`;用戶端:`sendChunk`、`close`、`terminate`)作用於傳輸,映射固定:
  - `sendChunk(meta, bytes, ackCb)` → 配發 `ackId` 並編碼為資料片框後 `ws.send(frame, { binary:true })`,回 `{ release }`(核心於 ack 逾時等情形釋放對照表項);傳輸已關閉或不在 `OPEN` 回 `false`(核心視為不可送).
  - `sendControl`(僅伺服端;`hello`、`partial expired`)→ 控制框;`hello` 補入 `heartbeatMs`.
  - `close(reason)` → 優雅關閉:`ws.close(closeCodeOf(reason), reason)`,並以 `CLOSE_GRACE_MS`(5 秒)計時器於對端不回關閉框時強制 `terminate()`(不讓不回應之對端占用連線至 ws 之 30 秒逾時).伺服端 `close` 後該連線來訊丟棄(`closing`);用戶端 `close` 同時記 `ended`、停止重連.
  - `terminate(reason)` → 異常中斷:`ws.terminate()`,使對端見 1006 而**重連**(已交給傳輸之位元組無從收回:ack 逾時、握手逾時).用戶端 `terminate` 結束該連線之記帳與傳輸後,**於微任務內**才 `afterDisconnect()`:核心之 `lostConn` 於 `conn.terminate()` 返回後才同步完成本次斷線(落定在途、發 `connClose`),重連之排程或不會再重連時之 `terminal` 須在其後,否則 `connClose` 之原因會被終態改寫、順序顛倒(外審 sol 之發現,`api-connection`「ack逾時而停用重連」「ack逾時而可重連」).
  - 伺服端 `stop()` 之排乾以**伺服器層之 `draining` 集合**追蹤:凡已送出 4001 而待其關閉交握之 ws(`stop` 當下之快照,以及 `stop` 開始後才升級完成而於 `onConnection` 之停止中分支以 4001 關閉者)皆入集合,`stop` 等到集合清空或 `STOP_DRAIN_MS`;逾時之 `stop-drain-timeout` trace 之 `count` 為集合大小(`api-lifecycle`「排乾期間才升級完成之連線」).
- **盤點**:`git grep -n "sendChunk\|sendControl\|terminate\|closeWs\|terminateWs" -- src`.
- **判準**:已套=核心之每個 `conn` 函數各有接線案;`close` 與 `terminate` 在對端可區分(關閉碼 vs 1006).
- **測試**:`test/api-wiring.test.mjs`「伺服端: 核心 → 傳輸函數(T2)」(`partial expired` 控制框、ack 逾時之 `terminate`、違規累計之 `close` 4003)、`test/api-ack.test.mjs`「ack逾時」、`test/api-connection.test.mjs`.

## T3 框守門與核心共用同一違規計數(單一擁有者:核心之 `onViolation`)

- **規則**:轉接層對「無法解成合法訊框」者**只呼叫** `h.onViolation()`/`cs.onViolation()`,不自己計數、不自己發 `error('protocol error')`、不自己關閉(關閉與 `error` 由核心於累計達上限(3)時以 `conn.close('protocol error')` 與 `emit('error')` 做):文字框、空框、未知種類、截斷之標頭、資料片 `idLen` 超出、控制框超長(> 16384)或非純物件或 `t` 非字串或 UTF-8 無效、未知之 `t`.ws 層自己偵測之框錯誤(未遮罩框、保留位元、非法 opcode、超長框 1009 等,錯誤碼 `WS_ERR_*`)已由 ws 關閉該連線:伺服端另發一次 `error('protocol error')`(每連線至多一次,`errEmitted`);用戶端視為傳輸異常而依退避重連(兩端不對稱,見 state〈已知〉).
  - hello 之前收到資料片者依核心之規定(核心判協定錯誤,以 4003 關閉).
- **盤點**:`git grep -n "onViolation" -- src`(轉接層之呼叫點:兩端各 3 處——文字框、解不出之框、未知 `t`;不得出現第二份計數器);`git grep -n "violation\|violations" -- src` → 0 筆.
- **判準**:已套=違規之累計只有核心一處(`protocol-violation` trace 之 `count` 為 1、2、3 單調);未套=轉接層自存計數、自行發 `error('protocol error')`(`WS_ERR_*` 之一次通報除外).
- **測試**:`test/api-wiring.test.mjs`(兩端各 0/1/2 次片段違規後再 1 個不合格之框共用同一計數)、`test/api-protocol-malformed.test.mjs`「協定2之畸形資料片」「敵意之ws框不使伺服器行程結束」「用戶端收到敵意之ws框」.

## T4 四種中斷情形之落定值(單一擁有者:用戶端轉接層之 `onClose`/`afterDisconnect` 與核心之落定政策)

| 情形 | 在途呼叫 | 排隊呼叫(等 hello) | 其後新呼叫 | 重連 | `error` 事件 |
|---|---|---|---|---|---|
| 伺服器停止(`stop()`,4001) | `'disconnected by server'` | 握手已通過者無排隊;握手未完成者保留至重連後 | 排隊至重連後送出 | **是**(退避;重啟後自動恢復) | `'disconnected by server'`(核心於 `onDisconnect` 發) |
| 伺服器停止(4001)而不會重連(`reconnection:false`、`reconnectionAttempts` 用盡) | `'disconnected by server'` | `'disconnected'` | `'disconnected'` | 否(永久關閉,須另建用戶端) | 先 `'disconnected by server'`(核心),`connClose('disconnected by server')` 後再 `'disconnected'` 一次(轉接層之終態;補正 7 之字面,外審 sol #2 採納) |
| ack 逾時(`ackTimeoutMs`,核心 `lostConn`) | 該則 `'timeout'`、同連線其他 `'disconnected'` | 保留至重連後(可重連時) | 同左 | 可重連者是;否則同「網路中斷而不會重連」 | 可重連者無;不會重連者 `connClose('timeout')` 之後才 `error('disconnected')` 一次 |
| 網路中斷(傳輸層被毀、心跳逾時、握手逾時、1006 等) | `'disconnected'` | 保留至重連後送出 | 排隊至重連後送出 | 是(`connReconnect`) | 無 |
| 網路中斷而不會重連(`reconnection:false`、`reconnectionAttempts` 用盡) | `'disconnected'` | `'disconnected'` | `'disconnected'` | 否(永久關閉,須另建用戶端) | `'disconnected'` 一次(終態先於通知) |
| 握手被拒(4002) | 無(尚無 hello) | `'permission denied'` | `'permission denied'` | 否(永久關閉) | `'permission denied'` |
| 協定錯誤(4003)、版本不合(4004) | `'protocol error'`/`'protocol version mismatch'` | 同左 | 同左 | 否(永久關閉) | 同左 |
| 用戶端 `close()`(1000) | `'closed'` | `'closed'` | `'closed'` | 否 | 無 |

- **規則**:`4001` → `cs.onDisconnect({ reason:'disconnected by server', code:'disconnected by server' })` 後 `afterDisconnect`(依退避重連);其他非表內之傳輸中斷 → `cs.onDisconnect({ reason:'disconnected', code:'disconnected' })`(僅在已 `onConnect` 者:`opened`)後 `afterDisconnect('disconnected')`;`afterDisconnect` 於 `reconnection` 為 `true` 且 `attemptsUsed < reconnectionAttempts` 時以 `calcDelay` 排定重連(**計時器先登記、再發 `reconnect-schedule` 觀察事件**:觀察回調內同步 `close()` 者方清得到它),否則 `terminal`(`disconnected`,發一次 `error`;不分該次中斷之原因,含 4001).握手逾時、心跳逾時、hello 送不出:`failAttempt`(結束該連線並丟棄其後事件,`cs.onDisconnect`,再 `afterDisconnect`).落定仍由核心做,轉接層不另寫落定邏輯.
- **補正 7**:不會再重連者於傳輸中斷時即為終止:發一次 `error('disconnected')` 並 `cs.shutdown('disconnected')`(同 `w-conver-socketio` 帳本 T4).
- **與 `w-conver-socketio` 之差異(傳輸專屬)**:`wo.close()` 用 `cs.close()`(`'closed'`,關閉碼 1000),其後之呼叫 reject `'closed'`;`w-conver-socketio` 為 `shutdown('disconnected')`.見報告〈需裁示〉.
- **盤點**:`git grep -n "afterDisconnect\|failAttempt\|terminal(\|onDenied\|shutdown(" -- src/WConverwsClient.mjs`.
- **測試**:`test/api-connection.test.mjs`「中斷情形: 在途、排隊、其後新呼叫之落定值與是否重連(T4)」、`test/api-wiring.test.mjs`、`test/api-auth.test.mjs`.

## T5 事件介面(單一擁有者:`wsemi/src/evem.mjs` 與核心之 `emit`)

- **規則**:兩個類別之實例為 `Evem`:`on(event, fn, context)` 之 `this` 為 `context`(預設為實例)、`once` 只觸發一次、一個監聽者拋錯或回傳被拒絕之 Promise 不影響其餘監聽者與行程;轉接層不自行呼叫使用者監聽者(一律經 `ss.emit`/`cs.emit`).
- **盤點**:`git grep -n "\.listeners(\|getListenerEntries\|wo\.emit(" -- src` → 0 筆.
- **測試**:`test/api-wiring.test.mjs`「事件介面(T5)」、`test/api-failure.test.mjs`(監聽者失敗).

## 〈失敗通道〉(T6)

- **規則**:轉接層發出之 `error` 事件值、reject 值與關閉原因一律取自核心之 `ERR_CODES`;`connClose` 之 `reason` 為 `ERR_CODES` 之一(傳輸原生之碼與字串不外露).轉接層自行發出者(皆屬 `ERR_CODES`):`'listen failed'`、`'stop failed'`(核心保留給轉接層)、`'protocol error'`(伺服端 ws 框錯誤之一次通報)、`'disconnected'`(不會再重連者之終止)、`'getToken failed'`(權杖過長;`getToken` 本身之失敗由核心發出)、`'protocol error'` 與 `'protocol version mismatch'`(用戶端收到 4003、4004).
- **`error` 事件與診斷輸出同發**:每一則 `error` 之前先以同一字串輸出一次診斷(`funLog` 或 console);轉接層自行發出者一律經 `emitError`,不直接 `cs.emit('error', …)`.終止路徑全集:

  | 終止路徑 | 診斷 | `error` | 發出者 |
  |---|---|---|---|
  | 4001(伺服器停止;會重連者為暫時) | `disconnected by server` | 同左 | 核心 `onDisconnect` |
  | 4002(握手被拒) | `permission denied` | 同左 | 核心 `onDenied` |
  | 4003、4004 | `protocol error`、`protocol version mismatch` | 同左 | 轉接層 `emitError` |
  | 自行判定之違規累計、版本不合、hello 逾時 | 同上兩詞 | 同左 | 核心 |
  | 不會再重連之中斷(含 4000、其他關閉碼、握手逾時、心跳逾時、ack 逾時) | `disconnected` | 同左 | 轉接層 `terminal` |
  | `getToken` 失敗;權杖過長 | `getToken failed` | 同左 | 核心;轉接層 `terminal` |
  | 使用端 `close()` | 無 | 無 | — |
  | 連不上而仍在重試(**非終止**:會期與排隊之呼叫不變) | `can not connect` | 同左,每段期間一次 | 核心 `onConnectFail` |

- **盤點**:`git grep -n "emitError(\|terminal('\|shutdown('" -- src`(逐一核對屬 `ERR_CODES`);`git grep -n "emit('error'" -- src` → 恰 2 處(兩端之 `emitError` 內).
- **測試**:`test/api-failure.test.mjs`、`test/api-diag.test.mjs`、`test/api-connection.test.mjs`.

## 〈故障隔離〉(單一擁有者:兩個轉接檔之 `guardCore`、伺服端之 `stopStep`、`http` 回呼與 `ws.on('close')`)

- **規則**:核心入口或傳輸物件非預期同步拋錯時,轉接層①不使行程結束(不外洩到 ws 事件發射端、計時器或 `http` 回呼)、②不跳過其後之收尾(清連線表、清計時器、重連排程、關閉現行連線、關埠)、③不外洩到呼叫端(`stop()`、`close()` 仍恆 resolve).作法:
  - 呼叫核心而拋錯會穿出事件或跳過收尾者經 `guardCore(label, fn)`(只進診斷,標籤 `emit failed`、`shutdown failed`、`close failed`、`disconnect failed`、`denied failed`、`sweep failed`).已在事件處理之 `try` 內者(伺服端 `attach`、`message` 之 `onViolation`/`onChunk`/`onHello`;用戶端 `message` 與 `open` 內之各入口)不重複包.
  - `stop()` 之三個步驟(核心 `stopSessions`、以 4001 關閉並排乾、中斷殘餘連線)各經 `stopStep`:拋錯只發 `error('stop failed')`,其後步驟照做;不以單一最外層捕捉取代(恆 resolve 了,但其後之步驟仍被跳過).
  - 伺服端 `ws.on('close')` 須先於 `recs.set` 與任何可能拋錯之工作註冊:其後任一步拋錯時由它清連線表並通知核心.`http` 回呼整體包 `try/catch`,失敗即 `res.destroy()`.
  - 使用端直接呼叫之 `execute`、`push`、`pushAll`、`pushTo` 回傳核心之 Promise,不另包(拋錯即傳給呼叫者).
- **盤點**:`git grep -nE "(cs|ss)\.[a-zA-Z]+\(|(rec\.)?\bh\.on[A-Za-z]+\(" -- src`(逐站判為:經 `guardCore`/`stopStep`;在 `try` 內;回傳給呼叫者;不得有第四類).
- **判準**:已套=上列每一類站點各有案或屬 `try` 內;未套=在事件回呼、計時器回呼或 `stop`/`close` 本體內裸呼叫核心.
- **測試**:`test/api-fault.test.mjs`(核心入口之拋錯以 `test/tools/faultCore.mjs`、`faultLoad.mjs` 之測試專用接縫注入:只換帶 `?wcvfault` 之 `src` 模組;傳輸物件之拋錯以暫換原型方法注入).

## 〈推送〉

- **規則**:`pushAll` 對當下已通過握手之全部連線各送一次(核心);`stop()` 後(含同一同步堆疊內)之 `pushAll`、`pushTo` reject `'disconnected'`(轉接層之 `stopping` 閘門);0 連線而資料可序列化者 resolve `{ total:0, ok:0, failed:0 }`;不可序列化者 reject `'invalid output: must be serializable'`(即使 0 連線).`push`(用戶端)之 `mode` 為 `'broadcast'` 或 `'deliver'`(其他值視為 `'deliver'`),伺服端 `clientPush` 之 `ctx.mode`;伺服端 `serverPush` 之 `ctx.mode`:`pushAll` 為 `'broadcast'`、`pushTo` 為 `'deliver'`.
- **測試**:`test/api-push.test.mjs`.

## 〈生命週期〉(T7)

- **規則**:伺服器 `ready` 恆 resolve 布林(埠被占 → `false` ＋ `error('listen failed')`,不 reject);`funLog` 於監聽後收 `('listening', { port, host })`(`port: 0` 時供取得實際埠);`stop()` 順序固定:標記 `stopping` → `stopPm` 賦值(拆除傳輸之步驟排入微任務)→ `ss.stopSessions()`(核心同步落定在途;通知期間再呼叫 `stop()` 得同一 Promise)→ 返回(以上皆同步:返回之後不再發 `connChange`、`execute`、`clientPush`)→ 停心跳 → `await wo.ready` → 全部 ws 連線(含尚在握手者)以 4001 關閉並至多等 `STOP_DRAIN_MS` → 逾時者強制中斷(trace `stop-drain-timeout`)→ `wss.close()` → `server.close()` 並 `closeAllConnections()`;`stop()` 恆 resolve、冪等(各步驟之拋錯隔離見〈故障隔離〉).一般 http 請求回 426(`Content-Length` 與 `Content-Type: text/plain`).用戶端 `close()`:恆 resolve、冪等;停止重連、關閉碼 1000、清全部計時器(握手、心跳、重連、關閉寬限);其後之呼叫 reject `'closed'`.心跳:伺服端每 `heartbeatMs`(預設 30000;0 停用;1000～600000)對每條連線送 ws ping,已通過握手者另送控制框 `ping`;連續兩個間隔無任何來訊(訊框、ws `ping`、ws `pong`;伺服端兩種控制框事件皆須接)者 `terminate`(trace `heartbeat-timeout`);用戶端依伺服端 hello 之 `heartbeatMs`(未帶或 0 即不偵測,不計違規)同樣偵測(瀏覽器看不到 ws ping,以控制框 `ping` 判定).
- **盤點**:`git grep -n "setTimeout(\|setInterval(" -- src`(每個計時器須有對應之 clear 或 `unref`).
- **判準**:測試收尾之殘留檢查(`test/tools/harness.mjs` 之 `createTracker().end`:埠釋放、行程監聽數回基準、無殘留計時器)全綠.
- **測試**:`test/api-lifecycle.test.mjs`(含「`stop()` 返回之前會期即已停止」〔驗證結果於前後 0～4 個微任務到達,三個階段各一案〕「`stop()` 於監聽進行中呼叫須等監聽完成」「`stop()` 須等 `server.close` 之完成通知」兩案,以攔截 `dns.lookup`／`http.Server.prototype.close` 扣住時序)、`test/api-connection.test.mjs`(含「`ws.send` 拋錯即回報未送出」「核心永久關閉時握手期限計時器隨即清除」「`hello` 之 `heartbeatMs` 無效而為第 3 次違規」)、`test/api-browser-path.test.mjs`(心跳),以及每個 api 測試檔之收尾.

## 〈用戶端傳輸〉(T8)

- **opt 讀取**:`parseOpt` 以**同一個** `getOptReader` 先 `readSessionOpt(rd, side)`,再讀傳輸專屬之鍵,每鍵只讀一次;伺服端 `port`(預設 8080,0～65535)、`host`(預設 `127.0.0.1`)、`heartbeatMs`;用戶端 `url`(`ws:`/`wss:` 絕對網址,預設 `ws://localhost:8080`)、`reconnection`(預設 `true`)、`reconnectionAttempts`(預設 `Infinity`)、`reconnectionDelay`(預設 1000,≥100)、`reconnectionDelayMax`(預設 `max(5000, reconnectionDelay)`)、`randomizationFactor`(預設 0.5,0～1).已移除之鍵:`strSplitLength`、`token`(核心)、`maxPending`、`maxPayload`(本層),給了值(`rd.status(鍵) !== 'absent'`:非 `undefined`/`null`,讀取拋錯者亦是)即同步拋錯.不改寫輸入 `opt`.`opt.debug===true` 時無效值之警告不含值.
  - **連線目標**(`url`、`port`、`host`):給了而無效者以 `rd.strict`/`rd.strictInt` 同步拋錯(`invalid opt.<鍵>: must be …`,不含值),不改連或改聽預設之位址;`undefined`、`null` 為未給,取預設;`opt` 本身給了而非一般物件者同樣拋錯(`invalid opt: must be a readable object`).依據:跨套件規格〈輸入參數之檢測機制〉之連線目標一節,作法同 `w-comor-websocket`.
  - **數值鍵收數字字串**:`port`、`heartbeatMs`、`reconnectionAttempts`、`reconnectionDelay`、`reconnectionDelayMax`、`randomizationFactor` 一律經 `rd.int`/`rd.num`/`rd.strictInt`,不自寫 `Number.isSafeInteger` 之判定(會拒收數字字串);`reconnectionAttempts` 另收 `Infinity`;`heartbeatMs` 之有效範圍不連續(0 或 1000～600000),以 `rd` 帶判定函數 `isHeartbeat`(兩段各一次 `iseint`)於同一次讀取判定後 `cint`;不得分兩次警告(`rd.int` 與 `rd.warn` 不共用「每鍵每行程一次」之紀錄,會警告兩次).
  - **未宣告之鍵**:`getOptReader` 之 `known` 為核心之 `SESSION_OPT_KEYS`、本層之鍵與已移除之鍵(模組常數 `KNOWN`);核心之鍵不在本套件另抄一份.新增傳輸專屬之鍵時一併加入.
- **退避**:延遲 = `min(reconnectionDelayMax, reconnectionDelay × 2^n)` 加上 ±`randomizationFactor` 之隨機偏移(結果夾於 [0, max]);`n` 為連續失敗次數,握手通過(收到 hello)後歸零;`reconnectionAttempts` 為連續次數上限.trace `reconnect-schedule`(`{ delay, attempt }`).
- **連不上之通報**:每次傳輸(`att`)結束時 `afterDisconnect(att)` 於該次未通過握手(`att.passed`,取自 `cs.onHello` 之回傳)者呼叫一次 `cs.onConnectFail({ status, retry: willRetry(), getDetail })`,先於排定重連;其餘(次數、期間、只通知一次)由核心負責.`status` 由 `statusOf` 自 `ws` 之錯誤訊息 `Unexpected server response: N` 取得(`ws` 不以欄位提供;瀏覽器無).4002、4003、4004 與 `getToken` 失敗等有確定原因而永久關閉者不經此函數.
- **握手期限**(補正 3):由轉接層自**建立 WebSocket 起**計時(`ackTimeoutMs`),涵蓋升級與 hello,早於核心之期限(核心自 `onConnect` 起算);屆至:trace `connect-timeout`、診斷 `handshake timeout`(warn)、`failAttempt`(結束該連線、丟棄其後事件、`cs.onDisconnect`、計為一次連不上、依退避重連).取權杖之耗時不計入.
- **瀏覽器分支**:`w-websocket-client` 於 `window.document` 存在時用 `getGlobal().WebSocket`(原生),`binaryType='arraybuffer'`;`wsOptions`(`maxPayload`、`perMessageDeflate`)只 Node.js 端有作用;瀏覽器無 `terminate()` 者改 `close()`.原生 `WebSocket` 之 `close` 事件只帶碼,故用戶端以碼對照原因(〈關閉碼〉).未經 `w-websocket-client` 之缺口:無(`isBinary`、關閉碼、`binaryType` 皆由其現行介面取得).
- **盤點**:`git grep -nE "\brd(\(|\.[a-zA-Z]+\()|getOptReader\(" -- src`;`git grep -n "new WSC\|WSC(" -- src`.
- **測試**:`test/unit-opt.test.mjs`、`test/api-connect-fail.test.mjs`(未啟動、401、503、不回應、握手前中斷、重啟後恢復、次數用盡、`reconnection:false`、監聽者內同步 `close()`)、`test/api-connection.test.mjs`「重連之退避」、`test/api-wiring.test.mjs`「握手期限由轉接層自建立WebSocket起算(補正3)」、`test/api-browser-path.test.mjs`.

## 〈觀察事件〉

- **規則**:`opt.onTrace` 收單一事件物件(凍結,`{ type, ... }`,wsemi `getTrace` 之形狀,不含資料值);核心之事件見核心 README;轉接層自有:伺服端 `heartbeat-tick`(`count`)、`heartbeat-timeout`、`ws-error`(`code`)、`stop-drain-timeout`(`count`);用戶端 `connect-timeout`、`heartbeat-timeout`、`reconnect-schedule`(`delay`、`attempt`)、`ws-error`(`code`).`onTrace`/`funLog` 拋錯或 reject 不影響運作.
- **測試**:`test/api-diag.test.mjs`「觀察事件(onTrace)」「診斷輸出(funLog)」「正常工作階段不輸出至console」「轉接層自身之error之診斷輸出」(`error` 事件與診斷輸出同發;未給 `funLog` 者走 `console.error`).
