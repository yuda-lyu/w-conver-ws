# 累積經驗

本檔為執行工作時特有之累積經驗,留給後續之嘗試、執行與判斷,由agent自行編列、擴充與維護.過長時抽出舊者為`experience_<年月日>.md`,並於本檔註明何時抽出.

## 接收端防護(合併器、連線層)

- **合併器一律每連線一份**: 舊版`mergeSplitData`以模組層`sData`保存全部連線之暫存,不同連線或同行程之不同伺服器實例可互相拼接,且以`pkid`當物件鍵會碰到`__proto__`.現改`createMergeSplitData`,內部用`Map`,連線關閉即`clear()`.新增與此類似之狀態時,先問「是否以連線為單位」.
- **累計上限取每個連線之總量,不取單一pkid**: 合法傳送端(`sendSplitData`)同步送完一則訊息之全部片,不會與另一則交錯,故每連線總量上限不誤傷合法流量,又比逐pkid上限緊.每片成本計`字串長度+pkid長度+固定64`,使空片、極短片亦有成本(否則可用大量空片撐大暫存而不觸及長度上限).
- **`pkn===1`之單片訊息不存入暫存、不占`maxPending`名額**,直接解析;只有新的多片訊息要入暫存時才檢查名額.
- **`close(1008)`不立即結束**: ws之`close`要等對端回關閉框(最長30秒),期間`message`事件仍會到達.違規後須設旗標捨棄其後之訊息,否則已清除之暫存會被後續片重新建立.
- **ws之receiver錯誤**(未遮罩之框等)會先關閉連線再於該`WebSocket`上發出`'error'`;沒有監聽器即成未捕捉例外,行程結束.`'error'`監聽須在連線建立之同一回合最先掛上.
- **`WebSocketServer`之`'error'`**(如`EADDRINUSE`)同樣須監聽;`open`改在`'listening'`後發出,啟動失敗不得有`open`.
- **事件隔離**: 以wsemi`evEmit`取代`ee.emit`;對`'error'`派發不給`funError`,使`error`監聽器自身拋錯不遞迴(wsemi以固定標籤印出摘要而不含拋出值,拋出值可能含機密).

- **ws之`maxPayload`以`| 0`取整**: `maxMessageBytes`大於2147483647時變負數,ws視為不設限;須夾制為2147483647.可觀察之測試法: 送只有框頭之框,宣告長度3e9,夾制後ws於讀完標頭即以1009關閉,未夾制則等待payload而逾時.
- **二進位框不經ws之UTF-8驗證**(文字框才驗,無效者1007): `Buffer.toString()`會以U+FFFD取代而悄悄通過;合併器以`TextDecoder`之`fatal: true`解碼,無效即違規.
- **違規時須清除已辨識出之pkid暫存**: 標頭缺欄、非整數、範圍不合等違規原本不清除該pkid已存入之片,雖然伺服端隨即關連線而合併器釋放,合併器單獨使用時暫存會殘留;現凡已辨識出pkid者一律`invalid(pkid)`.
- **合併時`join`可拋`RangeError`**(字串長度逾執行環境上限,`maxMessageBytes`被設得很高時才可能): 以`try/catch`視為違規,否則由遠端觸發未捕捉例外.測試以暫時改寫`Object.getPrototypeOf([]).join`模擬並於`finally`還原(直接寫`Array.prototype`會被eslint `no-extend-native`擋).
- **`strSplitLength`之假值(`0`、`''`)不得靜默改預設**: 只在`undefined`/`null`時於建構處用預設,其餘交`sendSplitData`每次送出檢查並通報,與`-1`、`'1MB'`等無效值一致.
- **累計長度是字串長度(UTF-16單位)而`maxPayload`是框之位元組數**: 傳中日韓文字時單片最多3倍位元組,`maxMessageBytes`調小時須不小於約3倍`strSplitLength`.
- **選項有兩層驗證時,行為層面不可區分**: `maxMessageBytes`、`maxPending`於`WConverwsServer`/`WConverwsClient`以`rd.int`驗證,合併器`toLimit`又驗一次,兩層對同一無效值皆給預設,故拿掉其中一層(如把`min: 1`改`min: 0`)之變異不會使任何行為測試轉紅.唯一可觀察之差異是`opt.debug===true`時wsemi經`opt.funLog`發出之警告(訊息止於`using default <預設值>`,不含傳入之值).測試以子行程之`funLog`記錄(`test/tools/srvChild.mjs`、`cliChild.mjs`於`debug===true`時掛`funLog`並記為`optlog`事件)釘住;此類存活者由機械變異檢查發現.
- **預設上限值之驗證**: 合併器預設累計上限(104857600)可在單元測試以約100MiB字串驗邊界(不經網路,恰等於收下、多1違規);伺服端/用戶端建構處之預設值則由上述警告訊息之`using default 104857600`釘住,不傳輸100MiB資料.
- **機械變異之等價存活者**: 邏輯算子互換(`||`↔`&&`於後續檢查必攔下之條件)、`<`↔`<=`於不可能出現之索引(`indexOf`於起點之後不會回0)、`catch`清空後落入同一回傳(`toStr`之`return null`、`join`拋錯後`parse(null)`仍回違規)、清除呼叫僅提早釋放記憶體(`merger.clear()`於違規或關閉流程內,其後不再被讀),皆以狀態式差分對拍(1440000步,每步比對回傳與`stat()`,附負對照須有差異)與推導為證;**判等價前先確認是否另有debug警告等側通道可觀察**.
- **共用機器上之變異檢查逾時**: 同機有他任務之測試時,預設逾時(取基準3倍、最少30秒)會把慢案判為`timeout`;加`--bail --test-timeout 6000 --timeout-min 120`使掛起以紅案現形,逾時者另以`--custom`重跑確認.
- **外部審查之價值與取捨**: 唯讀之外部審查對修補前之版本給出意見;逐條核對後採納屬實且低風險者(A1/A2/A5/A6/A7),其餘(逾時清除、連線數上限、UTF-16切片等)列範圍外.採納後須補測試並重跑變異,不可只改src.

## 測試寫法(Windows)

- **客戶端與伺服端皆無停止函數**,故連線層測試把被測物放在子行程(`test/tools/child.mjs`起、stdin收JSON指令、stdout回JSON行事件),以離開碼與其後他連線可用斷言「不崩潰」.
- **子行程殘留以PID於`exit`事件時記錄**,不在事後以`process.kill(pid,0)`查: Windows會重用PID,事後查可能撞到無關行程.
- **等事件取代固定等待**: 錯誤事件經`setTimeout(1ms)`才發出(`eeEmit`),測試須以`waitFor/waitNth`等事件;要找第N個同型事件用`waitNth`,避免取到歷史事件.
- **原始TCP伺服器模擬惡意對端**須回應用戶端之關閉框(opcode 8)並`end()`,否則用戶端等30秒才重連,測試逾時.
- **惡意框之預期關閉碼依框種類不同**(未遮罩、無效UTF-8、過大長度、RSV2、非法opcode等),以ws實測為準逐一寫在測試表,不假設同一碼.
- **「單片逾上限」列要小心ws自己之`maxPayload`**: 框長逾`maxPayload`時ws先以1009關閉,到不了合併器;要測合併器之上限須讓框長略小於`maxPayload`而成本(含固定64)逾上限.
- **修前紅燈取得法**: 以`tmp`鏡像根放修前版`src`與測試複本,`--no-parallel`、`TEST_WAIT_MS`縮短等待.修前版對惡意框會使整個子行程結束,其後同一`before`建立之子行程之案例會連帶失敗,紅燈案數因此高於「直接受影響之案」,須區分「直接紅」與「連帶紅」.
- **新舊互通**: `node test/tools/interop.mjs <舊版套件根目錄>`,舊版以`npm pack`取得並解於暫存夾;`CWS_SRC_ROOT`使子行程改載入舊版`src`.
- 測試不得寫`./tmp`;測試暫存夾用`test/_tmp/<案名>/`並於`after`刪除.
- **變異檢查(`mutcheck`)會就地改寫`src`**: 中途中止會留下被變異之檔,須以`mutcheck --restore <輸出夾>`依其journal還原並以雜湊回驗;不要在變異檢查執行期間編輯`src`或`test`.源碼為CRLF之檔(`WConverwsServer.mjs`、`WConverwsClient.mjs`)與LF之檔(其餘)並存,自訂變異之錨點換行由工具自適應,不手寫`\r\n`.
- **不要對`npx mocha`傳`--no-parallel`**: npm會把它當npm旗標而報`EUNKNOWNCONFIG`;單檔執行改用`node node_modules/mocha/bin/mocha.js --no-parallel <檔>`.
- **「事件之後尚無另一事件」之斷言有競態**(如分派事件與其後之違規事件幾乎同時到),只斷言有因果保證之先後.

## 已知未處理(範圍外,留待後續)

- 伺服端`execute`之輸出無法序列化時,用戶端之promise不落定(協定無通知欄位).
- 無逾時清除不完整訊息(TTL)與連線數上限.
- `port: 0`仍被改為8080;`chunk`以UTF-16單位切片(可能切開代理對);用戶端`error()`內用外層`wsc`,重連後可能關到新連線.
