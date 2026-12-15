# 狀態

本檔記載當前已開發功能之最新狀態(現況,不寫過程;過程寫入`sgud/exp/experience.md`).規則帳本(藍圖)見`sgud/rule/rulebook.md`,兩者比對即知尚未做到者.

## 接收端防護(遠端可觸發之崩潰、原型寫入、跨連線拼接、無上限累積之就地修補)

| 功能 | 狀態 | 規則帳本 | 測試 |
| --- | --- | --- | --- |
| 伺服端每連線先掛`error`監聽,連線層錯誤不使行程結束 | 已完成 | S1 | `test/api-server-crash.test.mjs` |
| `WebSocketServer`啟動錯誤發`error`事件,`open`於`listening`後才發 | 已完成 | S2 | `test/api-server-crash.test.mjs` |
| 封包合併器每連線一份、規則表10列、違規即關閉(伺服端碼1008);二進位框無效UTF-8視為違規;已辨識pkid之違規連同其暫存清除;合併`join`拋錯視為違規 | 已完成 | S3(R1至R10) | `test/unit-mergeSplitData.test.mjs`、`test/api-server-protocol.test.mjs`、`test/api-client.test.mjs` |
| 新選項`maxMessageBytes`、`maxPending`(兩端;無效值改預設,`opt.debug===true`時經`opt.funLog`通報)與`maxPayload`(夾制為2147483647) | 已完成 | S4 | 同上(含兩端〈裁示4〉debug通報列) |
| 連線關閉即移除該連線之`triggerBroadcast`監聽 | 已完成 | S5 | `test/api-server-protocol.test.mjs` |
| 用戶端假值(`0/false/''/null/undefined`)執行結果能落定 | 已完成 | S6 | `test/api-client.test.mjs` |
| 送出前序列化失敗與無效`strSplitLength`(含`0`、`''`,只有`undefined`/`null`才靜默用預設)通報、用戶端`execute`未送出時reject | 已完成 | S7 | `test/unit-sendSplitData.test.mjs`、`test/api-client.test.mjs`、`test/api-server-protocol.test.mjs` |
| 事件派發逐一隔離(`listener error`) | 已完成 | S8 | `test/api-server-protocol.test.mjs`、`test/api-client.test.mjs` |
| 新舊版(1.0.116)互通驗證工具 | 已完成 | 0.不變量 | `node test/tools/interop.mjs <舊版根>` |

- 協定、切片方式、對外介面皆不變;行為變更(違規封包關閉連線、`open`時機等)已記於`README.md`之Breaking changes.

## 已知缺口與待辦(範圍外,未處理)

- 伺服端`execute`輸出無法序列化時,協定無欄位可通知用戶端,該筆`execute`之promise不落定(伺服端有`error`事件).
- 無逾時清除不完整訊息(TTL)與連線數上限.
- `port: 0`仍被改為8080;切片以UTF-16單位(可能切開代理對);用戶端`error()`內用外層`wsc`,重連後可能關到新連線;用戶端與伺服端皆無停止函數(測試以子行程控制).
- `maxMessageBytes`預設值(100 MiB)不可在測試中以實際資料驗證(避免大量記憶體),僅以文件與小上限案例核對.
- 合併器累計長度以字串長度計(非位元組),各連線之預算相加無總量上限(連線數上限屬範圍外).

## 最近一次驗證

- `npm test`: 259案全過(連續3次);eslint於變更檔0錯誤;新舊版(1.0.116)互通表四組合皆過(execute、並行20筆、3片以上大訊息兩方向、用戶端broadcast與deliver、伺服端broadcast、錯誤事件);機械變異140案(抽樣自454)與自訂變異70案,存活者皆已補案後被殺或附證據判等價(1440000步差分對拍與推導).
