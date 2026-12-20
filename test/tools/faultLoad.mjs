//載入「核心換成faultCore」之src模組: 以node:module之registerHooks只換掉帶'?wcvfault'之src模組對w-conver-core之匯入, 載入後即解除掛鉤
//(未帶此查詢之src模組與其他測試不受影響; frame.mjs等相對匯入仍共用)
import { registerHooks } from 'node:module'


let faultUrl = new URL('./faultCore.mjs', import.meta.url).href


//loadFaulty, name為'WConverwsServer'或'WConverwsClient', 回傳其default匯出(建構子)
async function loadFaulty(name) {
    let hook = registerHooks({
        resolve(specifier, context, nextResolve) {
            if (specifier === 'w-conver-core/src/WConvercr.mjs' && String(context.parentURL).endsWith('?wcvfault')) {
                return { url: faultUrl, shortCircuit: true }
            }
            return nextResolve(specifier, context)
        },
    })
    try {
        return (await import(`../../src/${name}.mjs?wcvfault`)).default
    }
    finally {
        hook.deregister()
    }
}


export { loadFaulty }
