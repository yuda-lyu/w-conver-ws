import assert from 'assert'
import createMergeSplitData from '../src/mergeSplitData.mjs'


//規則表(任務裁示3): 每列有對應之測試; 違規回傳 { type: 'invalid' }, 未收滿回傳 { type: 'wait' }, 收滿且解析成功回傳 { type: 'data', data }
//  R1 標頭格式  R2 pkn<1或pki>=pkn  R3 pki不等於已收片數(缺片/重複/亂序)  R4 pkn與前片不同
//  R5 累計長度與接收中訊息數上限  R6 其餘存入(Map、陣列片序、不預先配置)、收滿合併清除解析  R7 合併後解析失敗或非一般物件
//  R8 不影響原型  R9 每個合併器各自一份  R10 clear釋放


let isInvalid = (r) => r.type === 'invalid'
let isWait = (r) => r.type === 'wait'


//mkPieces, 將字串切成n片之封包
function mkPieces(pkid, str, n) {
    let size = Math.ceil(str.length / n)
    let ps = []
    for (let i = 0; i < n; i++) {
        ps.push(`${pkid}|${i}|${n}|${str.slice(i * size, (i + 1) * size)}`)
    }
    return ps
}


describe('unit-mergeSplitData', function() {

    describe('R1 標頭格式', function() {

        //標頭不是<非空pkid>|<整數>|<整數>|, 整數為0或不以0起頭之十進位數字且為安全整數
        let bads = [
            ['空字串', ''],
            ['無分隔', 'abc'],
            ['只有兩個|', 'a|0|1'],
            ['只有三個欄位無第三個|', 'a|0|1'],
            ['無第三個|且pkn為兩位數(不得把末位當內容)', 'a|0|23'],
            ['無第三個|且pkn為兩位數之他例', 'k|0|33'],
            ['pkid為空', '|0|1|{}'],
            ['pki為空字串', 'a||1|{}'],
            ['pkn為空字串', 'a|0||{}'],
            ['pki為負數', 'a|-1|1|{}'],
            ['pkn為負數', 'a|0|-1|{}'],
            ['pki為小數', 'a|1.5|2|{}'],
            ['pkn為小數', 'a|0|1.5|{}'],
            ['pki為指數', 'a|1e3|2|{}'],
            ['pkn為指數', 'a|0|1e3|{}'],
            ['pki為Infinity', 'a|Infinity|2|{}'],
            ['pkn為Infinity', 'a|0|Infinity|{}'],
            ['pkn為-Infinity', 'a|0|-Infinity|{}'],
            ['pki為NaN', 'a|NaN|2|{}'],
            ['pki前有空白', 'a| 0|1|{}'],
            ['pki後有空白', 'a|0 |1|{}'],
            ['pkn前有空白', 'a|0| 1|{}'],
            ['pkn後有空白', 'a|0|1 |{}'],
            ['pki為換行', 'a|\n|1|{}'],
            ['pki以0起頭', 'a|00|1|{}'],
            ['pkn以0起頭', 'a|0|01|{}'],
            ['pki為十六進位', 'a|0x1|2|{}'],
            ['pki為二進位', 'a|0b1|2|{}'],
            ['pkn超過安全整數', 'a|0|9007199254740992|{}'],
            ['pki超過安全整數', 'a|9007199254740993|9007199254740994|{}'],
            ['pkn為很長之數字', 'a|0|' + '9'.repeat(400) + '|{}'],
            ['pki為很長之數字', 'a|' + '9'.repeat(400) + '|1|{}'],
            ['pki為正號', 'a|+0|1|{}'],
            ['pki為全形數字', 'a|０|1|{}'],
        ]
        bads.forEach(function ([name, msg]) {
            it('違規: ' + name, function() {
                let m = createMergeSplitData()
                assert.ok(isInvalid(m.merge(msg)), '標頭不合應回傳invalid')
                assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 }, '違規不得留下暫存')
            })
        })

        it('合法標頭之單片完整訊息', function() {
            let m = createMergeSplitData()
            let r = m.merge('a|0|1|{"x":1}')
            assert.strict.equal(r.type, 'data')
            assert.strict.deepEqual(r.data, { x: 1 })
        })

        it('pkid可含任意非|字元, 內容可再含|', function() {
            let m = createMergeSplitData()
            let r = m.merge('p-1 é中:*|0|1|{"s":"a|b||c"}')
            assert.strict.equal(r.type, 'data')
            assert.strict.deepEqual(r.data, { s: 'a|b||c' })
        })

        it('標頭整數為安全整數上限仍合法(pkn=Number.MAX_SAFE_INTEGER, 存入不預先配置)', function() {
            let m = createMergeSplitData()
            let r = m.merge('a|0|9007199254740991|{')
            assert.ok(isWait(r), '合法標頭且未收滿')
            assert.strict.equal(m.stat().pending, 1)
        })

        it('非字串之輸入(null、undefined、數字、物件、陣列)違規且不拋錯', function() {
            let m = createMergeSplitData()
            for (let v of [null, undefined, 0, 1, true, {}, [], () => {}, Symbol('s'), 10n]) {
                assert.ok(isInvalid(m.merge(v)), '非字串應回傳invalid')
            }
        })

        it('Buffer與ArrayBuffer輸入依UTF-8轉字串, 無效位元組不拋錯', function() {
            let m = createMergeSplitData()
            let r = m.merge(Buffer.from('a|0|1|{"x":"中文"}'))
            assert.strict.equal(r.type, 'data')
            assert.strict.deepEqual(r.data, { x: '中文' })
            let u8 = new TextEncoder().encode('b|0|1|{"y":2}')
            let r2 = m.merge(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength))
            assert.strict.deepEqual(r2.data, { y: 2 })
            assert.ok(isInvalid(m.merge(Buffer.from([0xff, 0xfe, 0xfd]))), '無效UTF-8之位元組(標頭亦不合)')
        })

        it('二進位框內含無效UTF-8: 違規(不以U+FFFD取代後分派); 有效之中文與代理對照常', function() {
            let m = createMergeSplitData()
            //0xff不可能出現於UTF-8; 若以取代字元寬鬆解碼, 此封包會被當成合法之單片訊息而分派
            let bad = Buffer.concat([Buffer.from('c|0|1|{"x":"'), Buffer.from([0xff]), Buffer.from('"}')])
            assert.ok(isInvalid(m.merge(bad)))
            //不完整之多位元組序列(0xc3後接ASCII 0x28)
            let bad2 = Buffer.concat([Buffer.from('d|0|1|{"x":"'), Buffer.from([0xc3, 0x28]), Buffer.from('"}')])
            assert.ok(isInvalid(m.merge(bad2)))
            assert.deepEqual(m.stat(), { pending: 0, total: 0 })
            let ok = m.merge(Buffer.from('e|0|1|{"x":"中文😀"}'))
            assert.strict.equal(ok.type, 'data')
            assert.strict.equal(ok.data.x, '中文😀')
        })

    })

    describe('R2 pkn與pki之範圍', function() {

        it('違規: pkn為0', function() {
            let m = createMergeSplitData()
            assert.ok(isInvalid(m.merge('a|0|0|{}')))
        })

        it('違規: pki等於pkn', function() {
            let m = createMergeSplitData()
            assert.ok(isInvalid(m.merge('a|1|1|{}')))
            assert.ok(isInvalid(m.merge('b|2|2|{}')))
        })

        it('違規: pki大於pkn', function() {
            let m = createMergeSplitData()
            assert.ok(isInvalid(m.merge('a|5|2|{}')))
        })

        it('違規發生於已有暫存之pkid時, 連同該pkid之暫存清除(pki>=pkn、pkn<1)', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|3|{')))
            assert.deepEqual(m.stat(), { pending: 1, total: 1 + 1 + 64 })
            assert.ok(isInvalid(m.merge('a|3|3|x')), 'pki>=pkn')
            assert.deepEqual(m.stat(), { pending: 0, total: 0 }, 'pki>=pkn亦清除該pkid')
            assert.ok(isWait(m.merge('b|0|3|{')))
            assert.ok(isInvalid(m.merge('b|1|0|x')), 'pkn<1')
            assert.deepEqual(m.stat(), { pending: 0, total: 0 }, 'pkn<1亦清除該pkid')
        })

        it('標頭不合但可辨識出pkid時, 連同該pkid之暫存清除; 他pkid之暫存不受影響', function() {
            for (let bad of ['a|0', 'a|0|3', 'a|x|3|y', 'a|0|y|y', 'a||3|y', 'a|0||y']) {
                let m = createMergeSplitData()
                assert.ok(isWait(m.merge('a|0|3|{')))
                assert.ok(isWait(m.merge('keep|0|3|{')))
                assert.ok(isInvalid(m.merge(bad)), bad)
                assert.strict.equal(m.stat().pending, 1, bad + ': 僅清除a, keep仍在')
                assert.ok(isWait(m.merge('keep|1|3|"x"')), bad + ': keep仍可接續')
            }
        })

    })

    describe('R3 pki須等於該pkid已收片數', function() {

        it('違規: 第一片之pki不為0(缺片)', function() {
            let m = createMergeSplitData()
            assert.ok(isInvalid(m.merge('a|1|3|x')))
            assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 })
        })

        it('違規: 只送最後一片(缺片)', function() {
            let m = createMergeSplitData()
            assert.ok(isInvalid(m.merge('a|2|3|x')))
        })

        it('違規: 跳片(0, 2)並清除該pkid暫存', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|3|{')))
            assert.strict.equal(m.stat().pending, 1)
            assert.ok(isInvalid(m.merge('a|2|3|}')))
            assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 }, '須清除該pkid暫存')
        })

        it('違規: 重複片(0, 0)並清除該pkid暫存', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|3|{')))
            assert.ok(isInvalid(m.merge('a|0|3|{')))
            assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 })
        })

        it('違規: 亂序(0, 2, 1)', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|3|{')))
            assert.ok(isInvalid(m.merge('a|2|3|x')))
            assert.strict.equal(m.stat().pending, 0)
        })

        it('違規: 完成後重送最後一片(視為新pkid之第一片pki不為0)', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|2|{"x"')))
            assert.strict.equal(m.merge('a|1|2|:1}').type, 'data')
            assert.ok(isInvalid(m.merge('a|1|2|:1}')))
        })

        it('違規只清除該pkid, 其他pkid之暫存不受影響', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|2|{"x"')))
            assert.ok(isWait(m.merge('b|0|3|{')))
            assert.ok(isInvalid(m.merge('b|2|3|x')))
            assert.strict.deepEqual(m.stat().pending, 1)
            assert.strict.equal(m.merge('a|1|2|:1}').type, 'data', 'a仍可收滿')
        })

    })

    describe('R4 同pkid之pkn須與前片相同', function() {

        it('違規: pkn由3變4並清除該pkid暫存', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|3|{')))
            assert.ok(isInvalid(m.merge('a|1|4|x')))
            assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 })
        })

        it('違規: pkn由3變2', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|3|{')))
            assert.ok(isInvalid(m.merge('a|1|2|x')))
        })

        it('違規: 前片pkn=3, 後片pkn=1且pki=0', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|3|{')))
            assert.ok(isInvalid(m.merge('a|0|1|{}')), 'pki=0已不等於已收片數1')
        })

    })

    describe('R5 上限', function() {

        it('違規: 單片長度加固定成本超過maxMessageBytes', function() {
            let m = createMergeSplitData({ maxMessageBytes: 1000 })
            assert.ok(isInvalid(m.merge('a|0|1|' + 'x'.repeat(1000))))
        })

        it('邊界: 累計長度恰等於上限收下, 多1即違規(每片=字串長度+pkid長度+64)', function() {
            //pkid='a'(1), 字串長度L, 成本=L+1+64
            let m = createMergeSplitData({ maxMessageBytes: 1000 })
            let L = 1000 - 1 - 64
            assert.ok(isWait(m.merge('a|0|2|' + 'x'.repeat(L))), '恰等於上限應收下')
            assert.strict.equal(m.stat().total, 1000)
            let m2 = createMergeSplitData({ maxMessageBytes: 1000 })
            assert.ok(isInvalid(m2.merge('a|0|2|' + 'x'.repeat(L + 1))), '多1應違規')
        })

        it('違規: 多片累計超過maxMessageBytes並清除該pkid暫存', function() {
            let m = createMergeSplitData({ maxMessageBytes: 1000 })
            assert.ok(isWait(m.merge('a|0|5|' + 'x'.repeat(400))))
            assert.ok(isWait(m.merge('a|1|5|' + 'x'.repeat(400))))
            assert.ok(isInvalid(m.merge('a|2|5|' + 'x'.repeat(400))))
            assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 })
        })

        it('違規: 大量空片亦受限(每片固定成本)', function() {
            let m = createMergeSplitData({ maxMessageBytes: 1000 })
            let n = 0
            let r = null
            //每片成本1+64=65, 1000/65約15片
            for (let i = 0; i < 100; i++) {
                r = m.merge(`a|${i}|100|`)
                if (isInvalid(r)) {
                    break
                }
                n++
            }
            assert.ok(isInvalid(r), '空片累計應違規')
            assert.strict.equal(n, 15, '1000/65取整為15片')
            assert.strict.equal(m.stat().pending, 0)
        })

        it('累計範圍為合併器內全部接收中之訊息', function() {
            let m = createMergeSplitData({ maxMessageBytes: 1000 })
            assert.ok(isWait(m.merge('a|0|2|' + 'x'.repeat(500))))
            assert.ok(isInvalid(m.merge('b|0|2|' + 'x'.repeat(500))), '兩則合計超過上限')
            assert.strict.equal(m.stat().pending, 1, '違規之b無暫存, a仍在')
        })

        it('違規: 接收中之訊息數超過maxPending', function() {
            let m = createMergeSplitData({ maxPending: 3 })
            assert.ok(isWait(m.merge('a|0|2|{')))
            assert.ok(isWait(m.merge('b|0|2|{')))
            assert.ok(isWait(m.merge('c|0|2|{')))
            assert.ok(isInvalid(m.merge('d|0|2|{')), '第4則')
            assert.strict.equal(m.stat().pending, 3)
        })

        it('單片完整訊息不計入接收中', function() {
            let m = createMergeSplitData({ maxPending: 1 })
            assert.ok(isWait(m.merge('a|0|2|{"x"')))
            assert.strict.equal(m.merge('b|0|1|{}').type, 'data')
            assert.strict.equal(m.merge('a|1|2|:1}').type, 'data')
        })

        it('收滿釋放名額後可再收新訊息', function() {
            let m = createMergeSplitData({ maxPending: 1 })
            assert.ok(isWait(m.merge('a|0|2|{"x"')))
            assert.strict.equal(m.merge('a|1|2|:1}').type, 'data')
            assert.ok(isWait(m.merge('b|0|2|{"x"')))
            assert.strict.equal(m.merge('b|1|2|:1}').type, 'data')
        })

        it('無效之上限值改用預設(不為正安全整數)', function() {
            for (let v of [0, -1, 1.5, Infinity, NaN, '10', null, undefined, {}]) {
                let m = createMergeSplitData({ maxMessageBytes: v, maxPending: v })
                //預設maxPending=16、maxMessageBytes約100MiB: 17則接收中之訊息第17則違規
                for (let i = 0; i < 16; i++) {
                    assert.ok(isWait(m.merge(`p${i}|0|2|{`)), String(v))
                }
                assert.ok(isInvalid(m.merge('p16|0|2|{')), String(v))
            }
        })

        it('opt非物件(null、數字、字串、布林、陣列)時一律用預設上限且不拋錯', function() {
            for (let o of [null, 5, 'abc', true, [], undefined]) {
                let m = createMergeSplitData(o)
                for (let i = 0; i < 16; i++) {
                    assert.ok(isWait(m.merge(`p${i}|0|2|{`)), String(o))
                }
                assert.ok(isInvalid(m.merge('p16|0|2|{')), String(o))
            }
        })

        it('預設累計上限為104857600: 成本恰等於上限收下, 多1即違規(約100MiB字串, 不經網路)', function() {
            //pkid='a'(1), 成本=字串長度+1+64
            let L = 104857600 - 1 - 64
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|2|' + 'x'.repeat(L))), '恰等於預設上限應收下')
            assert.strict.equal(m.stat().total, 104857600)
            m.clear()
            let m2 = createMergeSplitData()
            assert.ok(isInvalid(m2.merge('a|0|2|' + 'x'.repeat(L + 1))), '多1應違規')
        })

    })

    describe('R6 存入、收滿合併、清除、解析', function() {

        it('3片以上依序收滿後合併並解析, 且清除暫存', function() {
            let m = createMergeSplitData()
            let data = { text: 'a|b|c 中文 😀', n: [1, 2, 3], u: new Uint8Array([66, 97, 115]) }
            let obj2str = (o) => JSON.stringify(o, (k, v) => (v instanceof Uint8Array ? 'u8:' + Buffer.from(v).toString('base64') : v))
            let ps = mkPieces('k1', obj2str({ text: data.text, n: data.n }), 5)
            assert.strict.equal(ps.length, 5)
            for (let i = 0; i < 4; i++) {
                assert.ok(isWait(m.merge(ps[i])), '第' + i + '片')
                assert.strict.equal(m.stat().pending, 1)
            }
            let r = m.merge(ps[4])
            assert.strict.equal(r.type, 'data')
            assert.strict.deepEqual(r.data, { text: data.text, n: data.n })
            assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 })
        })

        it('Uint8Array依wsemi格式還原(沿用obj2str/str2obj)', async function() {
            let { default: obj2str } = await import('wsemi/src/obj2str.mjs')
            let m = createMergeSplitData()
            let s = obj2str({ d: new Uint8Array([1, 2, 3, 255]) })
            let r = m.merge('a|0|1|' + s)
            assert.strict.equal(r.type, 'data')
            assert.ok(r.data.d instanceof Uint8Array)
            assert.strict.deepEqual(Array.from(r.data.d), [1, 2, 3, 255])
        })

        it('多則訊息交錯接收各自合併', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|2|{"a"')))
            assert.ok(isWait(m.merge('b|0|2|{"b"')))
            assert.strict.deepEqual(m.merge('b|1|2|:2}').data, { b: 2 })
            assert.strict.deepEqual(m.merge('a|1|2|:1}').data, { a: 1 })
        })

        it('同一pkid收滿後可再被使用(視為新訊息)', function() {
            let m = createMergeSplitData()
            assert.strict.deepEqual(m.merge('a|0|1|{"n":1}').data, { n: 1 })
            assert.strict.deepEqual(m.merge('a|0|1|{"n":2}').data, { n: 2 })
        })

        it('收滿合併時join拋錯(如字串長度溢位之RangeError)視為違規, 且清除該pkid之暫存', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('j|0|2|{"x":')))
            assert.ok(isWait(m.merge('keep|0|2|{"y":')))
            //暫時令join拋RangeError以模擬合併後字串長度溢位(實際需數百MB資料), 於finally還原
            let proto = Object.getPrototypeOf([])
            let join = proto.join
            let r = null
            proto.join = function() {
                throw new RangeError('Invalid string length')
            }
            try {
                r = m.merge('j|1|2|1}')
            }
            finally {
                proto.join = join
            }
            assert.ok(isInvalid(r), 'join拋錯應回invalid而非向上拋出')
            assert.strict.equal(m.stat().pending, 1, '僅清除j, keep仍在')
            assert.strict.deepEqual(m.merge('keep|1|2|2}').data, { y: 2 })
        })

    })

    describe('R7 合併後之字串須解析為一般物件', function() {

        it('違規: 不是JSON', function() {
            let m = createMergeSplitData()
            assert.ok(isInvalid(m.merge('a|0|1|not json')))
            assert.ok(isInvalid(m.merge('b|0|1|{"a":')))
            assert.ok(isInvalid(m.merge('c|0|1|')), '空字串')
        })

        it('違規: 不是一般物件(數字、字串、null、布林、陣列)', function() {
            let m = createMergeSplitData()
            for (let s of ['5', '"s"', 'null', 'true', '[1,2]', '[]']) {
                assert.ok(isInvalid(m.merge('a|0|1|' + s)), s)
            }
            assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 })
        })

        it('違規: 多片收滿後解析失敗, 暫存已清除', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|2|{"x"')))
            assert.ok(isInvalid(m.merge('a|1|2|:}')))
            assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 })
        })

        it('{}為一般物件, 合法', function() {
            let m = createMergeSplitData()
            assert.strict.deepEqual(m.merge('a|0|1|{}').data, {})
        })

    })

    describe('R8 pkid不影響任何原型', function() {

        let ids = ['__proto__', 'constructor', 'toString', 'hasOwnProperty', 'valueOf', 'prototype', '__defineGetter__', '0', '_7', '_0']
        ids.forEach(function (id) {
            it('pkid=' + id + ': 可正常收發且原型未被寫入', function() {
                let m = createMergeSplitData()
                assert.ok(isWait(m.merge(`${id}|0|3|{"a"`)))
                assert.ok(isWait(m.merge(`${id}|1|3|:1,"b"`)))
                let r = m.merge(`${id}|2|3|:2}`)
                assert.strict.equal(r.type, 'data')
                assert.strict.deepEqual(r.data, { a: 1, b: 2 })
                //原型未被寫入
                for (let k of ['_0', '_1', '_2', '_7', '0', '1', '2']) {
                    assert.strict.equal(Object.hasOwn(Object.prototype, k), false, 'Object.prototype.' + k)
                    assert.strict.equal({}[k], undefined, '{}.' + k)
                    assert.strict.equal(Object[k], undefined, 'Object.' + k)
                    assert.strict.equal(Object.prototype.toString[k], undefined, 'toString.' + k)
                    assert.strict.equal(Function.prototype[k], undefined, 'Function.prototype.' + k)
                }
            })
        })

        it('未收滿之原型名pkid違規後亦不影響原型', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('__proto__|0|3|{')))
            assert.ok(isInvalid(m.merge('__proto__|2|3|x')))
            assert.strict.equal({}['_0'], undefined)
            assert.strict.equal({}['_2'], undefined)
            assert.strict.equal(Object.getPrototypeOf({}), Object.prototype)
        })

        it('合併結果含__proto__鍵時為自有屬性, 不改變回傳物件之原型', function() {
            let m = createMergeSplitData()
            let r = m.merge('a|0|1|{"__proto__":{"polluted":1},"x":1}')
            assert.strict.equal(r.type, 'data')
            assert.strict.equal(Object.getPrototypeOf(r.data), Object.prototype)
            assert.strict.equal({}.polluted, undefined)
            assert.strict.equal(r.data.x, 1)
        })

    })

    describe('R9 每個合併器各自一份(無模組層共用狀態)', function() {

        it('兩個合併器: A收前半、B收後半, B不得拼成訊息', function() {
            let a = createMergeSplitData()
            let b = createMergeSplitData()
            assert.ok(isWait(a.merge('k|0|2|{"x"')))
            assert.ok(isInvalid(b.merge('k|1|2|:1}')), '後半應違規而非與A之前半拼接')
            assert.strict.equal(a.merge('k|1|2|:1}').type, 'data', 'A自己收滿正常')
        })

        it('兩個合併器同pkid之暫存各自獨立', function() {
            let a = createMergeSplitData()
            let b = createMergeSplitData()
            assert.ok(isWait(a.merge('k|0|2|{"a"')))
            assert.ok(isWait(b.merge('k|0|2|{"b"')))
            assert.strict.deepEqual(a.merge('k|1|2|:1}').data, { a: 1 })
            assert.strict.deepEqual(b.merge('k|1|2|:2}').data, { b: 2 })
        })

        it('合併器A之違規不清除合併器B之暫存', function() {
            let a = createMergeSplitData()
            let b = createMergeSplitData()
            assert.ok(isWait(b.merge('k|0|2|{"b"')))
            assert.ok(isWait(a.merge('k|0|3|{')))
            assert.ok(isInvalid(a.merge('k|2|3|x')))
            assert.strict.deepEqual(b.merge('k|1|2|:2}').data, { b: 2 })
        })

    })

    describe('R10 clear釋放', function() {

        it('clear後暫存歸零, 其後之後續片視為新訊息之非首片而違規', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|3|{')))
            assert.ok(isWait(m.merge('b|0|3|{')))
            assert.strict.deepEqual(m.stat().pending, 2)
            m.clear()
            assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 })
            assert.ok(isInvalid(m.merge('a|1|3|x')))
        })

        it('clear後可重新收發', function() {
            let m = createMergeSplitData()
            assert.ok(isWait(m.merge('a|0|2|{"x"')))
            m.clear()
            assert.ok(isWait(m.merge('a|0|2|{"x"')))
            assert.strict.deepEqual(m.merge('a|1|2|:1}').data, { x: 1 })
        })

    })

    describe('隨機輸入不拋錯', function() {

        //固定種子之偽隨機, 以便重現
        function rng(seed) {
            let s = seed >>> 0
            return function () {
                s = (s * 1664525 + 1013904223) >>> 0
                return s / 4294967296
            }
        }

        it('隨機標頭與內容(含|、數字、符號、中文)共5000則皆不拋錯且回傳合法型別', function() {
            let rnd = rng(20261215)
            let alphabet = ['|', '|', '|', '0', '1', '2', '9', '-', '.', 'e', ' ', 'a', '_', '{', '}', '"', ':', '中', '😀', 'Infinity', 'NaN', '\n', '\u0000']
            let m = createMergeSplitData({ maxMessageBytes: 4096, maxPending: 4 })
            let types = new Set()
            for (let i = 0; i < 5000; i++) {
                let n = Math.floor(rnd() * 24)
                let s = ''
                for (let j = 0; j < n; j++) {
                    s += alphabet[Math.floor(rnd() * alphabet.length)]
                }
                let r = m.merge(s)
                types.add(r.type)
                assert.ok(['wait', 'invalid', 'data'].indexOf(r.type) >= 0)
                let st = m.stat()
                assert.ok(st.pending <= 4, '接收中之訊息數不超過上限')
                assert.ok(st.total <= 4096, '累計長度不超過上限')
                assert.ok(st.total >= 0)
            }
            assert.ok(types.has('invalid'), '應出現違規')
        })

        it('隨機合法流量(依序切片)必全數收滿且還原, 暫存歸零', function() {
            let rnd = rng(77)
            let m = createMergeSplitData()
            for (let i = 0; i < 300; i++) {
                let len = Math.floor(rnd() * 400)
                let text = ''
                for (let j = 0; j < len; j++) {
                    text += ['a', '|', '中', '😀', '"', ' ', '\\'][Math.floor(rnd() * 7)]
                }
                let str = JSON.stringify({ text, i })
                let n = 1 + Math.floor(rnd() * 6)
                let ps = mkPieces('id' + i, str, n)
                let last = null
                for (let p of ps) {
                    last = m.merge(p)
                }
                assert.strict.equal(last.type, 'data', 'i=' + i)
                assert.strict.deepEqual(last.data, { text, i })
            }
            assert.strict.deepEqual(m.stat(), { pending: 0, total: 0 })
        })

    })

})
