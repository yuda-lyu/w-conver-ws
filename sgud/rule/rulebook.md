# 規則帳本

本檔為套件設計與開發階段之規則帳本(藍圖),為要求程式碼須長成什麼樣,或由規格產出之測試(項目/說明/流程)有哪些,包含軸、單一擁有者、已知限制、破壞性變更紀錄,以及對應是哪些測試檔案或指令等,由agent自行編列、擴充與維護.當前已做到哪些記於`sgud/state/state.md`.過長時依類型拆為`rulebook_<類型>.md`,本檔只留索引.

> 建立:2026-12-15(協定 2 改版).本套件為「ws 轉接層」:協定與會期核心一律用共用套件 `w-conver-core`(下稱「核心」;其規則帳本為 `node_modules/w-conver-core/sgud/rule/rulebook.md`,條目編號 `R-CR-nn`),本檔只留轉接層之規則;1.x 之舊規則(S1～S8、R1～R10)隨 1.x 之字串分包協定一併移除,其中新協定下仍適用之性質之對照見〈1.x 案之對照〉.同形之範例為 `w-conver-socketio`(socket.io 轉接層),兩者之界線表、T 系列與介面逐項對齊.盤點指令一律於套件根執行(`git grep` 之範圍天然與 `.gitignore` 一致);行號隨改動漂移,以函數名與盤點指令重查為準.

## 分冊索引

2026-12-30 起依類型分冊(只搬移,條號、節號、標題與內容不變).他處所引之「rulebook.md 之某條」依下表找到所在之檔.新增時編號續用、寫入所屬分冊,並更新本表.

| 檔 | 內容 | 條號或節 |
|---|---|---|
| `rulebook.md`(本檔) | 總說明、界線與單一來源、進入檔、線上格式、關閉碼、身分驗證責任、值之往返、上限與資源、遠端輸入、建置(T9)、1.x 案之對照、破壞性變更紀錄 | 〈目錄〉、〈核心與傳輸之界線〉、〈進入檔〉、〈線上格式〉、〈關閉碼〉、〈身分驗證責任〉、〈值之往返〉、〈上限與資源〉、〈遠端輸入〉、〈建置〉、〈1.x 案之對照〉、〈破壞性變更紀錄〉 |
| `rulebook_adapter.md` | 傳輸事件 → 核心入口、核心 → 傳輸函數、框守門與違規計數、四種中斷情形之落定值、事件介面、失敗通道(T6)、故障隔離、推送、生命週期(`ready`、`stop()`、`close()`、心跳;T7)、用戶端傳輸(重連退避、握手期限、`opt` 讀取;T8)、觀察事件 | T1～T8、〈失敗通道〉、〈故障隔離〉、〈推送〉、〈生命週期〉、〈用戶端傳輸〉、〈觀察事件〉 |

## 目錄

下表之 T1～T8、〈失敗通道〉、〈故障隔離〉、〈推送〉、〈生命週期〉、〈用戶端傳輸〉、〈觀察事件〉在 `rulebook_adapter.md`,其餘在本檔.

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
| 連不上之通知:次數、期間、只通知一次、`connect-failed` 與 `error('can not connect')` | **核心**(`cs.onConnectFail`,R-CR-26) | 轉接層只於每次建立傳輸失敗時呼叫一次並交出 HTTP 狀態碼與原錯誤(〈用戶端傳輸〉);不自行計次、不自行發該 `error` |
| 同時連線數上限:判定、`conn-refused` 與 `error('server busy')` | **核心**(`maxConns`、`ss.admitConn`,R-CR-27) | 轉接層計數(`recs.size`)並於升級前以 503 拒絕(〈上限與資源〉) |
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
- **wsemi 之取捨**:控制框之判定用 `isPlainObj` 與 `isstr`(25 輪之中位數,整個編碼與解碼之耗時比為 0.95～1.10 倍,未逾一成;對端送來者由 JSON 解出,判定結果不變).`isU32` 與 `latin1` 維持自寫:每片執行數次,改用 `chkValue`(N3)、`u8arr2bs` 者小片之編碼慢 1.6～4.7 倍、解碼慢約 1.3 倍.`unref`、`safeCode` 為兩端共用之傳輸小工具,只此一份;`safeCode` 對讀取拋錯者回 `'unknown'`(診斷不得因錯誤物件而拋錯).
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

## 〈身分驗證責任〉

- **規則**:`verifyConn` 之判定、遮罩與嚴格 `true` 皆在核心(R-CR-09、R-CR-10).轉接層只做:①用戶端於每次(重)連線前 `cs.getAuthorization()`,以 hello 控制框之 `authorization`(`${tokenType} ${token}`)送出,**不放網址、不放標頭**;②伺服端以升級請求之 `query`、`headers`、`address` 組入 `conn`(`verifyConn` 可取得 `origin` 等標頭);③`verifyConn` 拒絕 → 核心以 4002 關閉,用戶端永久關閉;④權杖使 hello 訊框逾控制訊框上限(`MAX_CONTROL_BYTES`,16384 位元組;伺服端之 `decodeFrame` 對超長者只計違規而無從讀取)者,於建立 WebSocket 之前即以與 `getToken` 失敗相同之方式處置:`terminal('getToken failed')`(`error` 一次、永久關閉、全部呼叫以該詞落定),診斷之 `safe` 為 `{ code:'message too large', count:<位元組數> }`、細節寫明長度與上限,不含權杖.交給 `verifyConn` 之 `query`、`headers` 每次為複本(核心 R-CR-10).**不檢查 `Origin`**(瀏覽器之跨站連線與其他連線同樣只以 `verifyConn` 判定).未給 `verifyConn` 者全部放行,README 與 JSDoc 明寫.
- **盤點**:`git grep -n "authorization\|getAuthorization" -- src`.
- **測試**:`test/api-auth.test.mjs`(握手之放行判定:嚴格等於 `true`;每則請求之驗證;交給 `verifyConn` 之查詢與標頭;憑證之傳遞:權杖不在網址或標頭;權杖過長:上限 ±1 位元組、非 ASCII、重連時才過長;握手期限).

## 〈值之往返〉

- **規則**:序列化依核心(wsemi `obj2u8arr`/`u8arr2obj`):`0`、`false`、`''`、`null`、`{}`、`[]`、`Uint8Array` 原樣;`undefined` 之鍵消失、頂層 `undefined` 回 `undefined`;`NaN`、`±Infinity` 為 `null`;`-0` 為 `0`;`Date` 為 ISO 字串;`Error` 為 `'Error: 訊息'`;`BigInt` 與循環為 `'invalid input: must be serializable'`(輸出端 `'invalid output: …'`).轉接層不另作轉換.
- **測試**:`test/api-falsy.test.mjs`、`test/api-large.test.mjs`(特殊字元、代理對跨片).

## 〈上限與資源〉

- **規則**:單一 ws 框上限 `chunkBytes + 128`(〈線上格式〉);`maxMessageBytes`、`maxPendingPerConn`、`maxPendingBytesPerConn`、`maxPendingBytesTotal`、`maxInflightPerConn`、`window`、`ackTimeoutMs`、`partialTtlMs` 之預設與範圍依核心(與 `w-conver-socketio` 相同);1.x 之 `maxPending`、`maxPayload` 已移除(給了值即同步拋錯,訊息同 `readSessionOpt` 對已移除鍵之寫法:`invalid opt.<鍵>: removed, use opt.<新鍵>`).兩端 hello 之 `chunkBytes` 取較小者(核心).未完成握手之連線以 `ackTimeoutMs` 為限(核心 `hello-timeout`);**同時連線數** `maxConns`(預設 10000,核心讀取與判定)於 `ws` 之 `verifyClient` 內以 `ss.admitConn(recs.size)` 判,`false` 者回 503:該處至連線登記於 `recs` 為同一個同步流程,故不會超收;`recs` 含尚未通過握手者,連線結束即刪除;停止中者照常升級而由 `onConnection` 以 4001 關閉;核心非預期拋錯者視為拒絕.閒置連線之記憶體(2027-01-02 量測,500 與 2000 條相減,已握手而無呼叫):每條之 JS 堆積約 7 KB、行程常駐記憶體約 20 KB,預設上限 10000 條約 200 MB;`stop()` 以 `STOP_DRAIN_MS`(2 秒)為排乾上限.
- **盤點**:`git grep -n "MAX_FRAME_EXTRA\|STOP_DRAIN_MS\|CLOSE_GRACE_MS\|maxPayload\|admitConn" -- src`.
- **測試**:`test/api-large.test.mjs`、`test/api-protocol-malformed.test.mjs`「超過maxPayload」、`test/unit-opt.test.mjs`(預設值、已移除之鍵)、`test/api-max-conns.test.mjs`(上限 1 與 2 之進出、只連線不握手者占滿、名額釋出後自動連上、已連上者不受影響、通知之次數、停止中).

## 〈遠端輸入〉

- **規則**:對端送出之任何位元組序列不得使行程結束(伺服端每條連線之 `ws.on('error')` 先於一切處理;`connection` 回呼整體包 `try/catch`,非預期之例外中斷該連線;所有 `ws.send`/`close`/`terminate` 呼叫拋錯不外洩;`message` 處理整體包 `try/catch`);不得跨連線拼接(每個連線一個核心 `h`/組裝器,轉接層無共用之組裝狀態);不得寫入原型(`id` 取自核心驗證後之值;`ackId` 以 `Map` 為表).連線層錯誤不外洩原文:`ws-error` trace 與診斷只帶 `safeCode`(大寫英數底線短字串或 `'unknown'`).
- **盤點**:`git grep -n "ws.on('error'" -- src`(須先於 `ws.on('message'`);`git grep -n "safeCode" -- src`.
- **測試**:`test/api-protocol-malformed.test.mjs`(伺服器於子行程:未遮罩框、超長框、保留位元、非法 opcode、TCP RST 皆行程不結束、離開碼 0、他連線 `execute` 可用;`EADDRINUSE`;`__proto__` 等 `id`;跨連線拼接).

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
- 2027-01-02(晚於 1.0.132;線上格式不變):用戶端連不上而仍在重試時發 `error('can not connect')`;伺服端同時連線數上限預設 10000.
