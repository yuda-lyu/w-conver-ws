# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

> 建立:2026-12-15(協定 2 改版).本套件為「ws 轉接層」:協定與會期核心一律用共用套件 `w-conver-core`(下稱「核心」;其規則帳本為 `node_modules/w-conver-core/sgud/rule/rulebook.md`,條目編號 `R-CR-nn`),本檔只留轉接層之規則;1.x 之舊規則(S1～S8、R1～R10)隨 1.x 之字串分包協定一併移除,其中新協定下仍適用之性質之對照見〈1.x 案之對照〉.同形之範例為 `w-conver-socketio`(socket.io 轉接層),兩者之界線表、T 系列與介面逐項對齊.盤點指令一律於套件根執行(`git grep` 之範圍天然與 `.gitignore` 一致);行號隨改動漂移,以函數名與盤點指令重查為準.

## 目錄

| 節 | 內容 |
|---|---|
| 〈核心與傳輸之界線〉 | 單一來源:誰擁有什麼 |
| 〈進入檔〉 | 匯入路徑、`main`、只有 default 匯出 |
| 〈線上格式〉 | 三種二進位框之位元組格式(`src/frame.mjs`) |
| 〈關閉碼〉 | 關閉碼表(含表外原因之固定碼 4000) |
| T1 | 傳輸事件 → 核心入口 |
| T2 | 核心 → 傳輸函數 |
| T3 | 框守門與核心共用同一違規計數 |
| T4 | 四種中斷情形之落定值 |
| T5 | 事件介面 |
| 〈身分驗證責任〉 | `verifyConn`、`getToken` 之接線 |
| 〈失敗通道〉 | 詞彙與錯誤事件(T6) |
| 〈值之往返〉 | 序列化依核心 |
| 〈上限與資源〉 | 框上限、組裝預算、名額 |
| 〈遠端輸入〉 | 對端送來之任何位元組不得使行程結束 |
| 〈故障隔離〉 | 核心入口或傳輸物件非預期拋錯時之界線 |
| 〈推送〉 | `pushAll`、`pushTo`、`push` |
| 〈生命週期〉 | `ready`、`stop()`、`close()`、心跳(T7) |
| 〈用戶端傳輸〉 | 重連退避、握手期限、瀏覽器分支、`opt` 讀取(T8) |
| 〈觀察事件〉 | `onTrace` 之轉接層事件 |
| 〈建置〉 | UMD 之外部依賴與入口形狀(T9) |
| 〈1.x 案之對照〉 | 刪除之 1.x 測試 → 新協定下之案 |

## 〈核心與傳輸之界線〉(單一來源;`src/` 各檔之註解引用本節)

| 事項 | 擁有者 | 說明 |
|---|---|---|
| 封套、分片與組裝、片標頭驗證、ack 碼、窗口送出 | **核心** | `encodeEnvelope`、`decodeEnvelope`、`splitBytes`、`sendChunks`、`createAssembler` 不於本套件使用(`unit-entry` 之識別字掃描守門) |
| hello 協商(版本、片長範圍)、握手期限(伺服端:升級後未完成 hello;用戶端:自 `onConnect` 起算之 hello 逾時) | **核心** | 轉接層只把傳輸事件轉成核心入口;用戶端另有轉接層自建立 WebSocket 起算之期限(〈用戶端傳輸〉) |
| 請求與回覆、推送、取消、逾時、`signal`、名額與外送上限、違規計數與處置 | **核心** | 計數站點只有核心之 `onViolation`(R-CR-21),轉接層不自己計數(T3) |
| 監聽者隔離、`error` 事件只發固定詞彙、診斷遮罩、`authSecrets` | **核心** | 事件由 `ss.emit`/`cs.emit` 發出;監聽者逐一隔離(wsemi `evEmit`) |
| opt 讀取:共用鍵、`verifyConn`、`getToken`、`tokenType`、已移除之鍵(`strSplitLength`、`token`) | **核心**(`readSessionOpt`) | 轉接層以**同一個** `getOptReader` 先交 `readSessionOpt(rd, side)`,再讀傳輸專屬之鍵,每鍵只讀一次 |
| 序列化(`undefined`、`NaN`、`Date`、`Error`、`Uint8Array`) | **核心** | 轉接層不另作轉換 |
| http 伺服器與 ws 升級、426、`host`/`port`、`maxPayload`、`perMessageDeflate:false` | **轉接層** | 傳輸專屬 |
| 三種二進位框之編解碼(資料片、ack、控制框)與其格式檢查 | **轉接層**(`src/frame.mjs`,兩端共用) | 只做框本身之格式;內容之合法性(id、`seq`/`total`、酬載長度、ack 之 `code` 是否屬表)由核心驗證 |
| ack 序號(`ackId`)之配發與對照表 | **轉接層** | 核心之 `sendChunk` 回呼 `ackCb`,轉接層以 `ackId` 對回;核心對「回應之 ack」只收 `onChunk` 之回呼 |
| 心跳(ws ping/pong、控制框 `ping`、連續兩個完整間隔無來訊即中斷) | **轉接層** | 核心不知有心跳.用戶端自建立計時器起算(`seen=false`、`idle=0`:hello 已於計時器之前收到,不抵第一個間隔),完全靜默者約 2 個間隔後中斷;伺服端以全連線共用之 `sweep` 掃描(連線建立與掃描之相位無關),完全靜默者約 2～3 個間隔內中斷.伺服端 hello 之 `heartbeatMs` 須為 0、未給或 1000～600000 之整數,否則用戶端 `cs.onViolation()` 一次且不啟動偵測(外審 sol #9) |
| 關閉碼之映射與用戶端之處置(重連或永久關閉) | **轉接層** | 核心只交 `conn.close(reason)`(原因取自 `ERR_CODES`),碼由轉接層換(〈關閉碼〉) |
| 重連與退避、握手逾時之重連、`reconnection*` 鍵 | **轉接層**(用戶端) | 傳輸專屬;重連後之落定值由核心依 T4 之政策 |
| 握手時之 `verifyConn` 呼叫 | 轉接層轉交、**核心**判定 | 以 `h.onHello` 之 `authorization` 為唯一出口;`conn.query`/`conn.headers`/`conn.address` 取自升級請求 |
| 傳輸之關閉:優雅(`ws.close(code, reason)`)與異常中斷(`ws.terminate()`) | **轉接層** | 核心呼叫 `conn.close`/`conn.terminate`,轉接層映射(T2) |
| 關閉原因之詞彙(`connClose`、`error`、reject 值) | **核心**(`ERR_CODES`) | 轉接層不增列(〈失敗通道〉);轉接層自行發出者見該節 |

換成其他傳輸(如 `w-conver-socketio`)時,只換「轉接層」那一欄:核心之呼叫順序與入口相同,見核心 README〈轉接層須實作之介面〉.

## 〈進入檔〉

- **規則**:`src/` 只有 `WConverwsServer.mjs`、`WConverwsClient.mjs`、`frame.mjs` 三個檔.兩個建構子入口模組**只有 `default` 匯出**(`parseOpt` 掛為建構子之靜態屬性,供測試取用),理由見〈建置〉;`frame.mjs` 非建置入口(檔名不以 `W` 起首,`toolg/gDistRollup.mjs` 之入口選取不含它).匯入路徑 `w-conver-ws/src/WConverwsServer.mjs`、`w-conver-ws/src/WConverwsClient.mjs` 與 `package.json` 之 `main`(`dist/w-converws-server.umd.js`)不變.1.x 之 `src/mergeSplitData.mjs`、`src/sendSplitData.mjs`、`src/genEeEmit.mjs` 已移除(核心取代).
- **盤點**:`git ls-files src`(恰 3 檔);`git grep -n "^export" -- src/WConverwsServer.mjs src/WConverwsClient.mjs` → 各恰一行 `export default`;`git grep -nE "encodeEnvelope|decodeEnvelope|createAssembler|sendChunks|authSecrets" -- src` → 0 筆(核心邏輯不得於本套件重寫;`splitBytes` 同).
- **測試**:`test/unit-entry.test.mjs`(含識別字掃描之盲點自測).

## 〈線上格式〉(單一擁有者:`src/frame.mjs`;兩端共用同一份)

全部為 WebSocket **二進位框**,第 1 個位元組為種類;文字框一律視為違規(T3).所有多位元組整數為大端.

| 種類 | 位元組 | 格式 |
|---|---|---|
| `0x01` 資料片 | `[1][ackId u32][idLen u8][id][seq u32][total u32][payload]` | `id` 為 ASCII(核心驗證 `RE_ID`,至多 64 字元);`idLen` 為 0 或超出框長者為格式錯 |
| `0x02` ack | `[2][ackId u32][ok u8][codeLen u8][code]` | `ok` 為 0 或 1;`ok=1` 者 `codeLen` 為 0;`ok=0` 者 `codeLen` 須 ≥ 1 且 `code` 全為 ASCII 位元組(空碼或含高位元組者 `decodeFrame` 回 `null` → 違規;是否屬 `ACK_CODES` 由核心判,不屬者核心以 `'protocol error'` 處置).送端 `encodeAck` 對非字串、空、逾 255 或含非 ASCII 字元之 `code` 一律改用 `'protocol error'`(不逐字改為 `?`) |
| `0x03` 控制框 | `[3][UTF-8 JSON]` | 整框至多 16384 位元組;JSON 須為純物件(非陣列、非 null)且含字串 `t`;`fatal` UTF-8 解碼,不以 U+FFFD 取代.送端 `encodeControl` 對不是「含字串 `t` 之一般物件」者同樣拋 `invalid control`(呼叫端視為未送出) |

- 控制框之 `t`:`hello`(用戶端 → 伺服端:`{ t:'hello', v, chunkBytes, authorization }`;伺服端 → 用戶端:`{ t:'hello', v, chunkBytes, maxMessageBytes, heartbeatMs }`,`heartbeatMs` 為傳輸專屬鍵,核心之 hello 無此鍵,由 `sendControl` 補入)、`ping`(伺服端 → 用戶端,心跳)、`partial expired`(伺服端 → 用戶端,含字串 `id`).`t` 為其他值、`partial expired` 缺字串 `id`(用戶端端)、`t` 非字串者:`onViolation`.
- ws 單框上限 `maxPayload = chunkBytes + 128`(`MAX_FRAME_EXTRA`;資料片標頭之格式上限為 1+4+1+255+4+4 = 269 位元組,但核心之 `id` 至多 64 字元,實際標頭 ≤ 78 ≤ 128;控制框 ≤ 16384 ≤ `chunkBytes`(≥ 16384)+ 128);超過者由 ws 以 1009 關閉(不進核心).`perMessageDeflate:false`(框為已分片之二進位,壓縮只增加 CPU 與解壓放大之風險);瀏覽器端 `binaryType='arraybuffer'`.
- **解碼只做格式**:`decodeFrame(u8)` 回 `null`(解不出)或 `{ kind:'chunk', ackId, meta:{ id, seq, total }, bytes }`/`{ kind:'ack', ackId, ok, code }`/`{ kind:'control', obj }`;`null` 一律走 `onViolation`.
- **盤點**:`git grep -n "decodeFrame\|encodeChunk\|encodeAck\|encodeControl" -- src`(收端站點:兩個 `message` 處理;送端站點:`sendChunk`、`sendControl`、ack 回覆).
- **測試**:`test/unit-frame.test.mjs`(手算之位元組向量,不以編碼器驗解碼器;每一種格式錯各一案;未知種類與隨機位元組)、`test/api-large.test.mjs`(片界 ±1)、`test/api-ack.test.mjs`.

## 〈關閉碼〉(單一擁有者:`src/frame.mjs` 之 `CLOSE_CODES`)

碼與原因字串皆固定,原因只用 `ERR_CODES` 之詞彙.核心以 `conn.close(reason)` 交來者,由轉接層以此表換成碼;表外之原因一律用**固定碼 4000**(`CODE_OTHER`).

| 碼 | 送方與時機 | 原因 | 用戶端之處置 |
|---|---|---|---|
| 1000 | 用戶端 `close()` | `closed` | 不重連(用戶端自己關閉) |
| 4001 | 伺服端 `stop()`(含停止中才到達之連線) | `disconnected by server` | `cs.onDisconnect({ reason, code:'disconnected by server' })` 後**依退避重連** |
| 4002 | 伺服端,握手驗證不過 | `permission denied` | `cs.onDenied()`,永久關閉 |
| 4003 | 任一端,協定錯誤(違規累計、握手前收資料片) | `protocol error` | `cs.emit('error', …)` 後 `cs.shutdown(…)`,永久關閉 |
| 4004 | 任一端,版本不合 | `protocol version mismatch` | 同上,永久關閉 |
| 4000 | 表外之原因(核心交來之其他 `ERR_CODES` 詞彙,如 `'disconnected'`、`'timeout'`、`'getToken failed'`) | 原詞彙 | 對端視為傳輸異常:`cs.onDisconnect({ 'disconnected' })` 後依退避重連 |
| 其餘(1006、1001、1009、1011、伺服端送來之 1000 等) | 傳輸異常 | — | 同 4000 之處置 |

- **4000 於現行核心不可由線上觀察到**:核心只以表內五個原因呼叫 `conn.close`;4000 為防禦性之固定碼,以單元測試釘住(`closeCodeOf` 對每個表外之 `ERR_CODES` 詞彙回 4000).用戶端對 4000 之處置與「其他」列相同(重連),見 `test/api-connection.test.mjs`「關閉碼矩陣」.
- 關閉框之 `reason` 字串即原因詞彙(≤ 123 位元組之限制由詞彙之長度保證).
- **盤點**:`git grep -n "closeCodeOf\|reasonOfCode\|CLOSE_CODES" -- src`.
- **判準**:已套=表之每一列各有案(用戶端收到之每個碼、伺服端送出之每個碼);未套=轉接層自行決定碼或自行判斷是否重連於表之外.
- **測試**:`test/unit-frame.test.mjs`「關閉碼表」、`test/api-connection.test.mjs`「關閉碼矩陣: 用戶端收到之每一個關閉碼」「關閉碼矩陣: 伺服端送出之每一個關閉碼」.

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
    | 用戶端 `afterDisconnect` | `onTrace`(`reconnect-schedule`) | 無後續;計時器先登記 | 已套 |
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

## 〈身分驗證責任〉

- **規則**:`verifyConn` 之判定、遮罩與嚴格 `true` 皆在核心(R-CR-09、R-CR-10).轉接層只做:①用戶端於每次(重)連線前 `cs.getAuthorization()`,以 hello 控制框之 `authorization`(`${tokenType} ${token}`)送出,**不放網址、不放標頭**;②伺服端以升級請求之 `query`、`headers`、`address` 組入 `conn`(`verifyConn` 可取得 `origin` 等標頭);③`verifyConn` 拒絕 → 核心以 4002 關閉,用戶端永久關閉;④權杖使 hello 訊框逾控制訊框上限(`MAX_CONTROL_BYTES`,16384 位元組;伺服端之 `decodeFrame` 對超長者只計違規而無從讀取)者,於建立 WebSocket 之前即以與 `getToken` 失敗相同之方式處置:`terminal('getToken failed')`(`error` 一次、永久關閉、全部呼叫以該詞落定),診斷之 `safe` 為 `{ code:'message too large', count:<位元組數> }`、細節寫明長度與上限,不含權杖.交給 `verifyConn` 之 `query`、`headers` 每次為複本(核心 R-CR-10).**不檢查 `Origin`**(瀏覽器之跨站連線與其他連線同樣只以 `verifyConn` 判定).未給 `verifyConn` 者全部放行,README 與 JSDoc 明寫.
- **盤點**:`git grep -n "authorization\|getAuthorization" -- src`.
- **測試**:`test/api-auth.test.mjs`(握手之放行判定:嚴格等於 `true`;每則請求之驗證;交給 `verifyConn` 之查詢與標頭;憑證之傳遞:權杖不在網址或標頭;權杖過長:上限 ±1 位元組、非 ASCII、重連時才過長;握手期限).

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

- **盤點**:`git grep -n "emitError(\|terminal('\|shutdown('" -- src`(逐一核對屬 `ERR_CODES`);`git grep -n "emit('error'" -- src` → 恰 2 處(兩端之 `emitError` 內).
- **測試**:`test/api-failure.test.mjs`、`test/api-diag.test.mjs`、`test/api-connection.test.mjs`.

## 〈值之往返〉

- **規則**:序列化依核心(wsemi `obj2u8arr`/`u8arr2obj`):`0`、`false`、`''`、`null`、`{}`、`[]`、`Uint8Array` 原樣;`undefined` 之鍵消失、頂層 `undefined` 回 `undefined`;`NaN`、`±Infinity` 為 `null`;`-0` 為 `0`;`Date` 為 ISO 字串;`Error` 為 `'Error: 訊息'`;`BigInt` 與循環為 `'invalid input: must be serializable'`(輸出端 `'invalid output: …'`).轉接層不另作轉換.
- **測試**:`test/api-falsy.test.mjs`、`test/api-large.test.mjs`(特殊字元、代理對跨片).

## 〈上限與資源〉

- **規則**:單一 ws 框上限 `chunkBytes + 128`(〈線上格式〉);`maxMessageBytes`、`maxPendingPerConn`、`maxPendingBytesPerConn`、`maxPendingBytesTotal`、`maxInflightPerConn`、`window`、`ackTimeoutMs`、`partialTtlMs` 之預設與範圍依核心(與 `w-conver-socketio` 相同);1.x 之 `maxPending`、`maxPayload` 已移除(給了值即同步拋錯,訊息同 `readSessionOpt` 對已移除鍵之寫法:`invalid opt.<鍵>: removed, use opt.<新鍵>`).兩端 hello 之 `chunkBytes` 取較小者(核心).未完成握手之連線以 `ackTimeoutMs` 為限(核心 `hello-timeout`);`stop()` 以 `STOP_DRAIN_MS`(2 秒)為排乾上限.
- **盤點**:`git grep -n "MAX_FRAME_EXTRA\|STOP_DRAIN_MS\|CLOSE_GRACE_MS\|maxPayload" -- src`.
- **測試**:`test/api-large.test.mjs`、`test/api-protocol-malformed.test.mjs`「超過maxPayload」、`test/unit-opt.test.mjs`(預設值、已移除之鍵).

## 〈遠端輸入〉

- **規則**:對端送出之任何位元組序列不得使行程結束(伺服端每條連線之 `ws.on('error')` 先於一切處理;`connection` 回呼整體包 `try/catch`,非預期之例外中斷該連線;所有 `ws.send`/`close`/`terminate` 呼叫拋錯不外洩;`message` 處理整體包 `try/catch`);不得跨連線拼接(每個連線一個核心 `h`/組裝器,轉接層無共用之組裝狀態);不得寫入原型(`id` 取自核心驗證後之值;`ackId` 以 `Map` 為表).連線層錯誤不外洩原文:`ws-error` trace 與診斷只帶 `safeCode`(大寫英數底線短字串或 `'unknown'`).
- **盤點**:`git grep -n "ws.on('error'" -- src`(須先於 `ws.on('message'`);`git grep -n "safeCode" -- src`.
- **測試**:`test/api-protocol-malformed.test.mjs`(伺服器於子行程:未遮罩框、超長框、保留位元、非法 opcode、TCP RST 皆行程不結束、離開碼 0、他連線 `execute` 可用;`EADDRINUSE`;`__proto__` 等 `id`;跨連線拼接).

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
- **握手期限**(補正 3):由轉接層自**建立 WebSocket 起**計時(`ackTimeoutMs`),涵蓋升級與 hello,早於核心之期限(核心自 `onConnect` 起算);屆至:trace `connect-timeout`、診斷 `handshake timeout`(warn)、`failAttempt`(結束該連線、丟棄其後事件、`cs.onDisconnect`、依退避重連).取權杖之耗時不計入.
- **瀏覽器分支**:`w-websocket-client` 於 `window.document` 存在時用 `getGlobal().WebSocket`(原生),`binaryType='arraybuffer'`;`wsOptions`(`maxPayload`、`perMessageDeflate`)只 Node.js 端有作用;瀏覽器無 `terminate()` 者改 `close()`.原生 `WebSocket` 之 `close` 事件只帶碼,故用戶端以碼對照原因(〈關閉碼〉).未經 `w-websocket-client` 之缺口:無(`isBinary`、關閉碼、`binaryType` 皆由其現行介面取得).
- **盤點**:`git grep -nE "\brd(\(|\.[a-zA-Z]+\()|getOptReader\(" -- src`;`git grep -n "new WSC\|WSC(" -- src`.
- **測試**:`test/unit-opt.test.mjs`、`test/api-connection.test.mjs`「重連之退避」、`test/api-wiring.test.mjs`「握手期限由轉接層自建立WebSocket起算(補正3)」、`test/api-browser-path.test.mjs`.

## 〈觀察事件〉

- **規則**:`opt.onTrace` 收單一事件物件(凍結,`{ type, ... }`,wsemi `getTrace` 之形狀,不含資料值);核心之事件見核心 README;轉接層自有:伺服端 `heartbeat-tick`(`count`)、`heartbeat-timeout`、`ws-error`(`code`)、`stop-drain-timeout`(`count`);用戶端 `connect-timeout`、`heartbeat-timeout`、`reconnect-schedule`(`delay`、`attempt`)、`ws-error`(`code`).`onTrace`/`funLog` 拋錯或 reject 不影響運作.
- **測試**:`test/api-diag.test.mjs`「觀察事件(onTrace)」「診斷輸出(funLog)」「正常工作階段不輸出至console」「轉接層自身之error之診斷輸出」(`error` 事件與診斷輸出同發;未給 `funLog` 者走 `console.error`).

## 〈建置〉(T9)

- **規則**:`toolg/gDistRollup.mjs` 以 `src/W*.mjs` 各為一個建置入口,每個入口之匯出只用一種形式(`umd` 之入口同時有 default 與具名匯出即建置失敗,且 `module.exports` 變成物件而非建構子).兩個建構子入口只有 `default` 匯出.`w-conver-core`、`w-websocket-client`、`wsemi` 由 rollup 打包進 UMD;`external`/`globals` 為 `ws`、`http`(伺服端,Node 內建與傳輸之依賴;`http` 為本次新增,原 1.x 無);瀏覽器版用戶端不載入 `http`/`ws`(`w-websocket-client` 以環境判定走原生 `WebSocket`).`dist/` 於發布時自動產製,本地以 `node toolg/gDistRollup.mjs` 重建供測試.
- **盤點**:`git grep -n "^export" -- src/WConverwsServer.mjs src/WConverwsClient.mjs`;`git grep -n "external\|globals" -- toolg/gDistRollup.mjs`.
- **測試**:`test/unit-entry.test.mjs`、`test/api-dist.test.mjs`(載入 `dist` 之 UMD 並往返);建置到暫存夾後伺服端與瀏覽器端 UMD 各往返一次(見 state.md 之驗證紀錄).

## 〈1.x 案之對照〉(已刪除之 1.x 測試 → 新協定下之案)

| 1.x 測試(已刪) | 性質 | 新協定下之案 |
|---|---|---|
| `unit-mergeSplitData` R1(標頭)、R2(範圍)、R3(序)、R4(`pkn` 變更)、R7(合併後須為物件) | 字串分包之格式檢查 | 由核心之組裝器與信封驗證涵蓋(核心 `unit-assembler`、`unit-malicious`);轉接層側:`unit-frame`(框格式之每種錯)、`api-protocol-malformed`「協定2之畸形資料片」(以原始 ws 對端送畸形片,核心以 ack 拒收並計違規) |
| `unit-mergeSplitData` R5(上限)、R6(收滿合併) | 預算與合併 | 核心;`api-large`(片界 ±1、`maxMessageBytes` ±1) |
| `unit-mergeSplitData` R8(`pkid` 不影響原型) | 原型 | `api-protocol-malformed`「不跨連線、不跨實例拼接, 不影響原型」(`id` 為 `__proto__`/`constructor`/`toString`) |
| `unit-mergeSplitData` R9(不跨連線拼接) | 隔離 | 同上(兩條連線送同 `id`) |
| `unit-mergeSplitData` R10(`clear` 釋放)與隨機輸入不拋錯 | 清理與穩健 | 核心(`unit-assembler` 之清理與模糊輸入);轉接層:`api-protocol-malformed`「敵意之ws框」、`unit-frame`「未知種類與隨機位元組」 |
| `unit-sendSplitData`(切片、無效 `strSplitLength`、序列化失敗) | 送端切片 | 核心(`splitBytes`、序列化);`unit-opt`(`strSplitLength` 已移除而拋錯);`api-failure`(不可序列化) |
| `api-server-crash` 〈裁示1〉8 種惡意框、重複連線、TCP RST | 行程不結束 | `api-protocol-malformed`「敵意之ws框不使伺服器行程結束」(子行程,離開碼 0)、「用戶端收到敵意之ws框」 |
| `api-server-crash` 〈裁示2〉EADDRINUSE、`open` 時機、非整數 `port` | 啟動錯誤 | `api-protocol-malformed`「伺服器啟動錯誤」、`api-lifecycle`「監聽」(`ready` 布林、`error('listen failed')`)、`unit-opt`(`port` 無效即同步拋錯) |
| `api-server-protocol` 違規列、上限列、`maxPayload` 夾制 | 接收端防護 | `api-protocol-malformed`、`api-large`、`unit-opt`(`maxPayload` 已移除) |
| `api-server-protocol` 〈裁示5〉(斷線後 `triggerBroadcast` 監聽數不增) | 連線清單 | `api-connection`「伺服端: 連線清單與用戶端離線」、`api-lifecycle`(30 次連線週期後無殘留);`harness.createTracker` 之監聽數與計時器回基準 |
| `api-client` 假值輸出(`0/false/''/null/undefined`) | 值之往返 | `api-falsy` |
| `api-client`/`api-server-protocol` 監聽者隔離(`listener error`) | 隔離 | `api-wiring`「事件介面(T5)」、`api-failure`(監聽者失敗) |
| `api-client` 〈裁示4〉debug 通報、無效選項改預設 | opt | `unit-opt` |
| 新舊版互通工具 `test/tools/interop.mjs` | 互通 | **不適用**(協定 2 與 1.x 不互通);改為一次性實測(兩端不崩潰、錯誤明確、退避生效),結果見交付報告,不入測試 |

## 破壞性變更紀錄

- 2026-12-15:協定 2(與 1.x 不互通):二進位框＋ack;協定與會期核心改用 `w-conver-core`;`host` 預設 `127.0.0.1`;`token`(網址)→ `getToken`(hello 之 `authorization`);`strSplitLength`、`maxPending`、`maxPayload` 移除並於建構時同步拋錯;事件與方法之新對應見 README〈Breaking changes〉〈Upgrade Notes〉.
- 2026-12-28(晚於 1.0.129;線上格式不變):連線目標(`url`、`port`、`host`)與 `opt` 本身給了而無效者由取預設改為同步拋錯;其餘改動逐項見 README〈Breaking changes〉.
