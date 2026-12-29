import { localDateKey } from '../../src/shared/text'
import { dayOffset } from '../../src/renderer/features/workbench/calendar'
import { expect, type Page } from '@playwright/test'
import { uuidv7 } from '../../src/shared/ids'
import { extractPlainTextFromDoc, type ProseMirrorNode, type RichBlockDoc } from '../../src/shared/contracts/editor'
import { body, capture, command, modifier, saved, studio, test, title, welcome } from './desktop'

const end = modifier === 'Meta' ? 'Meta+ArrowDown' : 'Control+End'
const richTitle = '让笔记彼此连接'

const text = (value: string): ProseMirrorNode => ({ type: 'text', text: value })
const paragraph = (...content: ProseMirrorNode[]): ProseMirrorNode => ({ type: 'paragraph', content })
const heading = (value: string): ProseMirrorNode => ({ type: 'heading', attrs: { level: 2 }, content: [text(value)] })

async function richNote(page: Page) {
  const { architecture, source, doc } = await page.evaluate(async title => {
    const { documents } = window.hjmnote
    const tree = await documents.listTree()
    const architecture = tree.find(d => d.title === '知识库架构')!
    const guide = await documents.get(tree.find(d => d.title === '双链与块引用')!.id)
    const source = guide!.blocks.find(block => block.plainText.startsWith('从一篇笔记'))!
    const doc = await documents.create({ title, icon: 'pen', tagNames: ['知识管理', '笔记'], isFavorite: true })
    await documents.create({ title: '卡片笔记的索引方法', parentId: doc.id, icon: 'book',
      plainText: '给每张卡片一个明确的主题，索引里保留它与其他卡片的关系。' })
    await documents.create({ title: '阅读摘录与批注', parentId: doc.id, icon: 'link',
      plainText: '摘录原文时，记下作者、页码和自己的问题。' })
    return { architecture, source, doc }
  }, richTitle)
  const blocks: ProseMirrorNode[] = [
    heading('一条线索，两个方向'),
    paragraph(text('为每一次跳转留下来路。在 '),
      { type: 'wikiLink', attrs: { targetTitle: architecture.title, targetDocId: architecture.id } },
      text(' 中，页面是节点，引用是它们之间的路径。')),
    { type: 'callout', attrs: { icon: 'Lightbulb', tone: 'note' }, content: [
      paragraph(text('写下连接的理由。几个月后重读笔记时，这句话会帮你找回当时的思路。'))
    ] },
    { type: 'toggleBlock', attrs: { title: '什么时候用块引用？', collapsed: true }, content: [
      paragraph(text('只需要引用其中一段时，让原文保留在它最初的位置。'))
    ] },
    heading('沿着引用，找到相邻的笔记'),
    { type: 'codeBlock', attrs: { language: 'typescript' }, content: [
      text('const neighbors = links.filter(link => link.from === note.id)\nconst related = new Set(neighbors.map(link => link.to))')
    ] },
    paragraph(text('如果每两篇笔记间只连一条无向边，最多可以有 '),
      { type: 'mathInline', attrs: { latex: 'E = \\frac{n(n-1)}{2}' } }, text(' 条连接。')),
    { type: 'taskList', content: [
      { type: 'taskItem', attrs: { checked: true }, content: [paragraph(text('整理阅读摘录，给核心概念加上双链'))] },
      { type: 'taskItem', attrs: { checked: false }, content: [paragraph(text('在局部图谱里寻找值得追问的新线索'))] }
    ] },
    { type: 'transclusionCard', attrs: { targetBlockId: source.id } },
    paragraph()
  ]
  const content: RichBlockDoc = {
    type: 'doc', content: blocks.map(block => ({ ...block, attrs: { ...block.attrs, blockId: uuidv7() } }))
  }
  await page.evaluate(input => window.hjmnote.editor.saveRichContent(input),
    { docId: doc.id, content, plainText: extractPlainTextFromDoc(content) })
  await page.reload()
  await page.getByRole('treeitem', { name: richTitle }).click()
  await expect(title(page)).toHaveValue(richTitle)
  await expect(body(page).locator('.kn-excerpt')).toContainText('反向链接回来')
  return { doc, source, architecture }
}

test('rich document, live transclusion, slash command and single-row formatting toolbar', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop)
  const { doc, architecture } = await richNote(page)
  const content = body(page)
  for (const selector of ['h2', '.kn-link', '.ed-callout', '.ed-toggle', '.ed-code .hljs-keyword',
    '.katex', 'input[type=checkbox]', '.kn-excerpt']) {
    await expect(content.locator(selector).first()).toBeInViewport()
  }
  const links = await page.evaluate(id => window.hjmnote.knowledge.getBacklinks(id), architecture.id)
  expect(links.backlinks.some(item => item.sourceDocId === doc.id)).toBe(true)
  await capture(page, '01-editor-rich-warm')

  await page.keyboard.press(modifier + '+e')
  await expect(content).toHaveAttribute('contenteditable', 'true')
  await content.locator('p').filter({ hasText: '为每一次跳转' }).click()
  await page.keyboard.press(modifier === 'Meta' ? 'Meta+ArrowRight' : 'End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('/')
  const slash = page.getByRole('listbox', { name: '插入块' })
  await expect(slash.getByRole('option', { name: /二级标题/ })).toBeVisible()
  await capture(page, '02-slash-menu')
  await page.keyboard.press('Escape')
  await expect(slash).toHaveCount(0)
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Backspace')
  await expect(content).toHaveAttribute('contenteditable', 'true')
  const sentence = content.locator('.ed-callout p').first()
  await sentence.click()
  await page.keyboard.press(modifier === 'Meta' ? 'Meta+ArrowLeft' : 'Home')
  for (let i = 0; i < 18; i++) await page.keyboard.press('Shift+ArrowRight')
  const toolbar = page.getByRole('toolbar', { name: '文本格式' })
  await expect(toolbar).toBeVisible()
  await capture(page, '03-bubble-toolbar')
  expect((await toolbar.boundingBox())!.height).toBeCloseTo(38, 0)
  await expect(toolbar.locator('.ed-micro')).toHaveCount(0)
  await toolbar.getByRole('button', { name: '加粗' }).click()
  await expect(sentence.locator('strong')).toContainText('写下连接的理由')
  await page.keyboard.press(end)
  await page.keyboard.type('/callout')
  await expect(slash.getByRole('option')).toHaveCount(1)
  await page.keyboard.press('Enter')
  await expect(content.locator('.ed-callout')).toHaveCount(2)
  await page.keyboard.insertText('记录下一个问题。')
  await content.getByRole('button', { name: '展开内容' }).click()
  await expect(content.locator('.ed-toggle-body')).toContainText('最初的位置')
  await content.locator('input[type=checkbox]').last().check()
  await saved(page)
  const persisted = await page.evaluate(id => window.hjmnote.documents.get(id), doc.id)
  expect(JSON.stringify(persisted!.content)).toContain('"bold"')
  expect(persisted!.content.content.find(n => n.type === 'taskList')?.content?.[1]?.attrs?.checked).toBe(true)
})

test('local image upload, asset protocol, lightbox and reload', async ({ desktop: { page } }) => {
  await expect(title(page)).toHaveValue(welcome)
  await page.keyboard.press(modifier + '+n')
  await title(page).fill('本地附件')
  await title(page).press('Enter')
  await expect(body(page)).toBeFocused()
  await page.locator('input[type=file]').setInputFiles({
    name: 'pixel.png', mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64')
  })
  const image = body(page).locator('.ed-image img')
  await expect(image).toHaveJSProperty('naturalWidth', 1)
  const [asset] = await page.evaluate(() => window.hjmnote.assets.list())
  expect(asset!.url).toBe('hjm-asset://' + asset!.id)
  await expect(image).toHaveAttribute('src', asset!.url)
  expect(await page.evaluate(id => window.hjmnote.assets.get(id), asset!.id)).toEqual(asset)
  await body(page).getByRole('button', { name: '放大图片' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.keyboard.press('Escape')
  await saved(page)
  await page.reload()
  await expect(title(page)).toHaveValue('本地附件')
  await expect(image).toHaveJSProperty('naturalWidth', 1)
})

test('split workbench mirrors edits and restores daily tabs, date navigation and proportions', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop, 1660)
  const today = localDateKey()
  const dates = [-2, -4, -6, -9, -10, -14].map(delta => dayOffset(today, delta))
  await page.evaluate(async ({ today, dates }) => {
    const { workbench, documents } = window.hjmnote
    for (const date of dates) await workbench.openOrCreateDaily(date)
    const diary = await workbench.openOrCreateDaily(today)
    await documents.update(diary.id, { plainText: [
      '## 今日记录',
      '早上沿河散步时，想起上周读到的一句话。回到桌前，把它和旧笔记放在一起，才发现两段文字在回答同一个问题。',
      '## 想法与灵感',
      '从 [[灵感收集箱]] 里挑一个问题，试着用自己的话重写。', '',
      '> 如果只能给明天的自己留下一条线索，我会选哪一条？',
      '## 明日计划',
      '- [x] 整理散步途中的语音笔记',
      '- [ ] 为读书会挑选三段摘录',
      '- [ ] 回顾这一周新建立的双链'
    ].join('\n') })
  }, { today, dates })
  await page.reload()
  await expect(title(page)).toHaveValue(welcome)
  await command(page, '向右分屏')
  const panes = page.locator('.wb-leaf')
  await expect(panes).toHaveCount(2)
  await expect(panes.last()).toHaveAttribute('data-active', 'true')
  await expect(panes.first().locator('.wb-strip')).toHaveCSS('opacity', '0.82')
  await expect(panes.first().locator('.wb-content')).toHaveCSS('opacity', '1')
  const colors = await page.locator('.ed-content').evaluateAll(els => els.map(el => getComputedStyle(el).color))
  expect(colors).toHaveLength(2)
  expect(colors[0]).toBe(colors[1])
  await page.getByRole('button', { name: '展开日记日历' }).click()
  await page.locator('.wb-date[aria-current=date]').click()
  await expect(title(page)).toHaveValue(today)
  await expect(page.getByRole('region', { name: '近期日记' })).toContainText(today)
  await expect(page.getByRole('tree').getByRole('treeitem', { name: today })).toHaveCount(0)
  await expect(panes.first().locator('.page-title')).toHaveValue(welcome)
  await expect(body(page)).toContainText('沿河散步')
  await expect(page.getByRole('navigation', { name: '日记导航' })).toBeVisible()
  await expect(page.locator('.wb-day-dot').first()).toBeVisible()
  await capture(page, '04-split-workbench-daily')

  await page.getByRole('button', { name: '前一天' }).click()
  await expect(title(page)).toHaveValue(dayOffset(today, -1))
  await page.getByRole('button', { name: '后一天' }).click()
  await expect(title(page)).toHaveValue(today)
  await page.getByRole('button', { name: '今日日记', exact: true }).click()
  await expect(panes.last().getByRole('tab', { name: today })).toHaveCount(1)
  const list = await page.evaluate(key => window.hjmnote.workbench.listDailyDates(key), today.slice(0, 7))
  expect(list.filter(day => day.dailyKey === today)).toHaveLength(1)
  const sash = page.getByRole('separator', { name: '调整左右分屏' })
  await sash.press('Shift+ArrowLeft')
  await expect(sash).toHaveAttribute('aria-valuenow', '40')
  await page.reload()
  await expect(sash).toHaveAttribute('aria-valuenow', '40')
  await expect(title(page)).toHaveValue(today)
  await page.keyboard.press(modifier + '+Shift+[')
  await expect(title(page)).toHaveValue(welcome)
  await page.keyboard.press(modifier + '+Shift+]')
  await expect(title(page)).toHaveValue(today)
  await page.keyboard.press(modifier + '+w')
  await expect(title(page)).toHaveValue(dayOffset(today, -1))
  await command(page, '向下分屏')
  await expect(panes).toHaveCount(3)
  await expect(page.getByRole('separator', { name: '调整上下分屏' })).toBeVisible()
  await page.keyboard.press(modifier + '+e')
  await expect(body(page)).toHaveAttribute('contenteditable', 'true')
  await body(page).focus()
  await page.keyboard.press(end)
  await page.keyboard.insertText('双屏同步记录')
  await expect(panes.nth(1).locator('.ed-content')).toContainText('双屏同步记录')
  await page.keyboard.press(modifier + '+w')
  await expect(panes).toHaveCount(2)
  await command(page, '关闭分屏')
  await expect(panes).toHaveCount(1)
  await expect(title(page)).toHaveValue(welcome)
})

test('tree drag and keyboard reparenting, hover actions and empty trash confirmation', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop)
  const tree = page.getByRole('tree')
  await expect(tree.getByRole('treeitem')).toHaveCount(9)
  await expect(tree.locator('[role=treeitem][data-entity=document]')).toHaveCount(7)
  await expect(tree.locator('[role=treeitem][data-entity=database]')).toHaveCount(1)
  await expect(tree.locator('[role=treeitem][data-entity=canvas]')).toHaveCount(1)
  const inbox = tree.getByRole('treeitem', { name: '灵感收集箱' })
  const guide = tree.getByRole('treeitem', { name: '写作指南' })
  const from = (await inbox.boundingBox())!
  const to = (await guide.boundingBox())!
  await page.mouse.move(from.x + 40, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 18 })
  await expect(guide.locator('..')).toHaveAttribute('data-zone', 'inside')
  await page.mouse.up()
  await expect(inbox).toHaveAttribute('aria-level', '3')
  await expect(tree).toHaveAttribute('aria-busy', 'false')
  await inbox.press('Alt+ArrowLeft')
  await expect(inbox).toHaveAttribute('aria-level', '2')
  await expect(tree).toHaveAttribute('aria-busy', 'false')
  await page.reload()
  await expect(inbox).toHaveAttribute('aria-level', '2')
  await inbox.hover()
  await expect(inbox.locator('..').locator('.wb-tree-actions button')).toHaveCount(1)
  await tree.getByRole('button', { name: '更多操作 灵感收集箱' }).click()
  await page.getByRole('menuitem', { name: '新建子文档' }).click()
  await title(page).fill('临时摘录')
  await title(page).press('Enter')
  await expect(tree.getByRole('treeitem', { name: '临时摘录' })).toHaveAttribute('aria-level', '3')
  await inbox.hover()
  await tree.getByRole('button', { name: '更多操作 灵感收集箱' }).click()
  await page.getByRole('menuitem', { name: '移入回收站' }).click()
  await expect(inbox).toHaveCount(0)
  await command(page, '打开回收站')
  await expect(page.locator('.wb-manager-row')).toHaveCount(2)
  await page.locator('.wb-empty-trash').click()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.locator('.wb-manager-row')).toHaveCount(2)
  await page.locator('.wb-empty-trash').click()
  await page.locator('.wb-danger').filter({ hasText: '清空回收站' }).click()
  await expect(page.locator('.wb-manager')).toContainText('回收站是空的')
  await page.keyboard.press(modifier + '+w')
  await expect(title(page)).toHaveValue(welcome)
})

test('wiki, block and transclusion pickers, create from a link, live edits across panes', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop)
  await page.keyboard.press(modifier + '+n')
  await title(page).fill('散步时的想法')
  await title(page).press('Enter')
  const content = body(page)
  await expect(content).toBeFocused()
  await page.keyboard.insertText('回到 [[知识库架构')
  const pages = page.getByRole('listbox', { name: '搜索页面' })
  await expect(pages.getByRole('option').first()).toContainText('知识库架构')
  await page.keyboard.press('Enter')
  await expect(content.getByRole('link', { name: '知识库架构' })).toBeVisible()
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('((植物画成')
  const blocks = page.getByRole('listbox', { name: '搜索内容块' })
  await expect(blocks.getByRole('option').first()).toContainText('灵感收集箱')
  await page.keyboard.press('Enter')
  await expect(content.locator('.kn-ref')).toContainText('植物画成')
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('!((路上听到')
  await expect(blocks.getByRole('option').first()).toContainText('路上听到')
  await page.keyboard.press('Enter')
  await expect(content.locator('.kn-excerpt')).toContainText('路上听到')
  await page.keyboard.press(end)
  await page.keyboard.insertText('[[城市植物图鉴')
  await pages.getByRole('option', { name: /新建页面/ }).click()
  await expect(page.getByRole('treeitem', { name: '城市植物图鉴' })).toBeVisible()
  await saved(page)
  await page.keyboard.press(modifier + '+Shift+r')
  const inactive = page.locator('.wb-leaf[data-active=false]')
  await expect(inactive.locator('.kn-excerpt')).toContainText('路上听到')
  await content.getByRole('button', { name: '跳转到来源块' }).click()
  await expect(title(page)).toHaveValue('灵感收集箱')
  await page.getByRole('tab', { name: '连接', exact: true }).click()
  await expect(page.locator('.kn-source-title')).toContainText('散步时的想法')
  await page.keyboard.press(modifier + '+e')
  await content.locator('p').filter({ hasText: '路上听到' }).click()
  await page.keyboard.press(modifier === 'Meta' ? 'Meta+ArrowRight' : 'End')
  await page.keyboard.insertText('今天看到了银杏。')
  await saved(page)
  await expect(inactive.locator('.kn-excerpt')).toContainText('今天看到了银杏')
  await inactive.locator('.kn-link').filter({ hasText: '城市植物图鉴' }).click()
  await expect(title(page)).toHaveValue('城市植物图鉴')
  await expect(page.locator('.kn-source-title')).toContainText('散步时的想法')
})

async function network(page: Page) {
  return page.evaluate(async () => {
    const { documents } = window.hjmnote
    const tree = await documents.listTree()
    const architecture = tree.find(d => d.title === '知识库架构')!
    const parentId = tree.find(d => d.title === '灵感收集箱')!.id
    const notes: [string, string, string][] = [
      ['卡片笔记法', '知识管理', '用自己的话写下 [[阅读摘录]]，再通过 [[双链与块引用]] 连接观点。'],
      ['阅读摘录', '阅读', '回看 [[写作指南]]，为 [[灵感收集箱]] 添上一条索引。'],
      ['主题阅读', '阅读', '把 [[阅读摘录]] 按照问题组织，参考 [[卡片笔记法]]。'],
      ['书架与书目', '阅读', '用 [[多维数据库]] 整理一本书的作者、主题和 [[阅读摘录]]。'],
      ['阅读地图', '阅读', '把 [[主题阅读]] 和 [[书架与书目]] 连起来。'],
      ['晨间写作', '写作', '打开 [[灵感收集箱]]，挑出昨天留下的 [[阅读摘录]]。'],
      ['长文的结构', '写作', '借助 [[写作指南]] 检查段落，回到 [[卡片笔记法]] 找到依据。'],
      ['写作工作流', '写作', '从 [[晨间写作]] 到 [[长文的结构]]，用 [[知识库架构]] 组织素材。'],
      ['专注与节奏', '写作', '建立 [[晨间写作]] 的习惯，也要记得定期 [[每周回顾]]。'],
      ['每周回顾', '规划', '重读 [[灵感收集箱]] 和 [[写作工作流]]，更新 [[阅读地图]]。'],
      ['项目管理', '规划', '把 [[每周回顾]] 的行动项放进 [[多维数据库]]。'],
      ['年度计划', '规划', '以 [[项目管理]] 和 [[阅读地图]] 为线索开始。'],
      ['笔记的生命周期', '知识管理', '在 [[知识库架构]] 中，从收集到归档都要保留来源。'],
      ['索引与检索', '知识管理', '梳理 [[笔记的生命周期]]，用 [[双链与块引用]] 作为第二条检索路径。'],
      ['个人知识系统', '知识管理', '以 [[知识库架构]] 为起点，整理 [[索引与检索]] 和 [[卡片笔记法]]。'],
      ['离线工作区', '知识管理', '沿着 [[知识库架构]] 的目录寻找 [[个人知识系统]] 的原始资料。'],
      ['整理工作台', '规划', '将知识库架构里的常用入口加入收藏，复习 [[快捷键速查]]。']
    ]
    for (const [title, tag, plainText] of notes) {
      await documents.create({ title, parentId, icon: tag === '阅读' ? 'book' : tag === '写作' ? 'pen' : 'layers',
        tagNames: [tag], plainText })
    }
    return architecture.id
  })
}

test('linked and unlinked mentions, two-hop graph, live conversion, high-DPI canvas and dark theme', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop, 1580)
  const id = await network(page)
  await page.reload()
  await page.getByRole('treeitem', { name: '知识库架构' }).click()
  await page.getByRole('button', { name: '收起 灵感收集箱' }).click()
  await command(page, '查看反向链接与提及')
  const local = page.getByRole('application', { name: '局部知识图谱' })
  await expect(local).toBeVisible()
  await expect(page.locator('.kn-source-title').filter({ hasText: welcome })).toBeVisible()
  const mention = page.locator('.kn-mention').filter({ hasText: '整理工作台' })
  await expect(mention).toBeVisible()
  await mention.hover()
  await mention.getByRole('button', { name: '转为双链' }).click()
  await expect(mention).toHaveCount(0)
  const linked = page.locator('.kn-source-title').filter({ hasText: '整理工作台' })
  await expect(linked).toBeVisible()
  const result = await page.evaluate(id => window.hjmnote.knowledge.getBacklinks(id), id)
  expect(result.backlinks.some(row => row.sourceTitle === '整理工作台')).toBe(true)
  await linked.click()
  await expect(title(page)).toHaveValue('整理工作台')
  await body(page).locator('.kn-link').filter({ hasText: '知识库架构' }).click()
  await expect(title(page)).toHaveValue('知识库架构')
  const collapse = page.getByRole('button', { name: '收起 灵感收集箱' })
  if (await collapse.count()) await collapse.click()
  await page.getByRole('button', { name: '2 跳' }).click()
  await page.getByRole('button', { name: '在主视图打开全局图谱' }).click()
  const graph = page.getByRole('application', { name: '全局知识图谱' })
  await expect(graph).toBeVisible()
  await expect(local).toBeVisible()
  await expect(page.getByRole('button', { name: '2 跳' })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: '图谱设置' }).click()
  await page.getByRole('switch', { name: '孤立节点' }).click()
  await page.getByRole('button', { name: '图谱设置' }).click()
  await expect(page.locator('.kn-stats')).toContainText(/([2-9]\d) 节点/)
  for (const canvas of [local, graph]) {
    await expect.poll(() => canvas.evaluate(el => (el as HTMLCanvasElement).width / el.clientWidth)).toBeGreaterThanOrEqual(2)
  }
  // Sample actual renderer frame intervals while the force layout is settling.
  const fps = await page.evaluate(() => new Promise<number>(resolve => {
    const times: number[] = []
    const tick = (time: number) => {
      times.push(time)
      if (times.length === 61) resolve(60_000 / (time - times[0]!))
      else requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }))
  test.info().annotations.push({ type: 'graph-raf', description: fps.toFixed(1) + ' fps' })
  console.log('Graph viewport RAF:', fps.toFixed(1), 'fps')
  await capture(page, '05-knowledge-graph-warm')
  await command(page, '深邃暗黑')
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'deep-obsidian')
  await page.getByRole('button', { name: '图谱设置' }).click()
  await page.getByRole('switch', { name: '标签节点' }).click()
  await page.getByRole('button', { name: '图谱设置' }).click()
  await page.keyboard.press(modifier + '+i')
  await expect(page.locator('.inspector-frame')).toHaveCSS('width', '0px')
  await expect(local).toHaveCount(0)
  await page.waitForTimeout(1000)
  await capture(page, '06-knowledge-graph-dark')
  const zoom = page.locator('.kn-zoom output')
  const percent = await zoom.textContent()
  await page.getByRole('button', { name: '放大', exact: true }).click()
  await expect(zoom).not.toHaveText(percent!)
  await page.getByRole('button', { name: '适应视图' }).click()
  await page.getByRole('textbox', { name: '搜索图谱' }).fill('无匹配的节点名')
  await expect(page.getByRole('button', { name: '清除筛选' })).toBeVisible()
  await page.getByRole('button', { name: '清除筛选' }).click()
  await expect(page.locator('.kn-stats')).toContainText(/([2-9]\d) 节点/)
  await graph.press('ArrowRight')
  await graph.press('Enter')
  await expect(title(page)).toHaveValue('知识库架构')
  await page.keyboard.press(modifier + '+g')
  await expect(graph).toBeVisible()
  await expect(page.getByRole('tab', { name: '知识图谱', exact: true })).toHaveCount(1)
})

test('template preview, creation, custom templates, sidebar and daily default', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop, 1460, 950)
  const modal = page.getByRole('dialog', { name: '模板库' })
  const preview = modal.getByRole('article', { name: '模板预览' })
  const tree = page.getByRole('tree')
  await page.getByRole('button', { name: '模板库', exact: true }).click()
  await expect(modal.getByRole('option')).toHaveCount(4)
  await modal.getByRole('option', { name: '读书笔记' }).click()
  await expect(preview).toContainText('摘录与思考')
  await capture(page, '10-templates-modal')
  await modal.getByRole('textbox', { name: '搜索模板' }).fill('会议')
  await expect(modal.getByRole('option')).toHaveCount(1)
  await expect(preview).toContainText('核心结论')
  await modal.getByRole('button', { name: '设为日记默认模板' }).click()
  await expect(modal.getByRole('button', { name: '取消日记默认模板' })).toBeEnabled()
  await modal.getByRole('button', { name: '使用此模板创建' }).click()
  await expect(title(page)).toHaveValue('会议纪要')
  await expect(body(page).locator('h2')).toHaveCount(4)
  await expect(body(page).locator('input[type=checkbox]')).toHaveCount(2)
  await expect(tree.getByRole('treeitem', { name: '会议纪要' })).toHaveCount(1)
  await body(page).locator('p').first().click()
  await page.keyboard.press(end)
  await page.keyboard.press('Enter')
  await page.keyboard.insertText('整理评审材料')
  await command(page, '将当前文档存为模板')
  const name = modal.getByRole('textbox', { name: '模板名称' })
  await expect(name).toBeFocused()
  await name.fill('设计评审')
  await name.press('Enter')
  await expect(preview).toContainText('整理评审材料')
  await expect(modal.getByRole('option')).toHaveCount(5)
  await page.keyboard.press('Escape')
  await expect(modal).toHaveCount(0)
  await expect(tree).not.toContainText('设计评审')
  await page.keyboard.press(modifier + '+n')
  await page.getByRole('button', { name: '使用模板', exact: true }).click()
  await expect(modal.getByRole('option')).toHaveCount(5)
  await modal.getByRole('option', { name: '设计评审' }).press('Enter')
  await expect(title(page)).toHaveValue('设计评审')
  await expect(body(page)).toContainText('整理评审材料')
  await expect(body(page).locator('h2')).toHaveCount(4)
  await command(page, '打开模板库')
  await expect(modal).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(modal).not.toBeVisible()
  await page.keyboard.press(modifier + '+Shift+d')
  await page.getByRole('button', { name: '后一天' }).click()
  await expect(title(page)).toHaveValue(dayOffset(localDateKey(), 1))
  await expect(body(page)).toContainText('核心结论')
  await expect(body(page)).not.toContainText('整理评审材料')
  await tree.getByRole('treeitem', { name: '写作指南' }).hover()
  await tree.getByRole('button', { name: '更多操作 写作指南' }).click()
  await page.getByRole('menuitem', { name: '存为模板' }).click()
  await name.fill('写作副本')
  await name.press('Enter')
  await expect(preview).toContainText('从一行文字开始')
})

test('independent reading positions, moving a tab between panes and keeping a fresh draft', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop, 1560, 780)
  const text = Array.from({ length: 26 }, (_, i) =>
    '## 第 ' + (i + 1) + ' 节\n\n' + '沿着脚下的路走到港口，人们在这里交换书籍，谈论远方。'.repeat(3)).join('\n\n')
  await page.evaluate(plainText => window.hjmnote.documents.create({ title: '海边的图书馆', plainText }), text)
  await page.reload()
  await expect(title(page)).toHaveValue(welcome)
  await page.getByRole('treeitem', { name: '海边的图书馆' }).click()
  await expect(title(page)).toHaveValue('海边的图书馆')
  await page.keyboard.press(modifier + '+Shift+r')
  const panes = page.locator('.wb-leaf')
  await expect(panes).toHaveCount(2)
  const left = panes.first().locator('.stage-scroll')
  const right = panes.last().locator('.stage-scroll')
  await expect(right.locator('h2')).toHaveCount(26)
  await left.evaluate(el => { el.scrollTop = 440 })
  await right.evaluate(el => { el.scrollTop = 1270 })
  await expect(left).toHaveJSProperty('scrollTop', 440)
  await expect(right).toHaveJSProperty('scrollTop', 1270)
  await page.getByRole('treeitem', { name: '写作指南' }).click()
  await expect(title(page)).toHaveValue('写作指南')
  await page.keyboard.press(modifier + '+Shift+[')
  await expect(title(page)).toHaveValue('海边的图书馆')
  await expect(right).toHaveJSProperty('scrollTop', 1270)
  await expect(left).toHaveJSProperty('scrollTop', 440)
  await page.keyboard.press(modifier + '+n')
  await title(page).fill('港口书单')
  await title(page).press('Enter')
  await expect(body(page)).toBeFocused()
  await page.keyboard.insertText('先读第一本，再写读后感。')
  const tab = page.getByRole('tab', { name: '港口书单' })
  await tab.dragTo(panes.first().getByRole('tab', { name: welcome }))
  await expect(panes.first().getByRole('tab', { name: '港口书单' })).toHaveAttribute('aria-selected', 'true')
  await expect(panes.last().getByRole('tab', { name: '港口书单' })).toHaveCount(0)
  await expect(body(page)).toContainText('再写读后感')
  await page.reload()
  await expect(title(page)).toHaveValue('港口书单')
  await expect(body(page)).toContainText('先读第一本')
})

test('welcome actions and desktop formatting shortcuts coexist with the inspector and read mode', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop)
  for (const label of ['快速切换', '命令面板', '全局搜索']) {
    await body(page).getByRole('link', { name: label }).click()
    await expect(page.getByRole('dialog', { name: label })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
  }
  await body(page).getByRole('link', { name: '新建文档' }).click()
  await expect(title(page)).toHaveValue('')
  await title(page).fill('行内标记')
  await title(page).press('Enter')
  await expect(body(page)).toBeFocused()
  await page.keyboard.insertText('Draft')
  await page.keyboard.press(modifier === 'Meta' ? 'Shift+Meta+ArrowLeft' : 'Shift+Home')
  const toolbar = page.getByRole('toolbar', { name: '文本格式' })
  await toolbar.getByRole('button', { name: '斜体' }).hover()
  await expect(toolbar.locator('kbd').filter({ hasText: '⇧⌘I' })).toHaveCSS('opacity', '1')
  await page.keyboard.press(modifier + '+Shift+i')
  await expect(body(page).locator('em')).toHaveText('Draft')
  await page.keyboard.press(modifier + '+Shift+i')
  await page.keyboard.press(modifier + '+Shift+e')
  await expect(body(page).locator('code')).toHaveText('Draft')
  await page.keyboard.press(modifier + '+i')
  await expect(page.locator('.inspector-frame')).toHaveCSS('width', '0px')
  await expect(body(page)).toHaveAttribute('contenteditable', 'true')
  await page.keyboard.press(modifier + '+e')
  await expect(body(page)).toHaveAttribute('contenteditable', 'false')
  await expect(toolbar).toHaveCount(0)
  await page.reload()
  await expect(body(page).locator('code')).toHaveText('Draft')
  await expect(body(page)).toHaveAttribute('aria-readonly', 'true')
  await body(page).press('Enter')
  await expect(body(page)).toHaveAttribute('aria-readonly', 'false')
  await expect(body(page)).toBeFocused()
  await page.keyboard.press(modifier + '+e')
  await expect(body(page)).toHaveAttribute('aria-readonly', 'true')
  await page.getByRole('button', { name: '编辑正文' }).click()
  await expect(body(page)).toBeFocused()
})

test('block drag and keyboard moves preserve block IDs, table editing and local Mermaid previews', async ({ desktop }) => {
  const { page } = desktop
  await studio(desktop)
  await page.keyboard.press(modifier + '+n')
  await title(page).fill('排版和图解')
  await title(page).press('Enter')
  const content = body(page)
  await expect(content).toBeFocused()
  for (const text of ['收集资料', '整理笔记', '完成初稿']) {
    await page.keyboard.insertText(text)
    await page.keyboard.press('Enter')
  }
  const paragraphs = content.locator(':scope > p')
  await expect(paragraphs).toHaveCount(4)
  await saved(page)
  const stored = () => page.evaluate(async () => {
    const { documents } = window.hjmnote
    const item = (await documents.listTree()).find(doc => doc.title === '排版和图解')!
    return (await documents.get(item.id))!.blocks.map(block => [block.plainText, block.id])
  })
  const before = await stored()
  const first = paragraphs.first()
  await first.hover()
  const handle = page.getByRole('button', { name: '块操作与拖动' })
  await expect(handle).toBeVisible()
  const a = (await handle.boundingBox())!
  const b = (await paragraphs.nth(2).boundingBox())!
  await page.mouse.move(a.x + 8, a.y + 10)
  await page.mouse.down()
  await page.mouse.move(b.x + 26, b.y + b.height - 2, { steps: 18 })
  await expect(page.locator('.ed-beam')).toBeVisible()
  await page.mouse.up()
  await expect(paragraphs.nth(2)).toHaveText('收集资料')
  await paragraphs.nth(2).click()
  await page.keyboard.press('Alt+Shift+ArrowUp')
  await expect(paragraphs.nth(1)).toHaveText('收集资料')
  await saved(page)
  expect((await stored())[1]).toEqual(before[0])
  await paragraphs.last().click()
  await command(page, '流程图表')
  const diagram = content.getByRole('img', { name: 'Mermaid 图表' })
  await expect(diagram).toBeVisible()
  await expect.poll(() => diagram.evaluate(el => (el as HTMLImageElement).naturalWidth)).toBeGreaterThan(0)
  await content.getByRole('button', { name: '源码' }).click()
  const source = content.getByRole('textbox', { name: 'Mermaid 源码' })
  await source.fill('flowchart LR\n A[收集] --> B[整理] --> C[初稿]')
  await content.getByRole('button', { name: '预览' }).click()
  await expect.poll(() => diagram.evaluate(el => decodeURIComponent(el.getAttribute('src')!))).toContain('初稿')
  await content.locator(':scope > p').last().click()
  await page.keyboard.type('/table')
  await page.keyboard.press('Enter')
  const table = content.getByRole('table')
  await expect(table.locator('tr')).toHaveCount(3)
  await table.locator('td').first().click()
  await page.keyboard.insertText('文字校对')
  const tools = page.getByRole('toolbar', { name: '表格操作' })
  await tools.getByRole('button', { name: '下方插入行' }).click()
  await expect(table.locator('tr')).toHaveCount(4)
  await tools.getByRole('button', { name: '右侧插入列' }).click()
  await expect(table.locator('th')).toHaveCount(4)
  await saved(page)
  await page.reload()
  await expect(table).toContainText('文字校对')
  await expect(table.locator('tr')).toHaveCount(4)
  await expect(diagram).toBeVisible()
  await expect(content).toHaveAttribute('contenteditable', 'false')
})
