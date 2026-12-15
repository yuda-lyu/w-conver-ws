import { spawn } from 'child_process'
import { fileURLToPath } from 'url'


//事件等待之上限(毫秒), 逾時視為失敗; 環境變數TEST_WAIT_MS可縮短(跑修前版之紅燈紀錄時, 避免每案等滿)
const DEFAULT_WAIT_MS = Number(process.env.TEST_WAIT_MS) > 0 ? Number(process.env.TEST_WAIT_MS) : 15000


//子行程之登記, 供測試結束時回驗無殘留
let all = new Set()
process.on('exit', function () {
    for (let c of all) {
        try {
            c.proc.kill()
        }
        catch (err) {}
    }
})


//isPidAlive, 該PID是否仍存在
export function isPidAlive(pid) {
    try {
        process.kill(pid, 0)
        return true
    }
    catch (err) {
        return err.code === 'EPERM'
    }
}


//gonePids, 已結束且於結束事件當下確認該PID已不存在者(Windows之PID會很快被重用, 故不於事後才查PID)
let gonePids = new Set()


//isGone, 該子行程是否已結束且無殘留
export function isGone(pid) {
    return gonePids.has(pid)
}


/**
 * 以子行程執行test/tools下之腳本(srvChild.mjs、cliChild.mjs), 以每行一個JSON之stdout收集其事件
 *
 * 子行程之事件以waitFor依事件同步, 不以固定延時; 結束以quit(送quit命令, 子行程自行process.exit(0))
 *
 * @param {String} script 腳本檔名, 如'srvChild.mjs'
 * @param {Object} config 以環境變數傳入之設定
 * @returns {Object} { pid, events, exited, alive(), waitFor(pred, ms), count(pred), send(cmd), quit(), stderr() }
 */
export function spawnChild(script, config = {}, extraEnv = {}) {
    let file = fileURLToPath(new URL(script, import.meta.url))
    let proc = spawn(process.execPath, [file], {
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, CHILD_CONFIG: JSON.stringify(config), ...extraEnv },
    })
    let events = []
    let waiters = []
    let buf = ''
    let err = ''
    let state = { alive: true, code: null, signal: null }
    let rec = { proc }
    all.add(rec)
    proc.stdin.on('error', function () {})
    proc.stdout.on('data', function (d) {
        buf += d.toString()
        let ls = buf.split(/\r?\n/)
        buf = ls.pop()
        for (let l of ls) {
            if (l === '') {
                continue
            }
            let o = null
            try {
                o = JSON.parse(l)
            }
            catch (e) {
                o = { ev: 'raw', line: l }
            }
            events.push(o)
        }
        waiters.slice().forEach((w) => w())
    })
    proc.stderr.on('data', function (d) {
        err += d.toString()
    })
    let exited = new Promise((resolve) => {
        proc.on('exit', function (code, signal) {
            state.alive = false
            state.code = code
            state.signal = signal
            if (!isPidAlive(proc.pid)) {
                gonePids.add(proc.pid)
            }
            waiters.slice().forEach((w) => w())
            resolve({ code, signal })
        })
    })

    //waitFor, 等到出現符合條件之事件(含已出現者), 子行程提前結束或逾時即reject
    function waitFor(pred, ms = DEFAULT_WAIT_MS) {
        return new Promise((resolve, reject) => {
            let t = null
            let chk = () => {
                let e = events.find(pred)
                if (e) {
                    done()
                    resolve(e)
                    return
                }
                if (!state.alive) {
                    done()
                    reject(new Error(`child exited(code=${state.code}) before event; stderr=${err.slice(0, 400)}`))
                }
            }
            let done = () => {
                clearTimeout(t)
                waiters = waiters.filter((w) => w !== chk)
            }
            t = setTimeout(() => {
                done()
                reject(new Error(`waitFor timeout; events=${JSON.stringify(events.slice(-8))}; stderr=${err.slice(0, 400)}`))
            }, ms)
            waiters.push(chk)
            chk()
        })
    }

    //waitNth, 等到符合條件之事件累計超過n筆, 回傳第n筆(0起算); 用於「某動作之後新出現之事件」, n為動作前之筆數
    async function waitNth(pred, n, ms = DEFAULT_WAIT_MS) {
        await waitFor(() => events.filter(pred).length > n, ms)
        return events.filter(pred)[n]
    }

    return {
        pid: proc.pid,
        events,
        exited,
        alive: () => state.alive,
        waitFor,
        waitNth,
        count: (pred) => events.filter(pred).length,
        stderr: () => err,
        send: (cmd) => {
            proc.stdin.write(JSON.stringify(cmd) + '\n')
        },
        //quit, 要求子行程自行結束(離開碼0); 逾時則強制結束並reject
        quit: async () => {
            if (!state.alive) {
                all.delete(rec)
                return { code: state.code, signal: state.signal }
            }
            proc.stdin.write('{"cmd":"quit"}\n')
            let t = null
            let r = await Promise.race([
                exited,
                new Promise((resolve) => {
                    t = setTimeout(() => resolve(null), 10000)
                }),
            ])
            clearTimeout(t)
            all.delete(rec)
            if (r === null) {
                proc.kill()
                await exited
                throw new Error('child did not quit in time')
            }
            return r
        },
        //kill, 強制結束自己起之子行程
        kill: async () => {
            if (state.alive) {
                proc.kill()
                await exited
            }
            all.delete(rec)
        },
    }
}
