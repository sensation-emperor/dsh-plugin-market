import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'

const pluginPath = process.env.DSH_PLUGIN_PATH
  || `${process.env.USERPROFILE}\\.dsh\\profiles\\desktop\\node_modules\\dsh-plugin-websearch\\index.js`

const plugin = await import(pathToFileURL(pluginPath).href)

const registeredTools = new Map()
let searchProvider = null
let fetchProvider = null
let skillProvider = null

const mockCtx = {
  skills: {
    registerProvider(fn) {
      skillProvider = fn({ invalidate() {} })
      return () => {}
    },
  },
  tools: {
    register(tool) {
      registeredTools.set(tool.name, tool)
      return () => {}
    },
  },
  effect(fn) {
    return fn()
  },
  inject(deps, cb) {
    assert.deepEqual(deps, ['web'])
    cb(mockCtx)
  },
  web: {
    registerSearchProvider(p) {
      searchProvider = p
      return () => {}
    },
    registerFetchProvider(p) {
      fetchProvider = p
      return () => {}
    },
  },
}

plugin.apply(mockCtx, { mcpUrl: 'http://127.0.0.1:8001/mcp' })

// 1. Skills provider
assert.ok(skillProvider, 'skillProvider registered')
const listedSkills = await skillProvider.list()
assert.ok(Array.isArray(listedSkills.candidates) && listedSkills.candidates.length > 0, 'skills listed')
console.log(`[PASS] dsh-plugin skills (${listedSkills.candidates.length} skills)`)

// 2. Registered tools
for (const name of ['web_search', 'fetch_page', 'fetch_pages_batch', 'navigate_page', 'deep_research']) {
  assert.ok(registeredTools.has(name), `missing tool ${name}`)
}
console.log('[PASS] dsh-plugin registered all 5 tools')

// 3. WebSearchProvider (dsh-web contract: available(), ready(), search({ query, maxResults }))
assert.ok(searchProvider, 'searchProvider registered')
assert.equal(typeof searchProvider.available, 'function', 'available() must be a function')
assert.equal(searchProvider.available(), true)
assert.equal(await searchProvider.ready(), true)

const spRes = await searchProvider.search({ query: 'OpenAI latest updates', maxResults: 5 })
assert.ok(Array.isArray(spRes.sources), 'sources must be an array')
assert.ok(spRes.sources.length > 0 && spRes.sources.length <= 5, `unexpected sources length: ${spRes.sources.length}`)
assert.equal(typeof spRes.truncated, 'boolean')
assert.ok(spRes.sources[0].url && spRes.sources[0].title !== undefined)
console.log(`[PASS] dsh-web searchProvider (${spRes.sources.length} sources)`)

// 4. WebFetchProvider (dsh-web contract: available(), fetch({ url }))
assert.ok(fetchProvider, 'fetchProvider registered')
assert.equal(typeof fetchProvider.available, 'function')
assert.equal(fetchProvider.available(), true)

const fpRes = await fetchProvider.fetch({ url: 'https://example.com' })
assert.equal(fpRes.statusCode, 200)
assert.equal(fpRes.body.kind, 'text')
assert.ok(fpRes.body.content.includes('documentation examples'))
const fpBlocked = await fetchProvider.fetch({ url: 'http://127.0.0.1:6379' })
assert.equal(fpBlocked.statusCode, 403)
assert.ok(fpBlocked.body.content.includes('blocked_private_ip'))
console.log('[PASS] dsh-web fetchProvider (HTML + SSRF 403)')

// 5. All 5 defineTool tools via MCP
const wsTool = await registeredTools.get('web_search').execute({ query: 'OpenAI news today', num_results: 4, time_range: 'week' })
assert.ok(wsTool.results.length > 0, 'web_search tool failed')
console.log(`[PASS] tool web_search (${wsTool.results.length} results)`)

const pdfTool = await registeredTools.get('fetch_page').execute({ url: 'https://arxiv.org/pdf/1706.03762', max_chars: 1500 })
assert.ok(pdfTool.content.includes('Attention Is All You Need'), 'fetch_page PDF failed')
console.log('[PASS] tool fetch_page (PDF)')

const batchTool = await registeredTools.get('fetch_pages_batch').execute({ urls: ['https://example.com', 'http://[::1]:8000'], max_chars: 1000 })
assert.equal(batchTool.results.length, 2)
assert.equal(batchTool.results[1].error, 'blocked_private_ip')
console.log('[PASS] tool fetch_pages_batch (HTML + IPv6 SSRF)')

const navTool = await registeredTools.get('navigate_page').execute({ url: 'https://example.com', actions: [{ type: 'scroll', value: 300 }] })
assert.ok(navTool.session_id && navTool.content.includes('documentation examples'))
console.log('[PASS] tool navigate_page')

const drTool = await registeredTools.get('deep_research').execute({
  topic: 'FastMCP',
  sub_queries: ['FastMCP streamable http'],
  results_per_query: 3,
  max_pages_to_read: 2,
})
assert.ok(drTool.pages.length > 0)
console.log(`[PASS] tool deep_research (${drTool.pages.length} pages)`)
