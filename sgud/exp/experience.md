# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

> 2026-12-15 抽出:協定 2 改版(轉接層＋共用核心 `w-conver-core`)後,1.x 之字串分包合併器、`sendSplitData`、`genEeEmit` 皆已移除,其相關經驗(合併器每連線一份、累計上限、`pkn===1`、`maxPayload` 取整、二進位框 UTF-8、`join` 拋錯、`strSplitLength` 假值、選項兩層驗證、1.x 之機械變異等價判定、舊版互通工具)已原文抽出至 `experience_20261215.md`;其中仍適用者(ws 之 `'error'` 監聽先於一切、`close` 不立即結束、Windows 之測試寫法)改寫於下.

## 轉接層設計

- **轉接層只轉事件,不做判斷**: 凡需要「判斷對端送來之東西合不合格」之處(框格式除外)一律交核心(`onViolation`、`onChunk`、`onHello`);轉接層一旦自己計數或自己發 `error('protocol error')`,就與核心之違規計數分岔,關閉時機不一致.框格式之檢查(`decodeFrame` 回 `null`)只決定「是不是違規」,不決定「第幾次違規該關」.
- **ws 之 `'error'` 監聽須在連線建立之同一回合最先掛上**: ws 之 receiver 錯誤(未遮罩框、保留位元、非法 opcode、超長框)會先關閉連線再於該 `WebSocket` 上發出 `'error'`;沒有監聽器即成未捕捉例外,行程結束.`connection` 回呼整體再包一層 `try/catch`,使非預期之內部例外只中斷該連線.
- **`ws.close()` 不立即結束**: 要等對端回關閉框(最長 30 秒),期間 `message` 事件仍會到達.關閉中之連線須設旗標(`closing`)丟棄其後之來訊;對端不回應者以計時器(`CLOSE_GRACE_MS`)強制 `terminate()`,伺服器 `stop()` 另以 `STOP_DRAIN_MS` 為排乾上限.
- **`stop()` 同步停會期、拆除傳輸延至微任務**(2026-12-28 修正:原連核心之 `stopSessions` 也延至微任務,其間到達之驗證結果仍會公告連線或派發請求;此窗只有一個微任務寬,測試須逐一試「放行後第 0～4 個微任務才 `stop()`」才碰得到): `stopSessions` 非預期拋錯時會期仍在,故轉接層之 `stopping` 旗標另擋推送;`stopPm` 須先於任何通知(核心 `stopSessions` 之 `stop` trace)賦值,使通知期間再呼叫 `stop()` 得同一 Promise.
- **核心之 `conn.close(reason)` 只交原因詞彙**: 碼由轉接層以表換(`closeCodeOf`);表外之原因用固定碼 4000.用戶端以收到之碼反查原因(`reasonOfCode`),表外之碼(1006、1001、1009、1011、伺服端送來之 1000)一律視為傳輸異常而重連.
- **終態先於通知**: 永久關閉須先確立終態(`ended`、`terminalPending`)再通知監聽者;否則監聽者於通知內同步 `close()` 會把終態改寫為 `'closed'`.
- **舊連線之遲到事件**: 用戶端每次連線一個記帳物件(`att`),`endAtt` 設 `dead` 並清計時器與 ack 表;每個事件處理先查 `att.dead || att !== cur`.重連計時器與握手計時器各自在 `endAtt`/`clearRetry` 清除,否則留下孤兒計時器使行程不結束.
- **握手期限有兩層**: 轉接層自建立 WebSocket 起算(涵蓋升級),核心自 `onConnect` 起算;前者時長相同而起點較早,屆至即 `failAttempt`(暫時中斷、重連),使核心自己之逾時(永久關閉)不會先到.取權杖之耗時不計入.
- **瀏覽器分支**: `w-websocket-client` 以 `getEnv().isBrowser`(存在 `window.document`)判斷環境,再用 `getGlobal().WebSocket`;`getGlobal()` 於 `self` 有定義時回 `self`,否則回 `window`.在 Node 內模擬瀏覽器須同時設 `globalThis.window = { document: {} }` 與 `globalThis.self = globalThis`,否則取不到 `WebSocket`(現象為 `can not create websocket`).Node 內建 `WebSocket` 於 `binaryType='arraybuffer'` 時訊息為 `ArrayBuffer`(`toU8` 兼收 `Buffer`、`ArrayBuffer`、其他 TypedArray 與 `DataView`,其餘型別回 `null` 而計違規);原生 `close` 事件帶碼與原因字串,用戶端只用碼.
- **ws 層框錯誤兩端不對稱**: 伺服端發一次 `error('protocol error')`(每連線至多一次);用戶端視為傳輸異常而依退避重連,不發 `error`(框錯誤為傳輸層而非核心之協定違規,補正 4 之「核心計數」只涵蓋能解出框者;此為設計決定,已列報告〈需裁示〉).
- **核心之名額釋放時機**: `maxInflightPerConn` 之名額計至回覆之全部片段獲 ack 才釋放,故緊接於一則回覆之後之新請求可能得 `'too many pending'`;測試名額邊界時須有界重試(例:最多 500 次),不以固定等待.
- **核心之 ack 逾時中斷整條連線**: 已交給傳輸之位元組無從收回,核心以 `conn.terminate` 結束連線,在途呼叫之落定為該則 `'timeout'`、同連線他則 `'disconnected'`,用戶端自動重連.
- **權杖遮罩於核心**: 空字串或非字串之 token 組成 `'Bearer '`(`tokenType` 之後只有一個空白),不拒絕;`pm.reject` 之值與診斷內含權杖者由核心遮罩.
- **用戶端 `conn.terminate` 之後續動作須延至微任務**(外審發現): 核心之 `lostConn`(ack 逾時)於 `conn.terminate()` 返回後才在同一同步堆疊內完成本次斷線(落定在途、發 `connClose`);轉接層於 `terminate` 內同步排定重連或終止(`terminal`),會使 `connClose` 之原因被終態改寫、重連之排程先於本次斷線之收尾.以 `Promise.resolve().then(afterDisconnect)` 延後,並以「`connClose` 先於 `reconnect-schedule`/`error`」之案釘住.
- **登記計時器先於發觀察事件**: `afterDisconnect` 內先 `setTimeout` 登記重連計時器、再 `trace('reconnect-schedule')`;觀察回調內同步 `close()` 者(`clearRetry`)才清得到,否則 `close()` 後仍會重連一次.測試以 60 秒退避加「回調內同步 `close()`」並依賴 tracker 之殘留計時器檢查(不需等待).
- **心跳之起算點**: 用戶端 hello 已於啟動計時器之前收到,故計時器之 `seen` 初值為 `false`(不抵第一個間隔),完全靜默之連線約 2 個間隔(非 3 個)後中斷;伺服端以全連線共用之 `sweep` 掃描、連線建立相位不定,故為 2～3 個間隔.hello 之 `heartbeatMs` 為傳輸專屬鍵,須先驗(0 或 1000～600000 之整數,否則 `cs.onViolation()` 一次且不啟動偵測)——核心不認此鍵,不會幫轉接層驗.
- **`stop()` 之排乾用伺服器層集合追蹤**: 只對 `stop` 當下之快照等待,會漏掉「stop 開始後才升級完成」之連線(這些連線於 `onConnection` 之停止中分支以 4001 關閉,但不在 `recs`);改以 `draining` 集合(`trackDrain` 於兩處登記、`close` 事件移除)並於清空時喚醒,逾時 trace 之 `count` 取集合大小.測試以不回關閉框之原始對端撐住排乾期,再讓第二條連線於排乾期間升級,確定性地造出競態.
- **拒收 ack 之碼須為 1～255 個 ASCII 位元組**: `decodeFrame` 對空碼或含高位元組者回 `null`(違規),`encodeAck` 對含非 ASCII 字元之碼改用固定詞彙 `'protocol error'`(不逐字改成 `?`,以免對端收到不屬詞彙之字串);`encodeControl` 對不是「含字串 `t` 之一般物件」者拋 `invalid control`.
- **用戶端 `url` 含 `#` 者於建構時拋錯**: ws 規範之網址不得帶片段,`WebSocket` 建構子會拒;通過檢查而無法連線者會反覆重連,故於 opt 驗證處即擋(`new URL` 不拒片段).
- **連線目標給了而無效不得退回預設**(2026-12-29): `url`、`host`、`port` 取預設者,使用端看到之現象是連到(或聽在)另一個位址而沒有錯誤;改以 `rd.strict`、`rd.strictInt` 同步拋錯(不回顯值),未給者才取預設.其餘上限類選項維持「無效取預設並警告」.
- **「監聽者內 `close()` 不改寫原因」要在每一處通知之前記原因,不是在發 `error` 時才記**(2026-12-29): 傳輸中斷且不會再重連時,最先執行之使用端程式是 `connClose`、`onTrace` 或 `funLog`,早於 `error`;只在 `terminal()` 內記原因者,前面幾個通知內 `close()` 仍會改寫.做法為凡「連線已結束」之站點,先以 `markEnd()` 判斷會不會再重連並記下原因,再呼叫任何外部函數;會重連者不記(此時 `close()` 是使用端主動關閉,原因為 `'closed'`).站點以外部函數之呼叫處逐一列表,不以症狀找.
- **控制框之長度上限對不同之框意義不同**(2026-12-29): 含使用端資料之控制框只有用戶端 hello(權杖),其餘控制框之欄位長度固定.會逾上限者須在建立傳輸之前算出並判定,放到 `open` 之後才編碼,拋錯會被當成傳輸失敗而一直重連.
- **已移除之鍵以 `rd.status(k) !== 'absent'` 判定**: 以讀得之值判定者,讀取拋錯與未給同為 `undefined` 而被放行.

- **核心入口在傳輸事件回呼內一旦拋錯即為 `uncaughtException`**(2026-12-16 外審後修): ws 事件、計時器與 `http` 回呼內呼叫核心者逐站歸類(規則帳本〈故障隔離〉);`close()`/`stop()` 本體之裸呼叫會同步拋錯或使 Promise 拒絕,並跳過其後之收尾.單一最外層捕捉不夠:它只保住「不拋」,其後之步驟仍被跳過,故 `stop()` 逐步捕捉.
- **`ws.on('close')` 要先於任何可能拋錯之工作註冊**: 原本註冊在 `recs.set` 與 `attach` 之後,其間拋錯時由 `connection` 之捕捉中斷連線,但沒有監聽者清連線表與通知核心(核心之握手期限亦留著).
- **ws 之 `'ping'` 與 `'pong'` 是兩個事件**: 只接 `'pong'` 時,只送 ping、不回 pong 之對端會被心跳誤判逾時.

- **一次連不上只通報一次,取在「該次傳輸結束」之唯一出口**(2027-01-02): `ws` 對同一次失敗先後發 `error`(帶原因)與 `close`(無原因),逾時與建構拋錯又各走別的路徑;把狀態碼與原錯誤記在該次之記帳物件(`att.status`、`att.err`),於 `afterDisconnect(att)` 一處通報,不在 `error` 事件內通報.是否通過握手取核心 `onHello` 之回傳,不自行推斷(版本不合之 hello 亦會到達).
- **連線數上限判在 `verifyClient`,不在 `connection`**(2027-01-02): 後者之時已完成升級,拒絕只能以關閉碼表達;前者可回 HTTP 狀態碼,且 `ws` 自該回呼至發出 `connection` 為同步,以現有連線表之大小判定即不會超收.停止中者須放行,否則用戶端得到的是「暫時失敗」而非伺服器停止.
- **每片執行之判定式,換成共用函數前先量**(2027-01-02): 整片之編碼與解碼各以小片、大片量 25 輪取中位數;控制框之判定換掉後差距在一成內而採用,`isU32` 與逐位元組轉字串換掉後小片慢 1.6～4.7 倍而維持自寫.只量判定式本身者看不出占整體之比例.

## 測試寫法

- **子行程之輔助只轉出固定幾種事件者,新增事件後要一起加**(2027-01-02): `test/tools/browserChild.mjs` 以清單轉出觀察事件,新增之 `connect-failed` 未列入時,等待它之案以逾時失敗,看起來像是產品沒有發出.

- 診斷呼叫(`diag(label, safe, getDetail, level)`)只斷言標籤抓不到「細節丟失」與「通道寫錯」:細節以 `funLog` 第 3 引數(含拋錯訊息)釘住,`level` 只在無 `funLog` 時看得到(`console.error`);無 `funLog` 時取不到系統配發之埠(`listening` 只經 `funLog`),該案改用 `getFreePort`.
- 「清除計時器」「中斷殘餘連線」之行為須在呼叫完成的當下斷言(`timersFrom`、對端 socket 之 `close`),harness 之收尾檢查會等 3 秒,2 秒級之殘留計時器不會被抓到.
- `mutcheck` 之單一變異逾時小於檔內 `this.timeout` 時,懸置型變異全記 `timeout`;以 `--rerun … --bail --timeout-min 150` 轉為被殺或存活再判.
- **變異檢查所選之測試檔,先以改動行之識別字搜出對應之案再定**(2027-01-02): 首輪憑印象選檔,`heartbeatMs` 之檢查(案在 `api-connection`)與握手控制訊框拋錯之處置(案在 `api-fault`)全數記為存活,每項約 24 秒,且須另以含該檔之範圍重跑.
- **物件字面量加一個欄位,整行即列為改動行**(2027-01-02): 連線紀錄 `att` 之其餘各欄因而各產生一項變異;以腳本列出各欄之全部讀取處,證明皆為 `undefined` 與原初值同結果之形式,一次處置,不逐欄補案.`closeTimer` 之 `=== null` 不屬此類,由「對端不回關閉框」之案守住.
- **「監聽者會拋錯」之隔離案,須斷言該監聽者真的被呼叫過**(2026-12-29): 原案掛上會拋錯之 `error` 監聽者後,觸發之動作其實不會發 `error`,案子照樣通過.寫法為監聽者內先計數再拋錯,案末斷言次數,並以「拿掉監聽者」或「不觸發」之替身確認會紅.
- **「輸出不含某文字」之案,連同攔截輸出之輔助一起查**(2026-12-29): 外層比對已改用 `inspect`,而攔截 console 之輔助仍以 `JSON.stringify` 記錄引數,`Error` 在該處即成 `{}`,斷言依舊恆真;以「把錯誤原文寫到 console」之核心替身跑一次才看出.比對與記錄共用同一個全深度序列化函數,並另斷言該錯誤之其餘文字確實出現.給了 `funLog` 者診斷不寫 console,故 console 之遮罩須有一案不給 `funLog`.
- **只差一個微任務之競態,逐一試「第 0～4 個微任務」**(2026-12-29): `stop()` 之會期原於下一個微任務才停,只試一個時點之測試碰不到;以迴圈逐一延後 N 個 `await Promise.resolve()` 再觸發,任一 N 出現不該有之事件即紅.
- **本套件 `src` 用到尚未發布之核心匯出時**: 以已安裝之核心執行會在載入時失敗(整檔無案例),不是逐案轉紅;跑測試須以載入器把 `w-conver-core` 指到其原始碼資料夾,並確認命中數大於 0,否則測到的是已安裝之舊版.

- **使核心入口拋錯之測試接縫**(`test/tools/faultLoad.mjs`、`faultCore.mjs`): `node:module` 之 `registerHooks` 只把「父模組網址以 `?wcvfault` 結尾者」之核心匯入換成包裝模組,載入完即 `deregister`;不改公開行為、不影響同程序內其他匯入.以 `startServer(opt, SF)`、`newClient(url, opt, CF)` 傳入該建構子.
- **對改前程式取紅燈時加 `--exit`**: 案內之 `stop()` 拒絕後伺服器仍在監聽,mocha 不退出並占住測試鎖,下一次執行一直排隊(本次 `TaskStop` 停掉後另需 `quiet-run --release-stale` 回收鎖).`afterEach` 之收尾拋錯會中止整組後續案,故只在該案原本通過時才往外拋.

- **計時器以觀察事件同步,不以固定等待為唯一同步點**: 以 `opt.onTrace` 之事件(`createTraceBox` 之 `evs`、`wait`)等「第 N 個事件」;退避測試以 `reconnect-schedule` 事件之 `delay` 斷言(`randomizationFactor:0` 時為確切值,`>0` 時斷言落於 `[base×(1−f), base×(1+f)]` 與 `[0, max]` 之交集);真實計時器(不用假時鐘):本套件之時間行為(心跳、握手期限、退避)皆以縮小之選項值(1000 ms 級)縮短真實等待.
- **覆寫 `funLog` 會使 `harness.startServer` 取不到埠**: 其 `funLog` 專為擷取 `'listening'` 之埠;測試需自訂 `funLog` 時,自己以 `getFreePort()` 取埠並手動設 `s.port`、`s.url`.
- **原始 ws 對端**(`test/tools/peer.mjs`、`net.mjs` 之 `rawClient`、`rawServer`)用於驅動協定細節:畸形框、ack 序號、不回關閉框之對端(驗 `stop-drain-timeout`)、假伺服器於請求在途時以指定碼關閉(驗關閉碼矩陣).`wireClient` 預設不協商壓縮(`deflate:true` 才開,用於驗伺服器不協商).
- **敵意輸入使行程結束之測試必須把伺服器放在子行程**(`test/tools/srvChild.mjs`),以離開碼 0 與其後他連線可用斷言「不崩潰」;子行程殘留之 PID 於 `exit` 事件當下記錄,不在事後以 `process.kill(pid, 0)` 查(Windows 會重用 PID).
- **失敗之測試可能留下重連中之用戶端而使 mocha 不結束**,連帶占住測試鎖: 臨時單檔執行加 `--exit`;每個測試檔以 `createTracker` 收尾(埠釋放、監聽數與計時器回基準),洩漏者於 `after` 即失敗.
- **不要對 `npx mocha` 傳 `--no-parallel`**: npm 會把它當 npm 旗標而報 `EUNKNOWNCONFIG`;單檔執行改用 `node node_modules/mocha/bin/mocha.js --no-parallel --exit <檔> --timeout <毫秒>`.
- **事件序列只斷言有因果保證之先後**: 同批到達之兩個事件(如 `connClose` 與 `error`)不逐位釘住先後,改集合斷言;「某事件之後尚無另一事件」之斷言有競態.
- **`connClose` 之值為純字串**(如 `'disconnected by server'`),不是物件;`connChange` 之值為連線 id 陣列;`execute` 之 `ctx` 為凍結物件 `{ clientId, address }`.
- **不以 `.catch(() => {})` 吞等待事件之逾時**(外審發現): `await waitEvent(...).catch(() => {})` 於事件根本沒發時靜默等滿逾時(20 秒)才通過,既拖慢全套又掩蓋缺陷.事件須於觸發動作**之前**註冊(`let p = waitEvent(...)`,動作後 `await p`).
- **條件式斷言(`if (p !== null) { 斷言 }`)於競態輸時靜默通過**: 先以確定之前提造出競態(如以不回關閉框之原始對端撐住 `stop()` 之排乾期,其間 http 伺服器仍在監聽,第二條連線必然可升級),再無條件斷言.
- **測試不得寫 `./tmp`**;測試暫存夾用 `test/_tmp/<案名>/` 並於 `after` 刪除.
- **變異檢查(`mutcheck`)會就地改寫 `src`**: 中途中止會留下被變異之檔,須以 `mutcheck --restore <輸出夾>` 依其 journal 還原並以雜湊回驗;不要在變異檢查執行期間編輯 `src` 或 `test`.
- **共用機器上之變異檢查逾時**: 同機有他任務之測試時,預設逾時(取基準 3 倍、最少 30 秒)會把慢案判為 `timeout`;加 `--bail --test-timeout` 使掛起以紅案現形,逾時者另以 `--custom` 重跑確認.
- **變異檢查之耗時與抽樣**: 每個變異需跑完所選測試(`--parallel` 下 `--bail` 之提前收尾效果有限),估算 ≈ 基準耗時 × 變異數(本套件基準約 90 秒,1675 個變異點全量逾 30 小時);以 `--max 36` 抽樣約 35 分鐘.補案後以 `--rerun <前輸出夾> --ids … --out <新夾> --test-files <受影響之檔>` 只重跑存活者(約 6 分鐘).
- **等價之證據用「哨兵」**: `--custom` 之規格可在變異處印一個哨兵字樣,摘要行之 `sentinel×N` 即全套測試走到該處之次數;為 0 表示既有測試根本走不到(不能作為「等價」之證據,須先補案使該分支被走到再判),為正數且「不可能之混合狀態」之哨兵為 0 才支持等價.自訂變異執行期間不可改 `test/`(未給 `--test-files` 時比對整個 `test/` 之雜湊).
- **以攔截固定時序、使「await 刪除」類變異可被殺**: 要驗 `stop()` 等監聽完成,攔截 `dns.lookup`(`net` 之 `listen` 以它解析 host)扣住其回呼,即固定出「已呼叫 `listen` 而 `listening` 尚未發出」之窗口;要驗 `stop()` 等 `server.close` 之完成通知,攔截 `http.Server.prototype.close` 並扣住傳入之回呼(真的以空回呼關閉使埠釋放);兩者皆一次性、案內還原,並以 `tr.onEnd` 兜底放行與還原,否定斷言只用短觀察窗(100 毫秒).
- **以 `WebSocket.prototype.send` 拋錯驗「送出失敗回報未送出」**: 只攔第一次且僅對用戶端(`this._isServer === false`),其後照常;核心僅以 `=== false` 判未送出,故轉接層之 `catch` 若不回 `false`(變異清空)則該次呼叫會空等 `ackTimeoutMs`,斷言落定時間遠小於 `ackTimeoutMs` 即可判別.

## 已知未處理(範圍外,留待後續)

- 伺服器於 `stop()` 時只通知已有連線會期之用戶端;尚在握手(排隊)者持續重試至自身逾時.
- 用戶端於 ws 框錯誤(`WS_ERR_*`)時不發 `error`,依退避重連(兩端不對稱,見上).
- `closeCodeOf` 之 4000 於現行核心不可由線上觀察(核心只以表內五個原因關閉),以單元測試釘住.
- 瀏覽器分支只以 Node 內建之 `WebSocket` 驗(未用真瀏覽器);`web.html` 以相同之瀏覽器分支與 UMD 於 Node 模擬驗過,未開真瀏覽器.
