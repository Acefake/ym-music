import variant from '@jitl/quickjs-singlefile-mjs-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'

// Only JSON crosses the VM boundary. No Electron, filesystem, cookies or host objects.
const bootstrap = `
const module = { exports: {} }
const jobs = [], pending = new Map()
const timers = new Map()
const setTimeout = (fn, delay) => {
  const id = ++seq
  timers.set(id, fn)
  return id
}
const clearTimeout = id => timers.delete(id)
let seq = 0, output
const request = config => new Promise((resolve, reject) => {
  const id = ++seq
  pending.set(id, { resolve, reject })
  jobs.push({ id, config })
})
function axios(url, config) {
  return request(typeof url === 'string' ? { ...config, url } : url)
}
axios.default = axios
axios.request = axios
axios.get = (url, config) => request({ ...config, url, method: 'get' })
axios.post = (url, data, config) => request({ ...config, url, method: 'post', data })
function require(name) {
  if (name === 'axios') return axios
  throw Error('Unsupported dependency: ' + name)
}
function complete(id, result) {
  const task = pending.get(id)
  pending.delete(id)
  if (result.bytes) result.data = new Uint8Array(result.bytes).buffer
  if (result.error) task.reject(Error(result.error))
  else task.resolve(result)
}
function invoke(method, args) {
  Promise.resolve(module.exports[method](...args)).then(
    value => { output = { value } },
    err => { output = { error: String(err.message || err) } }
  )
}
`

let engine
export const runPlugin = async(code, method, args, transport) => {
  engine ??= newQuickJSWASMModuleFromVariant(variant)
  const vm = (await engine).newContext()
  vm.runtime.setMemoryLimit(32 * 1024 * 1024)
  vm.runtime.setMaxStackSize(512 * 1024)
  let until
  vm.runtime.setInterruptHandler(() => Date.now() > until)
  const evaluate = source => {
    until = Date.now() + 1200
    const handle = vm.unwrapResult(vm.evalCode(source))
    try {
      return vm.dump(handle)
    } finally {
      handle.dispose()
    }
  }
  try {
    evaluate(bootstrap)
    evaluate('(function(module,require){' + code + '\n})(module,require)')
    evaluate('invoke(' + JSON.stringify(method) + ',' + JSON.stringify(args) + ')')
    for (let step = 0; step < 24; step++) {
      until = Date.now() + 1200
      vm.unwrapResult(vm.runtime.executePendingJobs(1024))
      const state = JSON.parse(evaluate('JSON.stringify({output, jobs: jobs.splice(0)})'))
      if (state.output?.error) throw new Error(state.output.error)
      if (state.output) return state.output.value
      if (!state.jobs.length && evaluate('timers.size')) {
        evaluate('for (const [id, fn] of timers) { timers.delete(id); fn(); break }')
        continue
      }
      if (!state.jobs.length || state.jobs.length > 12) throw new Error('Plugin request limit')
      for (const { id, config } of state.jobs) {
        const result = await transport(config).catch(err => ({ error: err.message }))
        evaluate('complete(' + Number(id) + ',' + JSON.stringify(result) + ')')
      }
    }
    throw new Error('Plugin timed out')
  } finally {
    vm.dispose()
  }
}
