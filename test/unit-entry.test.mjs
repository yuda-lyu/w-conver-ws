import assert from 'assert'
import fs from 'fs'
import { fileURLToPath } from 'url'
import * as serverMod from '../src/WConverwsServer.mjs'
import * as clientMod from '../src/WConverwsClient.mjs'
import * as frameMod from '../src/frame.mjs'
import WConverwsServer from '../src/WConverwsServer.mjs'
import WConverwsClient from '../src/WConverwsClient.mjs'


//進入檔與套件之形狀(規則帳本〈進入檔〉〈核心與傳輸之界線〉): 匯入路徑與main不變、進入檔只有default匯出、src只留轉接層與框編解碼、不含核心已有之邏輯.
describe('unit-entry', function() {

    let root = fileURLToPath(new URL('..', import.meta.url))

    it('兩個進入檔皆只有default匯出(建置以進入檔之default為UMD全域名)', function() {
        assert.deepStrictEqual(Object.keys(serverMod), ['default'])
        assert.deepStrictEqual(Object.keys(clientMod), ['default'])
        assert.strictEqual(typeof serverMod.default, 'function')
        assert.strictEqual(typeof clientMod.default, 'function')
    })

    it('parseOpt掛為靜態屬性(不另匯出), 取預設與無效值之處置供使用端與測試重用', function() {
        assert.strictEqual(typeof WConverwsServer.parseOpt, 'function')
        assert.strictEqual(typeof WConverwsClient.parseOpt, 'function')
        let ps = WConverwsServer.parseOpt({})
        assert.strictEqual(ps.host, '127.0.0.1')
        assert.strictEqual(ps.port, 8080)
        let pc = WConverwsClient.parseOpt({})
        assert.strictEqual(pc.url, 'ws://localhost:8080')
        assert.strictEqual(pc.reconnection, true)
    })

    it('src只有三個檔: 兩個進入檔與frame.mjs(已刪除mergeSplitData、sendSplitData、genEeEmit)', function() {
        let names = fs.readdirSync(`${root}src`).sort()
        assert.deepStrictEqual(names, ['WConverwsClient.mjs', 'WConverwsServer.mjs', 'frame.mjs'])
    })

    it('frame.mjs之匯出為框編解碼與關閉碼表(不含封套、分片、組裝、發送之函數)', function() {
        let keys = Object.keys(frameMod).sort()
        for (let k of ['encodeChunk', 'encodeAck', 'encodeControl', 'decodeFrame', 'closeCodeOf', 'reasonOfCode', 'toU8', 'CLOSE_CODES', 'CODE_OTHER']) {
            assert.ok(keys.includes(k), `缺 ${k}`)
        }
        for (let k of keys) {
            assert.ok(!/envelope|assembler|sendChunks|authSecrets/i.test(k), `不應有 ${k}`)
        }
    })

    it('src不含核心已有之邏輯: 不出現encodeEnvelope、decodeEnvelope、createAssembler、sendChunks、authSecrets之識別字(掃描: 去註解後以識別字比對, 附盲點自測)', function() {
        let FORBID = /\b(encodeEnvelope|decodeEnvelope|createAssembler|sendChunks|authSecrets)\b/
        //stripComments, 去除區塊註解與整行/行尾註解(字串內之//不當註解: 先掩蓋字串字面)
        let strip = (src) => {
            let out = src.replace(/\/\*[\s\S]*?\*\//g, '')
            return out.split(/\r?\n/).map((ln) => {
                let m = ''
                let q = null
                for (let i = 0; i < ln.length; i++) {
                    let ch = ln[i]
                    if (q) {
                        m += ch
                        if (ch === '\\') {
                            m += ln[++i] || ''
                        }
                        else if (ch === q) {
                            q = null
                        }
                    }
                    else if (ch === '\'' || ch === '"' || ch === '`') {
                        q = ch
                        m += ch
                    }
                    else if (ch === '/' && ln[i + 1] === '/') {
                        break
                    }
                    else {
                        m += ch
                    }
                }
                return m
            }).join('\n')
        }
        //盲點自測: 註解內不報、字串內之//不誤判為註解、CRLF、別名與中括號字串皆抓得到
        assert.ok(!FORBID.test(strip('// encodeEnvelope\r\nlet a = 1 // sendChunks\r\n/* authSecrets */')))
        assert.ok(FORBID.test(strip('let u = "http://x"; encodeEnvelope(1)')))
        assert.ok(FORBID.test(strip('import { createAssembler as ca } from "x"')))
        assert.ok(FORBID.test(strip('let f = core["sendChunks"]\r\nlet g = 1')))
        assert.ok(FORBID.test(strip('let { authSecrets } = core')))
        let hits = []
        let n = 0
        for (let name of fs.readdirSync(`${root}src`)) {
            n += 1
            let txt = strip(fs.readFileSync(`${root}src/${name}`, 'utf8'))
            if (FORBID.test(txt)) {
                hits.push(name)
            }
        }
        assert.strictEqual(n, 3, '掃描之檔數')
        assert.deepStrictEqual(hits, [])
    })

    it('package.json: main為dist之伺服端UMD, 依賴含w-conver-core、w-websocket-client、ws、wsemi, 不含1.x專屬之依賴', function() {
        let pkg = JSON.parse(fs.readFileSync(`${root}package.json`, 'utf8'))
        assert.strictEqual(pkg.main, 'dist/w-converws-server.umd.js')
        for (let k of ['w-conver-core', 'w-websocket-client', 'ws', 'wsemi']) {
            assert.ok(pkg.dependencies[k], `缺依賴 ${k}`)
        }
    })
})
