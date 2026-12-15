import evEmit from 'wsemi/src/evEmit.mjs'


/**
 * 建立事件派發函數，供通訊物件於timer與I/O回呼內安全派發事件
 *
 * 以wsemi evEmit逐一呼叫監聽者，監聽者拋錯(或回傳之Promise被拒絕)不使行程結束，亦不影響其他監聽者，
 * 錯誤改以error事件{ msg: 'listener error', err }發出。
 * 拋錯者本身即為error之監聽者時，不再發出error事件(否則會遞迴呼叫同一個拋錯之監聽者)，
 * 改由wsemi evEmit以固定詞彙之console.error輸出安全摘要(僅含錯誤類型與代碼，不含拋出值)，
 * 因拋出值常含使用端資料，不得原樣寫入stderr。
 *
 * @private
 * @param {Object} ee 輸入evem所建立之事件物件
 * @returns {Function} 回傳派發函數(name, ...args)，於1ms後派發
 */
function genEeEmit(ee) {
    return function eeEmit(name, ...args) {
        setTimeout(() => {
            let opt = { tag: 'w-converws' }
            if (name !== 'error') {
                opt.funError = (err) => {
                    //不帶funError, 若error監聽者亦拋錯則由evEmit輸出安全摘要
                    evEmit(ee, 'error', [{ msg: 'listener error', err }], { tag: 'w-converws' })
                }
            }
            evEmit(ee, name, args, opt)
        }, 1)
    }
}


export default genEeEmit
