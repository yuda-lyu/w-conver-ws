# 回饋

本檔為任務結束時對自有套件、全域技能、全域設定之調整與抽提提案,一條一列,只增不改(處置結果另記一列並寫明承接哪一列).欄位: 日期、類別、對象、內容、依據.

| 日期 | 類別 | 對象 | 內容 | 依據 |
| --- | --- | --- | --- | --- |
| 2026-12-15 | 自有套件 | w-converws | 用戶端與伺服端皆無停止函數(關閉連線、釋放計時器與監聽),測試只能把被測物放在子行程再由外部結束,且重連計時器使「不再重連」難以斷言;建議提供`close()`或`stop()`(範圍外,本輪未動). | `sgud/exp/experience.md`〈已知未處理〉;`test/tools/child.mjs` |
| 2026-12-15 | 自有套件 | w-converws | 伺服端`execute`輸出無法序列化時,協定無欄位可通知用戶端,該筆`execute`之promise不落定;若日後允許擴充協定,可增加錯誤回覆欄位. | `sgud/rule/rulebook.md` S7已知限制 |
| 2026-12-15 | 自有套件 | wsemi `iseint` | `iseint('1e3', { use: 'safe', min: 1 })`判為有效(數字字串含指數);用於「正整數且不接受指數寫法」之場合須另加正則,可於其說明註明或提供嚴格選項. | `src/sendSplitData.mjs` getSplitLength;`test/unit-sendSplitData.test.mjs` |
| 2026-12-15 | 全域技能 | role-coder-for-test | 建議補兩點:①檢查子行程殘留時,PID於`exit`事件當下記錄,不在事後以`process.kill(pid, 0)`查(Windows會重用PID,事後查會誤判他行程為殘留);②測試輔助之等待函數(等關閉、等事件)必附逾時並於逾時拒絕,否則被測物變異後測試掛到全域逾時(180秒),拖慢變異檢查. | `test/tools/child.mjs`(`isGone`);`test/tools/net.mjs`(`waitClose`) |
| 2026-12-15 | 全域技能 | role-coder-for-validate / role-coder-for-test | 建議補「選項已有第二層驗證(兩層對無效值皆給預設)時,拿掉一層之變異於行為層面不可區分,唯一可觀察者為`opt.debug===true`之警告(wsemi `funLog`);須有測試以`funLog`釘住警告,而非判為等價」,並寫入子行程測試法(把`funLog`記為事件). | `sgud/exp/experience.md`〈選項有兩層驗證時〉;`test/api-server-protocol.test.mjs` 裁示4(debug通報);機械變異M002/M003/M033於補案前存活 |
| 2026-12-15 | 全域技能 | role-coder-for-validate | 建議補「機械變異之等價判定須附可重跑之證據:純函式用狀態式差分對拍(逐步比對回傳與內部狀態,附一個必有差異之負對照證明對拍有鑑別力);含副作用之清除呼叫則說明其後不再被讀」. | `sgud/exp/experience.md`〈機械變異之等價存活者〉(1440000步) |
| 2026-12-15 | 自有套件 | 主控之機械變異工具`mutcheck` | 共用機器上以預設逾時(基準3倍、至少30秒)跑自訂變異,9/70案因他任務負載誤判`timeout`;建議`--custom`於逾時時自動以`--bail --test-timeout`重跑一次再判,或於摘要提示「機器負載偏高」. | `sgud/exp/experience.md`〈共用機器上之變異檢查逾時〉 |
| 2026-12-15 | 全域技能 | role-coder-for-test | 建議補:以事件順序同步時,同一批封包之兩個事件(如分派事件與其後之違規事件)可能幾乎同時到,斷言「某事件之後尚無另一事件」會有競態;只斷言有因果保證之先後. | `test/api-client.test.mjs` maxPending案(已修) |
