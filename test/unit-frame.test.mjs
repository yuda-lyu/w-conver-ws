import assert from 'assert'
import {
    KIND_CHUNK, KIND_ACK, KIND_CONTROL, MAX_CONTROL_BYTES, MAX_FRAME_EXTRA, CODE_OTHER,
    CLOSE_CODES, closeCodeOf, reasonOfCode, unref, safeCode, toU8, encodeChunk, encodeAck, encodeControl, decodeFrame
} from '../src/frame.mjs'
import { ERR_CODES } from 'w-conver-core/src/WConvercr.mjs'


//線上格式(規則帳本〈線上格式〉): 全部為二進位框, 第1個位元組為種類; 本檔以手算之位元組向量驗證編解碼, 不以編碼器驗解碼器
describe('unit-frame', function() {

    describe('資料片: [1][ackId u32][idLen u8][id][seq u32][total u32][payload]', function() {

        it('編碼: 手算之位元組向量(ackId 0x01020304, id "ab", seq 5, total 9, 酬載 [7,8,9])', function() {
            let u8 = encodeChunk(0x01020304, { id: 'ab', seq: 5, total: 9 }, new Uint8Array([7, 8, 9]))
            let exp = [1, 1, 2, 3, 4, 2, 0x61, 0x62, 0, 0, 0, 5, 0, 0, 0, 9, 7, 8, 9]
            assert.deepStrictEqual([...u8], exp)
        })

        it('解碼: 手算向量還原為 { ackId, meta, bytes }, 酬載為原位元組', function() {
            let f = decodeFrame(new Uint8Array([1, 0, 0, 1, 0, 3, 0x78, 0x79, 0x7a, 0, 0, 0, 2, 0, 0, 0, 3, 200, 201]))
            assert.strictEqual(f.kind, 'chunk')
            assert.strictEqual(f.ackId, 256)
            assert.deepStrictEqual(f.meta, { id: 'xyz', seq: 2, total: 3 })
            assert.deepStrictEqual([...f.bytes], [200, 201])
        })

        it('邊界: ackId 0 與 2^32-1、seq/total 0 與 2^32-1、idLen 1 與 255、酬載 0 位元組皆往返', function() {
            for (let ackId of [0, 1, 4294967295]) {
                for (let n of [0, 4294967295]) {
                    for (let idLen of [1, 255]) {
                        let id = 'a'.repeat(idLen)
                        let f = decodeFrame(encodeChunk(ackId, { id, seq: n, total: n }, new Uint8Array(0)))
                        assert.strictEqual(f.ackId, ackId)
                        assert.deepStrictEqual(f.meta, { id, seq: n, total: n })
                        assert.strictEqual(f.bytes.byteLength, 0)
                    }
                }
            }
        })

        it('編碼拒收(拋錯, 呼叫端視為未送出): id 空/過長/非ASCII/非字串、ackId 與 seq 與 total 非u32整數', function() {
            let b = new Uint8Array(1)
            for (let id of ['', 'a'.repeat(256), '長', 1, null, undefined]) {
                assert.throws(() => encodeChunk(1, { id, seq: 0, total: 1 }, b), /invalid chunk/)
            }
            for (let v of [-1, 1.5, 4294967296, NaN, Infinity, '1', null, undefined]) {
                assert.throws(() => encodeChunk(v, { id: 'a', seq: 0, total: 1 }, b), /invalid chunk/)
                assert.throws(() => encodeChunk(1, { id: 'a', seq: v, total: 1 }, b), /invalid chunk/)
                assert.throws(() => encodeChunk(1, { id: 'a', seq: 0, total: v }, b), /invalid chunk/)
            }
        })

        it('編碼之ASCII界線: id含0x7f(最後一個ASCII字元)可編碼並原位元組往返, 含0x80(第一個非ASCII)拋錯', function() {
            let b = new Uint8Array(0)
            let id = 'a\x7fb'
            let u8 = encodeChunk(1, { id, seq: 0, total: 1 }, b)
            assert.strictEqual(u8[7], 0x7f) //[1][ackId×4][idLen][a][0x7f][b]
            assert.strictEqual(decodeFrame(u8).meta.id, id)
            assert.throws(() => encodeChunk(1, { id: 'a\x80b', seq: 0, total: 1 }, b), /invalid chunk/)
        })

        it('解碼拒收(回傳null): 空框、少於6位元組、idLen為0、標頭被截斷(id、seq、total各處)', function() {
            assert.strictEqual(decodeFrame(new Uint8Array(0)), null)
            assert.strictEqual(decodeFrame(new Uint8Array([1])), null)
            assert.strictEqual(decodeFrame(new Uint8Array([1, 0, 0, 0, 1])), null)
            assert.strictEqual(decodeFrame(new Uint8Array([1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1])), null) //idLen 0
            let full = encodeChunk(1, { id: 'abc', seq: 0, total: 1 }, new Uint8Array(0)) //長17
            assert.strictEqual(full.length, 17)
            for (let n = 0; n < 17; n++) {
                assert.strictEqual(decodeFrame(full.subarray(0, n)), null, `截斷至${n}`)
            }
            assert.notStrictEqual(decodeFrame(full), null)
        })

        it('Buffer池化切片(byteOffset ≠ 0)與ArrayBuffer皆正確讀值(DataView以byteOffset定位)', function() {
            let u8 = encodeChunk(77, { id: 'pool', seq: 1, total: 2 }, new Uint8Array([5, 6]))
            let pool = Buffer.alloc(100, 0xee)
            pool.set(u8, 33)
            let slice = pool.subarray(33, 33 + u8.length)
            assert.strictEqual(slice.byteOffset !== 0, true)
            let f = decodeFrame(toU8(slice))
            assert.strictEqual(f.ackId, 77)
            assert.deepStrictEqual(f.meta, { id: 'pool', seq: 1, total: 2 })
            assert.deepStrictEqual([...f.bytes], [5, 6])
            let f2 = decodeFrame(toU8(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength)))
            assert.deepStrictEqual(f2.meta, { id: 'pool', seq: 1, total: 2 })
        })

        it('id之位元組不解碼(latin1逐位元組), 非ASCII位元組之id交核心以RE_ID拒收而非在此亂碼', function() {
            let f = decodeFrame(new Uint8Array([1, 0, 0, 0, 1, 2, 0xc3, 0xa9, 0, 0, 0, 0, 0, 0, 0, 1]))
            assert.strictEqual(f.meta.id.length, 2)
            assert.deepStrictEqual([...f.meta.id].map((c) => c.charCodeAt(0)), [0xc3, 0xa9])
        })
    })

    describe('ack: [2][ackId u32][ok u8][codeLen u8][code]', function() {

        it('編碼: 成功為7位元組([2,ackId,1,0]); 失敗帶ACK碼; 手算向量', function() {
            assert.deepStrictEqual([...encodeAck(0x0a0b0c0d, true)], [2, 0x0a, 0x0b, 0x0c, 0x0d, 1, 0])
            let u8 = encodeAck(1, false, 'timeout')
            assert.deepStrictEqual([...u8.subarray(0, 7)], [2, 0, 0, 0, 1, 0, 7])
            assert.strictEqual(Buffer.from(u8.subarray(7)).toString('latin1'), 'timeout')
        })

        it('編碼不拋錯: ok為true之外一律為失敗; code非字串/空字串/過長/非ASCII取代用值, 不產生畸形框', function() {
            for (let code of [undefined, null, 5, '', 'x'.repeat(256), {}]) {
                let f = decodeFrame(encodeAck(3, false, code))
                assert.strictEqual(f.ok, false)
                assert.strictEqual(f.code, 'protocol error')
            }
            assert.strictEqual(decodeFrame(encodeAck(3, 1)).ok, false) //僅嚴格true為成功
            assert.strictEqual(decodeFrame(encodeAck(3, 'true')).ok, false)
            //含非ASCII字元之code整個取代用值(不逐字改成'?', 以免對端收到不屬詞彙之字串)
            for (let code of ['長', 'time長out', 'é']) {
                let f = decodeFrame(encodeAck(3, false, code))
                assert.strictEqual(f.ok, false)
                assert.strictEqual(f.code, 'protocol error', code)
            }
            let big = decodeFrame(encodeAck(4294967295, true))
            assert.strictEqual(big.ackId, 4294967295)
        })

        it('解碼: ackId 0與2^32-1、codeLen 0與255往返; 核心之ACK詞彙皆可往返', function() {
            for (let ackId of [0, 4294967295]) {
                let f = decodeFrame(encodeAck(ackId, false, 'x'.repeat(255)))
                assert.strictEqual(f.ackId, ackId)
                assert.strictEqual(f.code.length, 255)
            }
            for (let code of ['timeout', 'over budget', 'protocol error', 'duplicate chunk']) {
                assert.strictEqual(decodeFrame(encodeAck(1, false, code)).code, code)
            }
        })

        it('解碼拒收: 長度不等於7+codeLen(多1、少1)、ok為2、成功但codeLen不為0、少於7位元組', function() {
            let good = encodeAck(1, false, 'abc')
            assert.notStrictEqual(decodeFrame(good), null)
            assert.strictEqual(decodeFrame(good.subarray(0, good.length - 1)), null)
            assert.strictEqual(decodeFrame(new Uint8Array([...good, 0])), null)
            let bad = new Uint8Array(good)
            bad[5] = 2
            assert.strictEqual(decodeFrame(bad), null)
            assert.strictEqual(decodeFrame(new Uint8Array([2, 0, 0, 0, 1, 1, 1, 0x61])), null) //ok=1且codeLen=1
            for (let n = 0; n < 7; n++) {
                assert.strictEqual(decodeFrame(new Uint8Array(n).fill(2)), null)
            }
        })

        it('解碼拒收: 拒收(ok為0)而codeLen為0、code含高位元組(非ASCII); 兩者為違規, 不當作空碼或亂碼之拒收', function() {
            assert.strictEqual(decodeFrame(new Uint8Array([2, 0, 0, 0, 1, 0, 0])), null)
            assert.strictEqual(decodeFrame(new Uint8Array([2, 0, 0, 0, 1, 0, 1, 0x80])), null)
            assert.strictEqual(decodeFrame(new Uint8Array([2, 0, 0, 0, 1, 0, 3, 0x61, 0xe9, 0x62])), null)
            assert.strictEqual(decodeFrame(new Uint8Array([2, 0, 0, 0, 1, 0, 1, 0x7f])).code, String.fromCharCode(0x7f)) //0x7f仍為ASCII(合法位元組; 詞彙檢查歸核心)
        })
    })

    describe('控制訊框: [3][UTF-8 JSON], 整框 ≤ 16 KiB', function() {

        it('編碼: 手算向量([3] + JSON位元組); 中文欄位以UTF-8', function() {
            let u8 = encodeControl({ t: 'x' })
            assert.deepStrictEqual([...u8], [3, ...Buffer.from('{"t":"x"}')])
            let f = decodeFrame(encodeControl({ t: 'hello', v: 2, name: '中文' }))
            assert.deepStrictEqual(f.obj, { t: 'hello', v: 2, name: '中文' })
        })

        it('恰16 KiB可編解碼, +1位元組編碼拋錯、解碼為null', function() {
            let head = JSON.stringify({ t: 'a', p: '' }).length //空欄位之JSON長度
            let ok = encodeControl({ t: 'a', p: 'x'.repeat(MAX_CONTROL_BYTES - 1 - head) })
            assert.strictEqual(ok.length, MAX_CONTROL_BYTES)
            assert.notStrictEqual(decodeFrame(ok), null)
            assert.throws(() => encodeControl({ t: 'a', p: 'x'.repeat(MAX_CONTROL_BYTES - head) }), /invalid control/)
            let over = new Uint8Array(MAX_CONTROL_BYTES + 1)
            over.set(encodeControl({ t: 'a' }))
            assert.strictEqual(decodeFrame(over), null)
            let fat = new Uint8Array([3, ...Buffer.from(JSON.stringify({ t: 'a', p: 'x'.repeat(MAX_CONTROL_BYTES) }))])
            assert.strictEqual(decodeFrame(fat), null)
        })

        it('解碼拒收: 非JSON、非UTF-8、非一般物件(陣列/字串/數字/null)、缺字串t、t非字串、只有種類位元組', function() {
            let mk = (s) => new Uint8Array([3, ...Buffer.from(s)])
            for (let s of ['', '{', 'null', '[]', '"t"', '1', '{}', '{"t":1}', '{"t":null}', '{"a":"t"}', '[{"t":"x"}]']) {
                assert.strictEqual(decodeFrame(mk(s)), null, s)
            }
            assert.strictEqual(decodeFrame(new Uint8Array([3, 0xff, 0xfe, 0x7b, 0x7d])), null) //非法UTF-8
            assert.strictEqual(decodeFrame(new Uint8Array([3, 0xc3])), null) //截斷之UTF-8
            assert.strictEqual(decodeFrame(new Uint8Array([3])), null)
        })

        it('原型鍵: JSON含__proto__/constructor之欄位不污染Object.prototype, t仍須為字串', function() {
            let f = decodeFrame(new Uint8Array([3, ...Buffer.from('{"t":"a","__proto__":{"polluted":1},"constructor":{"prototype":{"p2":1}}}')]))
            assert.strictEqual(f.obj.t, 'a')
            assert.strictEqual({}.polluted, undefined)
            assert.strictEqual({}.p2, undefined)
        })

        it('編碼拒收不是「含字串t之一般物件」者: null、undefined、陣列、字串、數字、缺t、t非字串', function() {
            for (let v of [null, undefined, [], [{ t: 'x' }], 'x', 1, true, {}, { t: 1 }, { t: null }, { a: 'x' }, new Date(0), new Map([['t', 'x']]), Object.assign(new Map(), { t: 'x' }), Object.assign(() => {}, { t: 'x' })]) {
                assert.throws(() => encodeControl(v), /invalid control/)
            }
        })

        it('編碼不可序列化者拋錯(循環、BigInt)', function() {
            let a = { t: 'x' }
            a.self = a
            assert.throws(() => encodeControl(a))
            assert.throws(() => encodeControl({ t: 'x', n: 1n }))
        })
    })

    describe('未知種類與隨機位元組', function() {

        it('種類為0、4、255之框回傳null', function() {
            for (let k of [0, 4, 5, 127, 128, 255]) {
                assert.strictEqual(decodeFrame(new Uint8Array([k, 1, 2, 3, 4, 5, 6, 7, 8, 9])), null)
            }
        })

        it('隨機位元組與隨機截斷: decodeFrame不拋錯, 回傳null或合法結構', function() {
            let s = 12345
            let rnd = () => {
                s = (s * 1103515245 + 12345) & 0x7fffffff
                return s
            }
            for (let i = 0; i < 20000; i++) {
                let n = rnd() % 40
                let u8 = new Uint8Array(n)
                for (let k = 0; k < n; k++) {
                    u8[k] = rnd() & 255
                }
                if (n > 0 && i % 3 === 0) {
                    u8[0] = 1 + (rnd() % 3) //偏向合法種類
                }
                let f = decodeFrame(u8)
                assert.ok(f === null || ['chunk', 'ack', 'control'].includes(f.kind), 'unexpected result')
                if (f !== null && f.kind === 'chunk') {
                    assert.ok(Number.isInteger(f.meta.seq) && f.meta.id.length >= 1)
                }
            }
        })
    })

    describe('toU8', function() {

        it('Uint8Array(含Buffer)、ArrayBuffer、其他TypedArray與DataView取其位元組範圍; 字串、Blob、陣列、null回傳null', function() {
            let b = Buffer.from([1, 2, 3, 4])
            assert.deepStrictEqual([...toU8(b)], [1, 2, 3, 4])
            assert.deepStrictEqual([...toU8(b.subarray(1, 3))], [2, 3])
            assert.deepStrictEqual([...toU8(new Uint8Array([9, 8]).buffer)], [9, 8])
            assert.deepStrictEqual([...toU8(new Uint16Array([0x0102]))].length, 2)
            let dv = new DataView(new Uint8Array([5, 6, 7, 8]).buffer, 1, 2)
            assert.deepStrictEqual([...toU8(dv)], [6, 7])
            for (let v of ['abc', [1, 2], null, undefined, 5, {}, new Blob(['x'])]) {
                assert.strictEqual(toU8(v), null)
            }
        })

        it('不複製: 回傳之視圖與輸入共用同一ArrayBuffer', function() {
            let b = Buffer.from([1, 2, 3, 4])
            assert.strictEqual(toU8(b).buffer, b.buffer)
        })
    })

    describe('unref、safeCode', function() {

        it('safeCode: 大寫英數底線而至多40字元之code原樣, 其餘(含讀取拋錯、已撤銷之Proxy)為unknown, 不拋錯', function() {
            for (let code of ['ECONNREFUSED', 'WS_ERR_INVALID_UTF8', 'E1', 'A'.repeat(40)]) {
                assert.strictEqual(safeCode(Object.assign(new Error('x'), { code })), code)
                assert.strictEqual(safeCode({ code }), code)
            }
            let boom = Object.defineProperty(new Error('x'), 'code', {
                get() {
                    throw new Error('boom')
                },
            })
            let revoked = Proxy.revocable({}, {})
            revoked.revoke()
            let bad = ['', 'a', 'E-1', 'E 1', 'E\n', 'A'.repeat(41), 5, null, undefined, {}, ['E1'], Object('E1')]
            for (let v of [...bad.map((code) => ({ code })), null, undefined, 'E1', 5, [], new Date(0), new Map([['code', 'E1']]), Object.assign(() => {}, { code: 'E1' }), boom, revoked.proxy]) {
                assert.strictEqual(safeCode(v), 'unknown')
            }
        })

        it('unref: 呼叫計時器之unref並回傳原值; 無此函數或其拋錯者原樣回傳而不拋錯', function() {
            let n = 0
            let t = {
                unref() {
                    n += 1
                    throw new Error('boom')
                },
            }
            assert.ok(unref(t) === t)
            assert.strictEqual(n, 1)
            for (let v of [5, null, undefined, {}, { unref: 1 }]) { //瀏覽器之計時器為數字
                assert.ok(unref(v) === v)
            }
            let real = setTimeout(() => {}, 1000)
            unref(real)
            assert.strictEqual(real.hasRef(), false)
            clearTimeout(real)
        })

    })

    describe('關閉碼表(規則帳本〈關閉碼〉)', function() {

        it('五個原因之碼固定: closed 1000、disconnected by server 4001、permission denied 4002、protocol error 4003、protocol version mismatch 4004', function() {
            assert.deepStrictEqual([...CLOSE_CODES], [
                ['closed', 1000],
                ['disconnected by server', 4001],
                ['permission denied', 4002],
                ['protocol error', 4003],
                ['protocol version mismatch', 4004],
            ])
            assert.strictEqual(closeCodeOf('closed'), 1000)
            assert.strictEqual(closeCodeOf('disconnected by server'), 4001)
            assert.strictEqual(closeCodeOf('permission denied'), 4002)
            assert.strictEqual(closeCodeOf('protocol error'), 4003)
            assert.strictEqual(closeCodeOf('protocol version mismatch'), 4004)
        })

        it('表外之原因(ERR_CODES其餘詞彙與任意字串、非字串)一律為固定碼4000, 且不為1000', function() {
            assert.strictEqual(CODE_OTHER, 4000)
            let inTable = new Set(CLOSE_CODES.keys())
            let n = 0
            for (let r of Object.values(ERR_CODES)) {
                if (!inTable.has(r)) {
                    assert.strictEqual(closeCodeOf(r), 4000, r)
                    n += 1
                }
            }
            assert.ok(n >= 10, '表外詞彙應有多個')
            for (let r of ['disconnected', 'getToken failed', 'timeout', '', 'x', undefined, null, 5, {}]) {
                assert.strictEqual(closeCodeOf(r), 4000)
            }
        })

        it('反查: 表內之碼得原因, 表外(1001、1006、1009、4000、4005)回傳null', function() {
            assert.strictEqual(reasonOfCode(1000), 'closed')
            assert.strictEqual(reasonOfCode(4001), 'disconnected by server')
            assert.strictEqual(reasonOfCode(4002), 'permission denied')
            assert.strictEqual(reasonOfCode(4003), 'protocol error')
            assert.strictEqual(reasonOfCode(4004), 'protocol version mismatch')
            for (let c of [1001, 1006, 1009, 1011, 4000, 4005, 0, undefined, null, '4001']) {
                assert.strictEqual(reasonOfCode(c), null)
            }
        })

        it('表內之原因皆為核心之ERR_CODES詞彙(不自創)', function() {
            let vocab = new Set(Object.values(ERR_CODES))
            for (let r of CLOSE_CODES.keys()) {
                assert.ok(vocab.has(r), `${r} 不在 ERR_CODES`)
            }
        })
    })

    describe('常數', function() {

        it('種類位元組為1、2、3; 控制框上限16384; 標頭餘裕128', function() {
            assert.strictEqual(KIND_CHUNK, 1)
            assert.strictEqual(KIND_ACK, 2)
            assert.strictEqual(KIND_CONTROL, 3)
            assert.strictEqual(MAX_CONTROL_BYTES, 16384)
            assert.strictEqual(MAX_FRAME_EXTRA, 128)
        })

        it('chunkBytes下限16384 + 餘裕128 ≥ 控制框上限(maxPayload不使合法控制框被ws截斷)', function() {
            assert.ok(16384 + MAX_FRAME_EXTRA >= MAX_CONTROL_BYTES)
        })

        it('資料片標頭(14 + idLen, id至多核心之64字元)不超過餘裕', function() {
            assert.ok(14 + 64 <= MAX_FRAME_EXTRA)
        })
    })
})
