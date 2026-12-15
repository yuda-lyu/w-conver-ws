import WebSocket, { WebSocketServer } from 'ws'
import get from 'lodash-es/get.js'
// import genPm from 'wsemi/src/genPm.mjs'
// import urlParse from 'wsemi/src/urlParse.mjs'
import evem from 'wsemi/src/evem.mjs'
import getOptReader from 'wsemi/src/getOptReader.mjs'
import sendSplitData from './sendSplitData.mjs'
import createMergeSplitData from './mergeSplitData.mjs'
import genEeEmit from './genEeEmit.mjs'


/**
 * 建立WebSocket伺服器
 *
 * 任一連線之WebSocket錯誤(如不合規之框)只關閉該連線並發出error事件，不影響其餘連線與行程；
 * 收到違規封包(標頭格式不符、缺片、重複、亂序、超過上限、合併後無法解析為物件)時，發出error事件{ msg: 'invalid packet' }(不附收到之內容)並以關閉碼1008關閉該連線；
 * 監聽者拋錯不使行程結束，改以error事件{ msg: 'listener error', err }發出。
 *
 * @class
 * @param {Object} [opt={}] 輸入設定物件，預設{}
 * @param {Integer} [opt.port=8080] 輸入WebSocket伺服器所在port，預設8080
 * @param {Integer} [opt.strSplitLength=1000000] 輸入傳輸封包長度整數，預設為1000000，非正整數時每次傳送皆發出error事件並改用1000000
 * @param {Integer} [opt.maxMessageBytes=104857600] 輸入單一連線接收中之訊息累計長度上限整數，同時作為ws之maxPayload，預設為104857600(100 MiB)，無效值改用預設
 * @param {Integer} [opt.maxPending=16] 輸入單一連線接收中之訊息數上限整數，範圍1至256，預設為16，無效值改用預設
 * @param {Boolean} [opt.debug=false] 輸入是否於選項值無效而改用預設時輸出提示，須為true才生效，預設false
 * @param {Function} [opt.funLog=null] 輸入提示輸出函數，格式為(msg, { fn, reason, key })=>{}，未給則用console.warn，預設null
 * @returns {Object} 回傳通訊物件，可監聽事件open、error、clientChange、execute、broadcast、deliver，可使用函數broadcast
 * @example
 *
 * import WConverwsServer from 'w-converws/dist/w-converws-server.umd.js'
 *
 * let opt = {
 *     port: 8080,
 * }
 *
 * //new
 * let wo = new WConverwsServer(opt)
 *
 * wo.on('open', function() {
 *     console.log(`Server[port:${opt.port}]: open`)
 *
 *     //broadcast
 *     // let n = 0
 *     // setInterval(() => {
 *     //     n += 1
 *     //     let o = {
 *     //         text: `server broadcast hi(${n})`,
 *     //         data: new Uint8Array([66, 97, 115]), //support Uint8Array data
 *     //     }
 *     //     wo.broadcast(o, function (prog) {
 *     //         console.log('broadcast prog', prog)
 *     //     })
 *     // }, 1000)
 *
 * })
 * wo.on('error', function(err) {
 *     console.log(`Server[port:${opt.port}]: error`, err)
 * })
 * wo.on('clientChange', function(clients) {
 *     console.log(`Server[port:${opt.port}]: now clients: ${clients.length}`)
 * })
 * wo.on('execute', function(func, input, callback) {
 *     console.log(`Server[port:${opt.port}]: execute`, func, input)
 *
 *     if (func === 'add') {
 *         let r = input.p1 + input.p2
 *         callback(r)
 *     }
 *
 * })
 * wo.on('broadcast', function(data) {
 *     console.log(`Server[port:${opt.port}]: broadcast`, data)
 * })
 * wo.on('deliver', function(data) {
 *     console.log(`Server[port:${opt.port}]: deliver`, data)
 * })
 *
 */
function WConverwsServer(opt = {}) {


    //default
    if (!opt.port) {
        opt.port = 8080
    }
    if (opt.strSplitLength === undefined || opt.strSplitLength === null) { //0、空字串等無效值不在此靜默改用預設, 交由sendSplitData每次送出時通報
        opt.strSplitLength = 1000000
    }


    //rd, 讀取新增之選項, 不改寫呼叫端傳入之opt
    let rd = getOptReader('w-converws server', opt)
    let maxMessageBytes = rd.int('maxMessageBytes', 104857600, { use: 'safe', min: 1 }, 'a positive safe integer')
    let maxPending = rd.int('maxPending', 16, { use: 'safe', min: 1, max: 256 }, 'an integer from 1 to 256')


    //ee
    let ee = evem()


    //eeEmit, 逐一派發, 監聽者拋錯不使行程結束
    let eeEmit = genEeEmit(ee)


    //serverSettings
    let serverSettings = {
        port: opt.port,
        maxPayload: Math.min(maxMessageBytes, 2147483647), //預設值與ws預設(100 MiB)相同; ws以「| 0」取整, 超過2^31-1者會變負數而使上限失效, 故以2^31-1為頂
        perMessageDeflate: {
            zlibDeflateOptions: {
                // See zlib defaults.
                chunkSize: 1024,
                memLevel: 7,
                level: 3
            },
            zlibInflateOptions: {
                chunkSize: 10 * 1024
            },
            // Other options settable:
            clientNoContextTakeover: true, // Defaults to negotiated value.
            serverNoContextTakeover: true, // Defaults to negotiated value.
            serverMaxWindowBits: 10, // Defaults to negotiated value.
            // Below options specified as default values.
            concurrencyLimit: 10, // Limits zlib concurrency for perf.
            threshold: 1024 // Size (in bytes) below which messages
            // should not be compressed if context takeover is disabled.
        },
    }


    //wss
    let wss = null
    try {
        wss = new WebSocketServer(serverSettings)
    }
    catch (err) {
        error({ msg: 'can not create websocket', err })
    }


    //check
    if (!wss) {
        return ee
    }


    /**
     * WebSocket監聽開啟事件
     *
     * @memberof WConverwsServer
     * @example
     * wo.on('open', function() {
     *     ...
     * })
     */
    function onOpen() {} onOpen()
    function open() {
        eeEmit('open')
    }
    wss.on('listening', function () {
        open() //於實際監聽(listening)後才發出, 啟動失敗者不發出
    })


    /**
     * WebSocket監聽錯誤事件
     *
     * @memberof WConverwsServer
     * @param {*} err 傳入錯誤訊息
     * @example
     * wo.on('error', function(err) {
     *     ...
     * })
     */
    function onError() {} onError()
    function error(err) {
        eeEmit('error', err)
    }
    wss.on('error', function (err) {
        error({ msg: 'can not create websocket', err }) //如EADDRINUSE, 不使行程結束
    })


    /**
     * WebSocket監聽客戶端變更(上下線)事件
     *
     * @memberof WConverwsServer
     * @example
     * wo.on('clientChange', function(clients) {
     *     ...
     * })
     */
    function onClientChange() {} onClientChange()
    function clientChange() {
        eeEmit('clientChange', clients)
    }


    //connection
    let clients = []
    wss.on('connection', function(wsc, req) {
        //console.log('connection', wsc)
        //console.log('connection', req.connection.remoteAddress)


        //error, 須先於任何其他處理掛上, 否則任一連線之ws錯誤(如不合規之框)會使行程結束; 該連線由ws自行關閉, 其餘連線照常服務
        wsc.on('error', function (err) {
            error({ msg: 'websocket error', err })
        })


        //merger, 每條連線各自一份封包合併暫存, 連線關閉即整份釋放
        let merger = createMergeSplitData({ maxMessageBytes, maxPending })


        //bInvalid, 是否已判定違規而關閉中
        let bInvalid = false


        //client connected
        clients.push(wsc)
        clientChange()


        //client close
        wsc.on('close', function () {

            //釋放暫存
            merger.clear()

            //移除該連線之triggerBroadcast監聽
            ee.removeListener('triggerBroadcast', triggerBroadcast)

            //刪除ws
            clients = clients.filter(function(wst) {
                return wst !== wsc
            })
            clientChange()

        })


        function sendData(data, cbProgress) {
            //console.log('sendData', data)
            if (wsc.readyState === WebSocket.OPEN) {

                //sendSplitData
                sendSplitData(wsc, opt.strSplitLength, data, cbProgress, function (err) {
                    error({ msg: 'can not send message', err })
                })

            }
        }


        //bind for execute
        wsc.sendData = sendData


        function parserData(data) {
            //console.log('parserData', data)

            //_mode
            let _mode = get(data, '_mode', '')

            //cbResult for execute
            function cbResult(output) {

                //add output
                data['output'] = output

                //delete input, 因input可能很大故回傳數據不包含原input
                delete data['input']

                //sendData
                sendData(data, null) //回傳執行結果就不處理進度回調

            }

            //emit
            if (_mode === 'execute') {

                //func
                let func = get(data, 'func', '')

                //input
                let input = get(data, 'input')

                //execute 執行
                eeEmit('execute', func, input, cbResult, sendData)

            }
            else if (_mode === 'broadcast') {

                //broadcast 廣播
                eeEmit('broadcast', get(data, 'data'))

            }
            else if (_mode === 'deliver') {

                //deliver 交付
                eeEmit('deliver', get(data, 'data'))

            }
            else {
                error({ msg: 'can not find _mode in data', err: data })
            }

        }


        function invalid() {

            //已判定違規而關閉中, 其後收到之封包一律丟棄
            bInvalid = true

            //釋放暫存
            merger.clear()

            //error, 不附收到之內容
            error({ msg: 'invalid packet' })

            //以關閉碼1008關閉該連線
            wsc.close(1008)

        }


        function message(message) {
            //console.log('message', message)

            //已判定違規而關閉中
            if (bInvalid) {
                return
            }

            //merge
            let r = merger.merge(message)

            //違規
            if (r.type === 'invalid') {
                invalid()
                return
            }

            //parserData
            if (r.type === 'data') {
                parserData(r.data)
            }

        }
        wsc.on('message', message)


        function triggerBroadcast(data, cbProgress) {

            //msg
            let msg = {
                _mode: 'broadcast',
                data,
            }

            //sendData
            sendData(msg, cbProgress)

        }


        //triggerBroadcast, 需對全部客戶端廣播, 不能清除過去監聽事件
        ee.on('triggerBroadcast', triggerBroadcast)


    })


    /**
     * WebSocket監聽客戶端執行事件
     *
     * @memberof WConverwsServer
     * @param {String} func 傳入執行函數名稱字串
     * @param {*} input 傳入執行函數之輸入數據
     * @param {Function} callback 傳入執行函數之回調函數
     * @param {Function} sendData 傳入執行函數之強制回傳函數，提供傳送任意訊息給客戶端，供由服器多次回傳數據之用
     * @example
     * wo.on('execute', function(func, input, callback, sendData) {
     *     ...
     * })
     */
    function onExecute() {} onExecute()


    /**
     * WebSocket監聽客戶端廣播事件
     *
     * @memberof WConverwsServer
     * @param {*} data 傳入廣播訊息
     * @example
     * wo.on('broadcast', function(data) {
     *     ...
     * })
     */
    function onBroadcast() {} onBroadcast()


    /**
     * WebSocket監聽客戶端交付事件
     *
     * @memberof WConverwsServer
     * @param {*} data 傳入交付訊息
     * @example
     * wo.on('deliver', function(data) {
     *     ...
     * })
     */
    function onDeliver() {} onDeliver()


    /**
     * WebSocket通訊物件對客戶端廣播函數
     *
     * @memberof WConverwsServer
     * @function broadcast
     * @param {*} data 輸入廣播函數之輸入資訊
     * @example
     * let data = {...}
     * wo.broadcast(data)
     */
    ee.broadcast = function (data, cbProgress = function () {}) {
        eeEmit('triggerBroadcast', data, cbProgress)
    }


    return ee
}


export default WConverwsServer
