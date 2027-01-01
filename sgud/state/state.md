# w-conver-ws 狀態

> 現況(2027-01-02,`package.json` 版本 1.0.132;連不上之通知與連線數上限晚於 1.0.132):「ws 轉接層＋共用核心 `w-conver-core`」,協定 2,與 1.x 不互通.`src` 匯入核心之 `SESSION_OPT_KEYS`,並使用其 `cs.onConnectFail`、`ss.admitConn` 與 `cs.onHello` 之回傳值,故所需核心為晚於 1.0.17 之版本(以 1.0.17 執行時,伺服端拒絕全部新連線,用戶端不會通過握手).藍圖見 `sgud/rule/rulebook.md`(〈核心與傳輸之界線〉、T1～T9;1.x 之 S1～S8、R1～R10 已移除,新協定下之對照見該檔〈1.x 案之對照〉).同形之範例為 `w-conver-socketio`.

## 現況

| 功能 | 狀態 | 規則 | 測試 |
|---|---|---|---|
| 核心(封套、分片、組裝、預算、握手、請求與回覆、推送、取消、逾時、資源上限、違規處置、監聽者隔離、診斷遮罩、序列化) | 由 `w-conver-core` 負責(本套件不提供轉出;`src/mergeSplitData.mjs`、`src/sendSplitData.mjs`、`src/genEeEmit.mjs` 已刪) | 核心 R-CR-xx | 核心之 `test/`;本套件以 `api-*` 與 `api-wiring` 經真實 ws 驗接線 |
| 線上格式(三種二進位框:資料片、ack、控制框;兩端共用 `src/frame.mjs`) | 完成 | 〈線上格式〉 | `test/unit-frame.test.mjs`(手算之位元組向量)、`api-large`、`api-ack` |
| 關閉碼表(1000、4001、4002、4003、4004,表外固定 4000)與用戶端之處置 | 完成 | 〈關閉碼〉 | `test/unit-frame.test.mjs`、`test/api-connection.test.mjs`(矩陣每一列) |
| 轉接層:伺服端(自建 `http` 伺服器＋`ws` 升級、426、`ss.attach`、框 → 核心入口、`conn.sendChunk/sendControl/close/terminate`、心跳、`stop`〔返回之前會期即已停止,其後不再發事件〕) | 完成 | T1、T2、T7 | `test/api-wiring`、`api-lifecycle`、`api-connection`、`api-auth` |
| 轉接層:用戶端(`getToken` → WebSocket、握手期限、hello、框 → 核心入口、重連與退避、心跳偵測、關閉碼處置、`close`;已發生之終止原因先定案再通知,通知內 `close()` 不改寫) | 完成 | T1、T2、T4、T7、T8 | `test/api-wiring`、`api-connection`、`api-failure`、`api-large`、`api-browser-path` |
| 框守門(不合格之框 → 核心 `onViolation`,不自己計數;ws 層框錯誤伺服端發一次 `error('protocol error')`) | 完成 | T3 | `test/api-wiring`(T3)、`api-protocol-malformed` |
| 中斷情形(伺服器停止、網路中斷、不會重連、握手被拒、協定錯誤/版本不合、`close`)之落定值與是否重連 | 完成 | T4 | `test/api-connection.test.mjs`、`api-wiring` |
| 事件介面(`Evem`) | 完成 | T5 | `test/api-wiring.test.mjs`(T5)、`api-failure` |
| 詞彙(reject 值、`error`、`connClose` 取核心 `ERR_CODES`);每一則 `error` 之前皆有同一字串之診斷輸出 | 完成 | 〈失敗通道〉 | `test/api-failure`、`api-diag`、`api-connection` |
| 身分:`getToken`(握手＋每請求)、`verifyConn`(握手＋每請求);權杖在 hello 之 `authorization`,不放網址;hello 框逾 16384 位元組者同 `getToken` 失敗;`verifyConn` 每次收到 `query`、`headers` 之淺複本 | 完成 | 〈身分驗證責任〉;核心 R-CR-09、R-CR-10 | `test/api-auth.test.mjs` |
| 推送(`pushAll`、`pushTo`、用戶端 `push`、`stop()` 後同一同步堆疊內之推送被拒) | 完成 | 〈推送〉 | `test/api-push.test.mjs` |
| 連不上之通知(每次失敗發 `connect-failed`,每段期間發一次 `error('can not connect')`;判定在核心) | 完成 | 〈用戶端傳輸〉;核心 R-CR-26 | `test/api-connect-fail`、`api-browser-path` |
| 同時連線數上限(`maxConns`,預設 10000;達上限回 503,發 `conn-refused` 與每段一次之 `error('server busy')`;判定在核心) | 完成 | 〈上限與資源〉;核心 R-CR-27 | `test/api-max-conns` |
| 上限與資源(單框 `chunkBytes + 128`、`maxMessageBytes`、名額、視窗、不協商壓縮) | 完成 | 〈上限與資源〉 | `test/api-large`、`api-protocol-malformed`、`unit-opt` |
| 對端敵意輸入不使行程結束、不跨連線拼接、不寫入原型 | 完成 | 〈遠端輸入〉 | `test/api-protocol-malformed.test.mjs` |
| 心跳(伺服端 ws ping＋控制框 ping,連續兩個完整間隔無來訊即中斷;對端之 ws ping 亦為來訊;用戶端依 hello 之 `heartbeatMs`〔未帶或 0 不偵測;給了而非 0 或 1000～600000 者計違規〕自建立計時器起算偵測) | 完成 | 〈生命週期〉 | `test/api-connection`、`api-browser-path`、`api-wiring` |
| 故障隔離(核心入口或傳輸物件非預期拋錯:不使行程結束、不跳過收尾、`stop()`/`close()` 仍 resolve) | 完成 | 〈故障隔離〉 | `test/api-fault.test.mjs` |
| 重連退避(`reconnection*`)、握手期限(自建立 WebSocket 起算)、舊連線遲到事件丟棄 | 完成 | 〈用戶端傳輸〉、T1 | `test/api-connection`、`api-wiring` |
| 瀏覽器分支(`w-websocket-client` 原生 `WebSocket`、`binaryType='arraybuffer'`) | 完成(以 Node 內建 `WebSocket` 於子行程驗,未開真瀏覽器) | 〈用戶端傳輸〉 | `test/api-browser-path.test.mjs` |
| opt 讀取(`readSessionOpt` 後讀傳輸專屬鍵;`strSplitLength`、`token`、`maxPending`、`maxPayload` 已移除而同步拋錯〔讀取拋錯者同給了值〕;`url`、`host`、`port` 給了而無效即同步拋錯;`heartbeatMs`、`reconnectionAttempts` 收數字字串;`debug` 時未宣告之鍵警告一次) | 完成 | T8 | `test/unit-opt.test.mjs` |
| 建置入口匯出形式單一(Server／Client 只有 `default`);`dist/` 兩個 UMD 可載入並往返 | 完成;`toolg/gDistRollup.mjs` 之 `external`/`globals` 增 `http` | 〈進入檔〉、〈建置〉 | `test/unit-entry.test.mjs`、`test/api-dist.test.mjs` |
| README(定位、與 `w-conver-socketio` 之差別、API、身分驗證責任、失敗通道、重連與關閉碼、線上格式、上限與資源、值之往返、Breaking changes、Upgrade Notes〈1.x → 2 對照表〉)、JSDoc、`srv.mjs`/`scla.mjs`/`web.html` | 完成 | — | — |

測試:`test/` 20 個測試檔(`test/tools/` 為輔助),`npm test`(平行).

## 驗證紀錄(2027-01-02,修正輪 cv2097,晚於 1.0.132)

- 全套 `npm test`:528 passing、0 failing(w-conver-core 1.0.18).
- 連不上之通知、同時連線數上限:新增 `test/api-connect-fail.test.mjs`(23 案)、`test/api-max-conns.test.mjs`(6 案)、`test/tools/badServer.mjs`;新測試配改前之 `src`:30 案轉紅.
- 機械變異(改動行):207 項,首輪殺 155;存活 52 項中 26 項補案後轉被殺,26 項為等價(多為連線紀錄各欄之初值,改動行整行計入).
- 新舊互通:用戶端與伺服端新舊共四種組合(小訊息、2.5 MB 上行與 3 MB 回覆、拒絕、推送、廣播、取消、驗證不過、關閉),輸出逐項相同.
- 閒置連線之記憶體(500 與 2000 條相減,已握手而無呼叫):每條之 JS 堆積約 7 KB、行程常駐記憶體約 20 KB.
- 下游以本版跑其測試:兩個自有套件,其一 125 passing、0 failing(內嵌之用戶端以本版重建);另一 791 passing、1 failing(該套件轉交傳輸選項之清單尚無 `maxConns`,須由其加入;其餘皆過).

## 驗證紀錄(2026-12-29,修正輪 cw1735)

- 全套 `npm test`:490 passing、0 failing(2026-12-31,以已安裝之 `w-conver-core` 1.0.16、`w-websocket-client` 1.0.125 執行).
- 本輪之案對改前之 `src`:74 案轉紅;每一項修正單獨改回(本套件 27 項、核心 7 項)皆至少一案轉紅.
- 機械變異(改動行,本套件 152 項):首輪殺 148;1 項補案後轉被殺,3 項為等價.
- 選項解析之新舊對拍:412 組相同,10 組為刻意修正(連線目標無效即拋錯、數字字串、`opt` 不是一般物件).
- 新舊互通(真實 WebSocket):四種組合各 58 筆紀錄全同,兩端 hello 位元組相同.
- 已發布之 1.0.129 裝到新核心時,以其自己之測試驗:400 passing、0 failing(以核心 1.0.13 重驗其中不需真瀏覽器與產物者:392 passing、0 failing);w-runq-ws 1.0.132 配本版:431 passing、0 failing.
- 於複本試建 `dist` 成功且無警告,外部依賴不變(`http`、`ws`);以該產物跑 `api-dist` 通過;jsdoc 產製無錯誤.
- 下游 `w-runq-ws`、`w-conver-ws-client-webworker` 未以新版跑(採用時之配合見回饋 #22).

## 驗證紀錄(2026-12-15)

- 外審(`sol`,`gpt-6.2-sol` high,唯讀,中性化之審查副本):提出 22 條,屬實並已處置者見下列;不採納者(監聽者於 `error` 內 `close()` 之終態、ws 層超長框 1009 不進核心、1.x 伺服端 `token`)與須他套件配合者(核心之 `getAuthorization` 失敗通知先後、版號)列於回饋與交付報告〈需裁示〉.
  - 已修(`src/`):`terminate` 之重連與終止延至微任務(核心先完成本次斷線)、`reconnect-schedule` 之計時器先於觀察事件登記、用戶端心跳自建立計時器起算、hello 之 `heartbeatMs` 無效計一次違規、4001 且不會重連者依補正 7 終止、`stop()` 排乾含後到之連線、`decodeFrame` 拒收空碼或非 ASCII 之拒收 ack、`encodeAck` 非 ASCII 改固定詞彙、`encodeControl` 驗形狀、用戶端 `url` 含 `#` 者於 opt 處擋下(現為建構時拋錯).
  - 已補測試/文件/示範:見 `test/api-connection`(ack 逾時兩案、4001 不重連、`close()` 於觀察回調內、心跳 8 案)、`test/api-lifecycle`(同一 Promise、排乾含後到者、升級進行中 `close()`)、`unit-frame`、`unit-opt`;README、JSDoc、`scla.mjs`、`web.html`.
- 一次性互通實測(`w-conver-ws@1.0.117` ↔ 本版,迴環):兩端不崩潰、錯誤明確、退避生效;見交付報告.
- `dist/` 兩個 UMD 以 CJS 載入、Node 端與假瀏覽器分支(原生 `WebSocket`)各完成往返;`srv.mjs`＋`scla.mjs` 實跑;`web.html` 內嵌腳本以 Node 模擬驗(未開真瀏覽器).
- 機械變異(`mutcheck`,2026-12-16,改動行 1675 個取樣 36):首輪殺 20、存活 16;補 8 案、改寫 1 案(`unit-opt` 警告逐字〔改寫〕、`unit-frame` ASCII 界線、`api-diag` 終止之診斷輸出兩案、`api-connection` 送出失敗、核心主動關閉之記帳、第 3 次違規三案、`api-lifecycle` `stop()` 等監聽與等關閉兩案)後重跑 10 項皆殺;其餘 6 項(`isWsUrl` 之 `#` 界線、`sendFrame` 之守門 `throw`、`onMessage` 外層 `catch`、`onHello` 之旗標組合、`hbOk` 之 `>= 1000`、`decodeFrame` 之 `n < 6`)為等價,證據(對拍、哨兵)見交付報告 §7.

## 驗證紀錄(2026-12-16,外審後修正)

- 外審所列 8 條逐條讀碼確認:6 條屬實而修(伺服端連線關閉監聽先掛、`stop()` 分步捕捉、`http` 請求捕捉、核心呼叫之總捕捉、伺服端接 ws `ping`、README 四處文件),`heartbeatMs` 缺省以程式為準改文件,同時連線數上限不改程式(見〈已知限制〉).
- 機械變異(`mutcheck`,本輪改動行 167 個):首輪伺服端 101 個殺 58、存活 18、逾時 25,用戶端 66 個殺 57、存活 9;補案後伺服端殺 96、用戶端殺 59,其餘 12 個皆等價(探測、哨兵證據見交付報告).

## 對外介面(協定 2,與 `w-conver-socketio` 同名同義者逐一相同)

- `WConverwsServer(opt)`:`port`(預設 8080,0 為系統配發,實際埠經 `funLog('listening', { port, host })`)、`host`(預設 `'127.0.0.1'`)、`heartbeatMs`、`verifyConn`、`chunkBytes`、`maxMessageBytes`、`maxPendingPerConn`、`maxPendingBytesPerConn`、`maxPendingBytesTotal`、`maxInflightPerConn`、`maxConns`、`window`、`ackTimeoutMs`、`partialTtlMs`、`onTrace`、`funLog`、`logDetail`、`debug`;成員 `ready`、`stop()`、`pushAll()`、`pushTo()`;事件 `execute`、`clientPush`、`connChange`、`error`.
- `WConverwsClient(opt)`:`url`(預設 `ws://localhost:8080`)、`getToken`、`tokenType`、`reconnection`、`reconnectionAttempts`、`reconnectionDelay`、`reconnectionDelayMax`、`randomizationFactor`、`chunkBytes`、`maxMessageBytes`、`maxPendingPerConn`、`maxPendingBytesPerConn`、`window`、`ackTimeoutMs`、`partialTtlMs`、`timeout`、`onTrace`、`funLog`、`logDetail`、`debug`;成員 `execute()`、`push()`、`close()`;事件 `connOpen`、`connClose`、`connReconnect`、`serverPush`、`error`.
- 核心:`w-conver-core/src/WConvercr.mjs`(本套件不提供轉出).

## 已知限制與待辦

- 與 1.x 不互通(1.x 用戶端連本版伺服器:文字框計違規,3 次後以 4003 關閉;1.x 用戶端不認關閉碼,以其固定 1 秒間隔重連,其 `execute` 不落定;本版用戶端連 1.x 伺服器:1.x 伺服器回 `'invalid packet'` 並關閉,本版用戶端 `connClose('disconnected')` 後依退避重連,`execute` 逾時 reject).
- 伺服器停止(4001)而用戶端不會再重連(`reconnection:false`、次數耗盡)時,依補正 7 之字面為終止:核心之 `error('disconnected by server')` 之後轉接層再發一次 `error('disconnected')` 並永久關閉(主控裁定維持).
- 用戶端 `wo.close()` 用 `cs.close()`(`'closed'`、關閉碼 1000),與 `w-conver-socketio` 之 `shutdown('disconnected')` 不同(傳輸專屬之關閉碼語意,主控裁定維持).
- ws 層框錯誤(`WS_ERR_*`)兩端不對稱:伺服端發一次 `error('protocol error')`,用戶端依退避重連而不發 `error`(主控裁定維持;README〈重連與關閉碼〉已寫明).
- 關閉碼 4000(表外原因)於現行核心不可由線上觀察,以單元測試釘住.
- 伺服器 `stop()` 時尚在握手(排隊)之用戶端不知停止,持續重試至自身逾時.
- 單一片 ack 逾時時核心以 `terminate` 中斷整條連線(同連線其他在途呼叫 `'disconnected'`,用戶端重連).
- 伺服器 `maxInflightPerConn` 之請求名額計至回覆獲對端 ack 才釋放.
- 同時連線數上限(`maxConns`)為單一實例之合計,不分來源(README〈限制〉已寫明).
- 瀏覽器端無法於接收時限制單框大小(原生 `WebSocket` 先緩衝整框).
- 瀏覽器分支未以真瀏覽器驗(以 Node 內建 `WebSocket` 模擬);不檢查升級請求之 `Origin`.
- 無 `address()` 之公開方法(實際埠經 `funLog('listening', …)` 取得,與 `w-conver-socketio` 同).
- `docs/` 內為舊產物(隨發布流程重產,本輪未動).
