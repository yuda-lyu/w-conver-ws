import chunk from 'lodash-es/chunk.js'
import join from 'lodash-es/join.js'
import each from 'lodash-es/each.js'
import isFunction from 'lodash-es/isFunction.js'
import genID from 'wsemi/src/genID.mjs'
import obj2str from 'wsemi/src/obj2str.mjs'
import iseint from 'wsemi/src/iseint.mjs'


//預設切片長度
const DEF_STR_SPLIT_LENGTH = 1000000


//getSplitLength, 切片長度須為正整數(數字或數字字串), 否則回傳null
function getSplitLength(v) {
    if (!iseint(v, { use: 'safe', min: 1 })) {
        return null
    }
    return Number(typeof v === 'string' ? v.trim() : v)
}


/**
 * 將資料序列化並依長度切片後，循序以WebSocket送出
 *
 * strSplitLength不是正整數時，經cbError通報後改用預設1000000繼續送出；
 * 資料無法序列化(如含BigInt、循環參照)時，經cbError通報且不送出任何封包。
 * 通報之訊息為固定字串，不含資料內容。
 *
 * @private
 * @param {Object} wsc 輸入WebSocket連線物件
 * @param {Integer} strSplitLength 輸入切片字串長度
 * @param {*} data 輸入欲傳送之資料
 * @param {Function} cbProgress 輸入進度回調函數，傳入進度百分比
 * @param {Function} cbError 輸入錯誤回調函數，傳入錯誤訊息
 * @returns {Boolean} 回傳是否已將全部封包交給wsc.send，資料無法序列化時回傳false
 */
function sendSplitData(wsc, strSplitLength, data, cbProgress, cbError) {

    //report
    function report(err) {
        if (isFunction(cbError)) {
            cbError(err)
        }
    }

    //strSplitLength, 無效者通報並改用預設
    let n = getSplitLength(strSplitLength)
    if (n === null) {
        n = DEF_STR_SPLIT_LENGTH
        report('invalid strSplitLength: must be a positive integer')
    }

    //obj2str, 數據物件轉字串, 無法序列化時回傳空字串
    let s = obj2str(data)
    if (typeof s !== 'string' || s === '') {
        report('invalid data: must be serializable')
        return false
    }

    //chunk, 依照strSplitLength切分字串
    let ss = chunk(s, n)

    //pkid, 字串資料封包id
    let pkid = genID()

    //pkn, 字串資料封包總長
    let pkn = ss.length

    //send, 循序發送
    each(ss, function (str, pki) {

        //join, 因chunk切分後為char array故需join合併為字串
        str = join(str, '')

        //m, 添加資訊成為組合封包
        let m = `${pkid}|${pki}|${pkn}|${str}`

        //send
        wsc.send(m, function(err) {
            if (err) {
                report(err)
            }
        })

        //cbProgress
        if (isFunction(cbProgress)) {
            cbProgress((pki + 1) / pkn * 100)
        }

    })

    return true
}


export default sendSplitData
