//測試專用之核心替身(接縫): 轉出w-conver-core之會期建構, 回傳物件之每個函數可依fault()之設定改為同步拋錯, 用以驗證轉接層對「核心入口非預期拋錯」之處置.
//只由faultLoad.mjs以模組解析掛鉤換給帶'?wcvfault'之src模組, 不影響其他測試與src之公開行為
import { readSessionOpt, SESSION_OPT_KEYS, createServerSession as realServer, createClientSession as realClient } from 'w-conver-core/src/WConvercr.mjs'


//faults, 名稱 → { left: 尚可拋錯次數, hits: 已拋錯次數 }
let faults = new Map()


//fault, 使名為name之核心入口接下來之times次呼叫同步拋錯; 回傳紀錄(hits為已拋錯次數)
function fault(name, times = 1) {
    let f = { left: times, hits: 0 }
    faults.set(name, f)
    return f
}


//clearFaults
function clearFaults() {
    faults.clear()
}


//hit, 依設定拋錯
function hit(name) {
    let f = faults.get(name)
    if (f && f.left > 0) {
        f.left -= 1
        f.hits += 1
        throw new Error(`injected fault: ${name}`)
    }
}


//wrap, 逐一包裝物件之函數
function wrap(prefix, obj) {
    let o = {}
    for (let k of Object.keys(obj)) {
        o[k] = typeof obj[k] === 'function'
            ? (...args) => {
                hit(`${prefix}.${k}`)
                return obj[k](...args)
            }
            : obj[k]
    }
    return o
}


//createServerSession, 同w-conver-core, 另包ss各函數(ss.<名>)與attach回傳之處理器(h.<名>)
function createServerSession(o) {
    let ss = realServer(o)
    let w = wrap('ss', ss)
    w.attach = (...args) => {
        hit('ss.attach')
        return wrap('h', ss.attach(...args))
    }
    return w
}


//createClientSession, 同w-conver-core, 另包cs各函數(cs.<名>)
function createClientSession(o) {
    return wrap('cs', realClient(o))
}


export { readSessionOpt, SESSION_OPT_KEYS, createServerSession, createClientSession, fault, clearFaults }
