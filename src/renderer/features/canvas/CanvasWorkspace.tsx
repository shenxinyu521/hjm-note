import {
  useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type KeyboardEvent, type ReactNode, type Ref
} from 'react'
import { AnimatePresence, LayoutGroup, motion, MotionConfig } from 'motion/react'
import { Check, CircleAlert, Command, PanelsTopLeft, Plus, X } from 'lucide-react'
import {
  screenToCanvas, type CanvasApi, type CanvasDetail, type CanvasEdge, type CanvasNode, type CanvasNodeData, type CanvasPoint
} from '../../../shared/contracts/canvas'
import type { AssetRecord, SaveAssetInput } from '../../../shared/contracts/editor'
import { SPRING_SNAPPY } from '../../motion'
import { useWorkspace } from '../../stores/workspaceStore'
import { imageTypes } from '../editor/uploads'
import { useCamera } from './camera'
import { downloadCanvas, type CanvasExportFormat } from './canvasExport'
import { keyAction, useCommands, type Action } from './commands'
import { Dock, Minimap, StyleBar } from './controls'
import { DOCUMENT_MIME, FOLDER_MIME, documentCard, folderNodes, readCanvasDrop, type CanvasWorkspaceHandle } from './drops'
import { Edges, Guides } from './Edges'
import { ExportMenu } from './ExportMenu'
import { useGestures } from './gestures'
import { imageFiles, insertImages } from './images'
import { bindLockShortcut } from './lockShortcut'
import { layoutSelection, layoutTargets, type LayoutAction } from './layoutTools'
import { ExpandedCard, openDocument } from './LiveCard'
import {
  CanvasClipboard, duplicate, fitSelection, fitViewport, makeEdge, makeNode, minimumSize, movingIds, none, nudgeDelta,
  placeInView, removeSelection, reorder, resizeBounds, toggleLock, translate,
  type Selection, type Tool
} from './model'
import { NodeView } from './Nodes'
import { Palette, Picker, type CanvasCommand, type Reference } from './Picker'
import { CanvasSession } from './session'
import { Button, usePop } from './ui'
import './canvas.css'

const clipboard = new CanvasClipboard()
let clipboardVault: string | undefined
const textTarget = '[data-cv-input],input,textarea,[contenteditable]'

export interface CanvasWorkspaceProps {
  canvasId: string
  ref?: Ref<CanvasWorkspaceHandle>
  api?: CanvasApi
  session?: CanvasSession
  onOpenDocument?: (docId: string, blockId?: string) => void
  renderDocumentCard?: (docId: string) => ReactNode
  onUploadAsset?: (input: SaveAssetInput) => Promise<AssetRecord>
  registerSession?: (session: CanvasSession) => void | (() => void)
  registerCommands?: (commands: CanvasCommand[]) => void | (() => void)
}

interface BoardProps extends CanvasWorkspaceProps {
  session: CanvasSession
  detail: CanvasDetail
}

function Board({ detail, session, onOpenDocument, renderDocumentCard, onUploadAsset, registerCommands, ref }: BoardProps) {
  const stage = useRef<HTMLDivElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const upload = useRef<AbortController | null>(null)
  const { grid, world, camera, size } = useCamera(session, stage)
  const { saving, canUndo, canRedo, error } = session.snapshot()
  const [mapOpen, toggleMap] = useState(true)
  const [tool, setTool] = useState<Tool>('select')
  const [selection, select] = useState<Selection>(none)
  const [editing, setEditing] = useState<string>()
  const [expanded, expand] = useState<string>()
  const [popup, show] = useState<'picker' | 'palette'>()
  const [notice, notify] = useState<string>()
  const [uploading, setUploading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [dots, setDots] = useState(true)
  const pop = usePop()
  const vault = useWorkspace(state => state.status?.activeVault.id)
  useLayoutEffect(() => {
    if (clipboardVault !== vault) clipboard.clear()
    clipboardVault = vault
  }, [vault])
  const focusNode = useCallback((id: string) => select({ ids: [id] }), [])
  const focusEdge = useCallback((edge: string) => select({ ids: [], edge }), [])
  const focus = () => stage.current?.focus({ preventScroll: true })
  function restoreFocus(event: Event) {
    event.preventDefault()
    if (document.activeElement === document.body) focus()
  }

  useEffect(() => {
    if (document.activeElement === document.body) focus()
    return () => upload.current?.abort()
  }, [])

  const edit = useCallback((id: string) => {
    const { nodes, edges } = session.snapshot().detail!
    const node = nodes.find(item => item.id === id)
    if (node) {
      focusNode(id)
      if (node.kind.endsWith('_card')) expand(id)
      else if (!node.data.locked && node.kind !== 'image' && node.kind !== 'drawing') setEditing(id)
    } else if (edges.some(edge => edge.id === id)) {
      focusEdge(id)
      setEditing(id)
    }
  }, [session, focusNode, focusEdge])

  const finish = useCallback((id: string, text?: string) => {
    session.finishText(id, text)
    setEditing(undefined)
    if (document.activeElement?.matches('.cv-inline')) focus()
  }, [session])

  const gesture = useGestures({ stage, session, camera, tool, selection, select, activate: setTool, edit })
  const { preview, action, source, space } = gesture
  const nodes = preview.nodes ?? detail.nodes
  const byId = useMemo(() => new Map(nodes.map(node => [node.id, node])), [nodes])
  const ids = useMemo(() => new Set(preview.selected ?? selection.ids), [preview.selected, selection.ids])
  const selected = nodes.filter(node => ids.has(node.id))
  const frames = selected.filter(node => node.kind === 'frame')
  const selectedFrame = frames.length === 1 ? frames[0] : undefined
  const targetCount = useMemo(() => action || ids.size < 2 ? ids.size : layoutTargets(nodes, ids).targets.length,
    [action, nodes, ids])
  const edge = detail.edges.find(item => item.id === selection.edge)
  const reference = selected.length === 1 && selected[0]?.kind.endsWith('_card') ? selected[0] : undefined
  const card = expanded ? byId.get(expanded) : undefined
  const center = { x: size.width / 2, y: size.height / 2 }
  const centerPoint = () => screenToCanvas(center, camera.view)
  const board = () => session.snapshot().detail!
  const fit = () => camera.set(fitViewport(board().nodes, size), true)

  useLayoutEffect(() => {
    const host = stage.current?.parentElement
    if (!host || !selected.length || action || editing || popup || card) return
    return bindLockShortcut(host, () => run('lock'))
  })

  function arrange(action: LayoutAction) {
    const { nodes, edges } = board()
    session.commit({ nodes: layoutSelection(nodes, ids, action), edges })
    focus()
  }

  async function download(format: CanvasExportFormat, frameOnly: boolean) {
    const host = stage.current?.parentElement
    if (exporting || !host || (frameOnly && !selectedFrame)) return
    setExporting(true)
    notify(undefined)
    try {
      const snapshot = board()
      const { missing } = await downloadCanvas(snapshot, host, snapshot.canvas.title, format, {
        background: dots ? 'dots' : 'solid', frameId: frameOnly ? selectedFrame?.id : undefined,
        files: imageFiles(session)
      })
      if (missing) notify(`已导出，${missing} 个无法读取的来源已用文字替代`)
    } catch (reason) {
      notify(reason instanceof Error ? reason.message : '无法导出白板')
    } finally { setExporting(false) }
  }

  function drop(additions: CanvasNode[]) {
    const { nodes, edges } = board()
    gesture.reset()
    session.commit({ nodes: [...nodes, ...additions], edges })
    setTool('select')
    focusNode(additions[0]!.id)
    focus()
  }

  function dropDocument(docId: string, worldPoint: CanvasPoint) {
    drop([documentCard(session.id, board().nodes, docId, worldPoint)])
  }

  function dropFolder(folderTitle: string, childDocIds: readonly string[], worldPoint: CanvasPoint) {
    drop(folderNodes(session.id, board().nodes, folderTitle, childDocIds, worldPoint))
  }

  useImperativeHandle(ref, () => ({ dropDocument, dropFolder }))

  function eventPoint({ clientX, clientY }: { clientX: number; clientY: number }) {
    const rect = stage.current!.getBoundingClientRect()
    return screenToCanvas({ x: clientX - rect.left, y: clientY - rect.top }, camera.view)
  }

  function update(data: CanvasNodeData) {
    const { nodes, edges } = board()
    session.commit({ edges, nodes: nodes.map(node =>
      !ids.has(node.id) || node.data.locked || node.kind === 'image' || (data.shape && node.kind !== 'shape') ? node :
        { ...node, data: { ...node.data, ...data } }) })
  }

  function styleEdge(style: CanvasEdge['style']) {
    const { nodes, edges } = board()
    if (style.route && style.route === (edge?.style.route ?? 'curve')) return
    session.commit({ nodes, edges: edges.map(item =>
      item.id === edge?.id ? { ...item, style: { ...item.style, ...style } } : item) })
  }

  function insert(ref: Reference) {
    const { nodes, edges } = board()
    const card = makeNode(session.id, ref.blockId ? 'block_card' : 'document_card', centerPoint(), nodes, ref)
    const node = placeInView(card, { nodes, edges }, camera.view, size)
    session.commit({ nodes: [...nodes, node], edges })
    focusNode(node.id)
    setTool('select')
    show(undefined)
  }

  async function images(files: FileList | null, point?: CanvasPoint) {
    if (!files?.length || uploading) return
    const controller = new AbortController()
    upload.current = controller
    notify(undefined)
    setUploading(true)
    try {
      const uploadAsset = onUploadAsset ?? window.hjmnote?.assets?.save
      const ids = await insertImages(Array.from(files), point ?? centerPoint(), session, uploadAsset, controller.signal,
        point ? undefined : { view: camera.view, size })
      if (ids.length) { select({ ids }); setTool('select'); focus() }
    } catch (error) {
      if (!controller.signal.aborted) notify(error instanceof Error ? error.message : '图片保存失败')
    } finally {
      if (!controller.signal.aborted) setUploading(false)
    }
  }

  function choose(next: Tool) {
    gesture.reset()
    focus()
    if (next === 'image') { file.current?.click(); return }
    if (next === 'reference') { show('picker'); return }
    if (next !== 'select' && next !== 'connect') select(none)
    setTool(next)
  }

  function enter() {
    const { nodes, edges } = board()
    if (tool === 'shape' || tool === 'sticky' || tool === 'text' || tool === 'frame') {
      const item = placeInView(makeNode(session.id, tool, centerPoint(), nodes), { nodes, edges }, camera.view, size)
      session.commit({ nodes: [...nodes, item], edges })
      setTool('select')
      edit(item.id)
    } else if (tool === 'connect' && selected[0]) {
      const id = selected[0].id
      if (!source) gesture.arm({ id, side: 'auto' })
      else if (source.id !== id) {
        const link = makeEdge(session.id, source, { id, side: 'auto' })
        session.commit({ nodes, edges: [...edges, link] })
        choose('select')
        focusEdge(link.id)
      }
    } else if (edge) edit(edge.id)
    else if (selected.length === 1) edit(selected[0]!.id)
  }

  function run(command: Action) {
    const { nodes, edges } = board()
    switch (command) {
      case 'undo':
      case 'redo':
        gesture.reset()
        select(none)
        session[command]()
        focus()
        return
      case 'fit': return fit()
      case 'fitSelection': return camera.set(fitSelection(nodes, ids, size), true)
      case 'lock':
        if (selected.length) session.commit({ nodes: toggleLock(nodes, ids), edges })
        focus()
        return
      case 'map': return toggleMap(open => !open)
      case 'open': {
        if (!reference) return
        const { refDocId, refBlockId } = reference
        const open = onOpenDocument ?? openDocument
        if (refDocId) open(refDocId, refBlockId ?? undefined)
        else if (refBlockId) void window.hjmnote.knowledge.resolveTransclusion({ blockId: refBlockId }).then(result => {
          if (result.found) open(result.docId, refBlockId)
          else notify('原文块已移除')
        }, () => notify('暂时无法打开原文'))
        return
      }
      case 'reset': return camera.zoom(center, 1, true)
      case 'in': return camera.zoom(center, camera.view.zoom * 1.2, true)
      case 'out': return camera.zoom(center, camera.view.zoom / 1.2, true)
      case 'save': void session.flush(); return
      case 'selectAll':
        choose('select')
        select({ ids: nodes.map(n => n.id) })
        return
      case 'edit': return enter()
      case 'remove':
        if (ids.size || edge) session.commit(removeSelection({ nodes, edges }, selection))
        select({ ids: selected.filter(node => node.data.locked).map(node => node.id) })
        focus()
        return
      case 'copy':
        if (!ids.size) return
        clipboard.copy({ nodes, edges }, selection.ids)
        // A later ordinary copy/cut in the studio supersedes the private snapshot.
        document.addEventListener('copy', clipboard.clear, { once: true, capture: true })
        document.addEventListener('cut', clipboard.clear, { once: true, capture: true })
        return
      case 'paste':
      case 'duplicate': {
        const result = command === 'paste' ? clipboard.paste({ nodes, edges }, session.id) :
          duplicate({ nodes, edges }, selection.ids, 24 / camera.view.zoom)
        if (!result?.ids.length) return
        choose('select')
        session.commit(result.graph)
        select({ ids: result.ids })
        return
      }
      case 'front':
      case 'back':
        if (ids.size) session.commit({ nodes: reorder(nodes, selection.ids, command === 'front'), edges })
        return
      default: choose(command)
    }
  }

  const commands = useCommands(session.id, {
    run, canOpen: !!reference, arrange, targetCount, download, hasFrame: !!selectedFrame,
    tone: edge || selected.some(n => !n.data.locked && n.kind !== 'image') ?
      tone => edge ? styleEdge({ tone }) : update({ tone }) : undefined,
    shape: selected.some(n => !n.data.locked && n.kind === 'shape') ? shape => update({ shape }) : undefined,
    route: edge ? route => styleEdge({ route }) : undefined,
    line: edge ? property => styleEdge({ [property]: !edge.style[property] }) : undefined
  }, registerCommands)
  function keyDown(event: KeyboardEvent<HTMLElement>) {
    const el = event.target
    if (popup || card || event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 ||
      !(el instanceof Element) || el.closest(textTarget)) return
    const key = event.key
    if ((key === ' ' || key === 'Enter') && el.closest('button')) return
    if (key === 'Escape') {
      choose('select')
      select(none)
    } else if (action) return
    else if (key === ' ') gesture.setSpace(true)
    else if (key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey)) {
      if (registerCommands) return
      show('palette')
    } else if (key.startsWith('Arrow')) {
      if (event.metaKey || event.ctrlKey) return
      const { x, y } = nudgeDelta(key, event.shiftKey)
      const { nodes, edges } = board()
      if (event.altKey && selected.length === 1 && tool === 'select') {
        const node = selected[0]!
        if (!node.data.locked) {
          const rect = resizeBounds(node, 'se', { x, y }, minimumSize(node.kind), node.kind === 'image')
          session.commit({ nodes: nodes.map(n => n === node ? { ...node, ...rect } : n), edges }, 'resize:' + node.id)
        }
      } else if (selection.ids.length && tool === 'select') {
        const moved = translate(nodes, movingIds(nodes, selection.ids), { x, y })
        session.commit({ nodes: moved, edges }, 'nudge:' + selection.ids.join(','))
      } else {
        const v = camera.view
        camera.set({ x: v.x - 32 * x, y: v.y - 32 * y, zoom: v.zoom })
      }
    } else {
      const command = keyAction(event)
      if (!command || (command === 'paste' && !clipboard.available) || (command === 'copy' && !ids.size)) return
      if (command !== 'lock' || !event.repeat) run(command)
    }
    event.preventDefault()
    event.stopPropagation()
  }
  const toolHint = source ? '选择终点，或按 Esc 取消' : tool === 'connect' ? '从一个元素拖到另一个元素' :
    tool === 'pen' ? '拖动画笔，按 Esc 结束绘制' :
      tool !== 'select' && tool !== 'hand' ? '点按放置，或拖动指定大小' : undefined
  return <section className="cv-board" aria-label={detail.canvas.title || '未命名白板'} onKeyDown={keyDown}
    onCopy={event => {
      if (!ids.size || popup || card || action || !(event.target instanceof Element) || event.target.closest(textTarget)) return
      event.preventDefault()
      run('copy')
    }}
    onPaste={event => {
      if (popup || card || action || !(event.target instanceof Element) || event.target.closest(textTarget)) return
      if (event.clipboardData.files.length) {
        event.preventDefault()
        clipboard.clear()
        void images(event.clipboardData.files)
      } else if (clipboard.available) {
        event.preventDefault()
        run('paste')
      }
    }}>
    <div ref={stage} className="cv-stage" tabIndex={0} role="application" aria-label="无限画布"
      data-tool={space ? 'hand' : tool} data-action={action} {...gesture.events}
      onDoubleClick={event => {
        if (tool !== 'select' || space || event.button !== 0 || event.target !== event.currentTarget) return
        const { nodes, edges } = board()
        const note = makeNode(session.id, 'sticky', eventPoint(event), nodes)
        session.commit({ nodes: [...nodes, note], edges })
        edit(note.id)
      }}
      onDragOver={event => {
        if (event.dataTransfer.types.some(type => [DOCUMENT_MIME, FOLDER_MIME, 'Files'].includes(type))) {
          event.preventDefault()
          event.stopPropagation()
          event.dataTransfer.dropEffect = 'copy'
        }
      }}
      onDrop={event => {
        const data = event.dataTransfer
        if (!data.types.some(type => [DOCUMENT_MIME, FOLDER_MIME, 'Files'].includes(type))) return
        event.preventDefault()
        event.stopPropagation()
        const at = eventPoint(event)
        try {
          const payload = readCanvasDrop(data)
          if (!payload) void images(data.files, at)
          else if ('docId' in payload) dropDocument(payload.docId, at)
          else dropFolder(payload.folderTitle, payload.childDocIds, at)
        } catch (reason) { notify(reason instanceof Error ? reason.message : '无法插入文档') }
      }}>
      <div ref={grid} className="cv-grid" />
      <div ref={world} className="cv-world">
        <Edges edges={detail.edges} nodes={byId} active={edge?.id} editing={editing} wire={preview.wire}
          focusEdge={focusEdge} edit={edit} finish={finish} draft={session.draftText} />
        {nodes.map(node => <NodeView key={node.id} node={node} camera={camera} selected={ids.has(node.id)}
          single={ids.size === 1 && ids.has(node.id) && tool === 'select'} editing={editing === node.id}
          magnet={node.id === preview.wire?.target?.id || node.id === source?.id}
          edit={edit} finish={finish} draft={session.draftText} focusNode={focusNode} onOpenDocument={onOpenDocument} />)}
        {preview.stroke && <svg className="cv-stroke cv-ink" width="1" height="1">
          <path d={preview.stroke} stroke="currentColor" strokeWidth={3} />
        </svg>}
      </div>
      <Guides guides={preview.guides} box={preview.marquee ?? preview.draft} view={camera.view} />
      {!nodes.length && !action && tool === 'select' && <div className="cv-empty">
        <StickyHint />
      </div>}
    </div>
    <div className="cv-title">
      <PanelsTopLeft size={16} />
      <input aria-label="白板标题" value={detail.canvas.title} placeholder="未命名白板" maxLength={1024}
        onFocus={event => event.currentTarget.select()} onChange={event => session.rename(event.currentTarget.value)}
        onBlur={() => void session.flush()} onKeyDown={event => {
          if (!event.nativeEvent.isComposing && event.key === 'Enter') focus()
        }} />
      <Check size={13} aria-label="已保存" style={{ visibility: saving || error ? 'hidden' : 'visible' }} />
      <Button label="画布命令" shortcut="⌘K" onClick={() => show('palette')}><Command size={14} /></Button>
    </div>
    <ExportMenu busy={exporting} hasFrame={!!selectedFrame} dots={dots} setDots={setDots} download={download} />
    <AnimatePresence>
      {tool === 'select' && !action && !editing && !card && !popup && (!!selected.length || edge) &&
        <StyleBar key="styles" camera={camera} size={size} nodes={selected} edge={edge} all={byId}
          arrange={arrange} targetCount={targetCount} toggleLock={() => run('lock')} fitSelection={() => run('fitSelection')}
          update={update} styleEdge={styleEdge} edit={enter} copy={() => run('duplicate')} remove={() => run('remove')}
          order={front => run(front ? 'front' : 'back')} />}
      {toolHint && !action && !popup && <motion.div className="cv-hint" key="hint" {...pop}>{toolHint}</motion.div>}
    </AnimatePresence>
    <Dock active={space ? 'hand' : popup === 'picker' ? 'reference' : tool}
      canUndo={canUndo} canRedo={canRedo} choose={choose} undo={() => run('undo')} redo={() => run('redo')} />
    <Minimap nodes={nodes} camera={camera} size={size} fit={fit} open={mapOpen} toggle={() => run('map')} />
    <input ref={file} type="file" hidden multiple accept={imageTypes} aria-label="选择画布图片" onChange={event => {
      void images(event.target.files)
      event.target.value = ''
    }} />
    <AnimatePresence>
      {popup === 'picker' && <Picker key="picker" restoreFocus={restoreFocus} close={() => show(undefined)} insert={insert} />}
      {popup === 'palette' && <Palette key="commands" restoreFocus={restoreFocus} commands={commands} close={() => show(undefined)} />}
      {card && <ExpandedCard key={card.id} restoreFocus={restoreFocus} node={card} size={size} camera={camera} close={() => expand(undefined)}
        renderDocumentCard={renderDocumentCard} onOpenDocument={onOpenDocument} />}
      {(error || notice || uploading) && <motion.div className="cv-alert cv-glass" key="alert" role="status" {...pop}>
        {(error || notice) && <CircleAlert size={16} />}{error || notice || '正在保存图片…'}
        {error ? <button type="button" onClick={() => void session.flush()}>重试保存</button> :
          notice && <Button label="关闭提示" onClick={() => notify(undefined)}><X size={14} /></Button>}
      </motion.div>}
    </AnimatePresence>
  </section>
}

function StickyHint() {
  return <>
    <Plus size={22} />
    <h3>放下第一个想法</h3>
    <span>双击空白处或按 <kbd>S</kbd> 添加便签 <kbd>D</kbd> 嵌入文档或块</span>
  </>
}

function Connected(props: CanvasWorkspaceProps & { api: CanvasApi }) {
  const session = useMemo(() => props.session ?? new CanvasSession(props.api, props.canvasId),
    [props.session, props.api, props.canvasId])
  const { detail, error } = useSyncExternalStore(session.subscribe, session.snapshot)
  useEffect(() => props.registerSession?.(session), [props.registerSession, session])
  useEffect(() => {
    if (!session.snapshot().detail) void session.load()
    const save = () => { void session.flush() }
    window.addEventListener('pagehide', save)
    window.addEventListener('blur', save)
    return () => {
      save()
      window.removeEventListener('pagehide', save)
      window.removeEventListener('blur', save)
    }
  }, [session])
  return detail ? <Board {...props} session={session} detail={detail} /> :
    <div className="cv-loading" role="status">{error || '正在打开画布…'}
      {error && <button type="button" onClick={() => void session.load()}>重新加载</button>}
    </div>
}

export function CanvasWorkspace(props: CanvasWorkspaceProps) {
  const namespace = useId()
  const api = props.api ?? window.hjmnote?.canvases
  if (!api) return <div className="cv-loading" role="status">画布服务尚未连接</div>
  return <MotionConfig reducedMotion="user" transition={SPRING_SNAPPY}>
    <LayoutGroup id={namespace}>
      <Connected key={props.canvasId} {...props} api={api} />
    </LayoutGroup>
  </MotionConfig>
}
