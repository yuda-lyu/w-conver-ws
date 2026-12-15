import assert from 'assert'
import sendSplitData from '../src/sendSplitData.mjs'
import createMergeSplitData from '../src/mergeSplitData.mjs'


//fake wsc, 記錄送出之框
function fakeWsc(opt = {}) {
    let sent = []
    return {
        sent,
        send(m, cb) {
            sent.push(m)
            if (typeof opt.sendErr !== 'undefined') {
                cb(opt.sendErr)
            }
            else {
                cb()
            }
        },
    }
}


describe('unit-sendSplitData', function() {

    describe('任務裁示7: 序列化失敗不得靜默', function() {

        //資料無法序列化(wsemi obj2str回傳空字串)時, 經cbError發出固定訊息, 不送出任何封包, 回傳false
        let circular = {}
        circular.self = circular
        let bads = [
            ['BigInt', { _mode: 'x', v: 10n }],
            ['循環參照', circular],
            ['toJSON拋錯', {
                toJSON() {
                    throw new Error('toJSON-secret')
                },
            }],
            ['undefined', undefined],
        ]
        bads.forEach(function ([name, data]) {
            it('無法序列化: ' + name, function() {
                let w = fakeWsc()
                let errs = []
                let progs = []
                let r = sendSplitData(w, 1000000, data, (p) => progs.push(p), (e) => errs.push(e))
                assert.strict.equal(r, false)
                assert.strict.equal(w.sent.length, 0, '不得送出封包')
                assert.strict.equal(progs.length, 0, '不得回報進度')
                assert.strict.equal(errs.length, 1, '應通報一次')
                assert.strict.equal(errs[0], 'invalid data: must be serializable', '訊息固定')
            })
        })

        it('通報訊息不含資料內容', function() {
            let w = fakeWsc()
            let errs = []
            sendSplitData(w, 1000000, { secret: 'SECRET-VALUE-XYZ', v: 10n }, null, (e) => errs.push(e))
            assert.strict.equal(errs.length, 1)
            assert.ok(String(errs[0]).indexOf('SECRET-VALUE-XYZ') < 0)
        })

        it('可序列化者照常送出且回傳true', function() {
            let w = fakeWsc()
            let errs = []
            let r = sendSplitData(w, 1000000, { a: 1 }, null, (e) => errs.push(e))
            assert.strict.equal(r, true)
            assert.strict.equal(w.sent.length, 1)
            assert.strict.deepEqual(errs, [])
        })

        it('cbError未傳或非函數時不拋錯', function() {
            let w = fakeWsc()
            assert.strict.equal(sendSplitData(w, 1000000, { v: 10n }, null), false)
            assert.strict.equal(sendSplitData(w, 1000000, { v: 10n }, null, 'x'), false)
        })

    })

    describe('任務裁示7: strSplitLength須為正整數', function() {

        let bads = [
            ['-1', -1],
            ['0', 0],
            ['1.5', 1.5],
            ['Infinity', Infinity],
            ['-Infinity', -Infinity],
            ['NaN', NaN],
            ['"1MB"', '1MB'],
            ['""', ''],
            ['null', null],
            ['undefined', undefined],
            ['true', true],
            ['{}', {}],
            ['[]', []],
            ['"-5"', '-5'],
            ['"5.5"', '5.5'],
            ['"abc"', 'abc'],
            ['超過安全整數', Number.MAX_SAFE_INTEGER + 2],
        ]
        bads.forEach(function ([name, v]) {
            it('無效: ' + name + ' 通報一次並改用預設1000000(整則訊息以單片送出)', function() {
                let w = fakeWsc()
                let errs = []
                let r = sendSplitData(w, v, { text: 'hello' }, null, (e) => errs.push(e))
                assert.strict.equal(r, true, '仍送出')
                assert.strict.equal(w.sent.length, 1, '預設長度下單片')
                assert.strict.deepEqual(errs, ['invalid strSplitLength: must be a positive integer'])
                assert.ok(/^[^|]+\|0\|1\|\{"text":"hello"\}$/.test(w.sent[0]))
            })
        })

        it('預設長度確為1000000: 無效值時依1000000切片', function() {
            //序列化後長度為內容長度+8: 1999990+8=1999998切為2片, 2000000+8=2000008切為3片
            let w = fakeWsc()
            sendSplitData(w, -1, { t: 'x'.repeat(1999990) }, null, () => {})
            assert.strict.equal(w.sent.length, 2)
            let w2 = fakeWsc()
            sendSplitData(w2, -1, { t: 'x'.repeat(2000000) }, null, () => {})
            assert.strict.equal(w2.sent.length, 3)
        })

        it('預設長度恰為1000000: 序列化後恰1000000字元為單片, 多1字元為2片(無效值時)', function() {
            //{"t":"..."}之固定部分為8字元
            let w = fakeWsc()
            sendSplitData(w, 0, { t: 'x'.repeat(1000000 - 8) }, null, () => {})
            assert.strict.equal(w.sent.length, 1, '恰1000000字元')
            let w2 = fakeWsc()
            sendSplitData(w2, 0, { t: 'x'.repeat(1000000 - 8 + 1) }, null, () => {})
            assert.strict.equal(w2.sent.length, 2, '多1字元')
        })

        it('有效: 正整數與數字字串不通報, 依該長度切片', function() {
            for (let v of [5, '5', ' 5 ']) {
                let w = fakeWsc()
                let errs = []
                sendSplitData(w, v, { t: 'abcdefghij' }, null, (e) => errs.push(e))
                assert.strict.deepEqual(errs, [], String(v))
                //{"t":"abcdefghij"} 為18字元, 每片5字元共4片
                assert.strict.equal(w.sent.length, 4, String(v))
            }
        })

    })

    describe('切片與進度(行為不變)', function() {

        it('依長度切片, 封包格式為pkid|pki|pkn|字串, 進度為百分比', function() {
            let w = fakeWsc()
            let progs = []
            sendSplitData(w, 4, { a: 'bcdefghij' }, (p) => progs.push(p), () => {})
            //{"a":"bcdefghij"} 共17字元, 每片4字元共5片
            assert.strict.equal(w.sent.length, 5)
            let pkid = w.sent[0].split('|')[0]
            assert.ok(pkid.length > 0)
            w.sent.forEach(function (m, i) {
                assert.ok(m.startsWith(`${pkid}|${i}|5|`), m)
            })
            assert.strict.deepEqual(progs, [20, 40, 60, 80, 100])
        })

        it('切片之封包可由合併器還原為原資料(含|與多位元組字元)', function() {
            let w = fakeWsc()
            let data = { s: 'a|b||c中文😀 end', n: [1, 2, 3] }
            sendSplitData(w, 7, data, null, () => {})
            assert.ok(w.sent.length >= 3, '至少3片')
            let m = createMergeSplitData()
            let r = null
            for (let p of w.sent) {
                r = m.merge(p)
            }
            assert.strict.equal(r.type, 'data')
            assert.strict.deepEqual(r.data, data)
        })

        it('wsc.send回呼之錯誤經cbError通報', function() {
            let w = fakeWsc({ sendErr: new Error('send-fail') })
            let errs = []
            let r = sendSplitData(w, 1000000, { a: 1 }, null, (e) => errs.push(e))
            assert.strict.equal(r, true)
            assert.strict.equal(errs.length, 1)
            assert.strict.equal(errs[0].message, 'send-fail')
        })

    })

})
