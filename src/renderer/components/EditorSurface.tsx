import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import type { OutlineHeading } from '../../shared/contracts/editor'
import type { DocumentDetail } from '../../shared/types'
import { InlineAiEditor } from '../features/ai/inline'
import { EmbeddedDatabaseExtension } from '../features/editor/EmbeddedDatabaseExtension'
import { BlockEditor } from '../features/editor'
import { createKnowledgeExtensions } from '../features/knowledge'
import { useCloudAiStore } from '../stores/cloudAiStore'
import { useWorkspace } from '../stores/workspaceStore'

export function useDocumentDetail(id: string) {
  const page = useWorkspace(state => state.details[id])
  const load = useWorkspace(state => state.load)
  useEffect(() => {
    if (!page) void load(id)
  }, [id, !!page, load])
  return page
}

export function RowDocument({ docId }: { docId: string }) {
  const page = useDocumentDetail(docId)
  return page ? <StudioEditor page={page} embedded /> : <p className="empty-hint">正在打开正文…</p>
}

interface Props {
  page: DocumentDetail
  active?: boolean
  embedded?: boolean
  typewriterMode?: boolean
}

function requestEdit() {
  useWorkspace.setState({ editing: true })
}

export function StudioEditor({ page, active = false, embedded = false, typewriterMode = false }: Props) {
  const id = page.id
  const { run, saveRich, savePage, navigate, createLinkedPage } = useWorkspace.getState()
  const editable = useWorkspace(state => embedded || (active && state.editing))
  const jump = useWorkspace(state => active ? state.jump : null)
  const aiSettings = useCloudAiStore(state => state.aiSettings)
  const aiEnabled = aiSettings.enabled
  const editor = useRef<Editor | null>(null)
  const [editorInstance, setEditorInstance] = useState<Editor | null>(null)
  const headings = useRef<OutlineHeading[]>([])
  const current = useRef<string | null>(null)
  const extensions = useMemo(() => [EmbeddedDatabaseExtension, ...createKnowledgeExtensions({
    docId: id, onOpenDocument: navigate, onCreateDocument: createLinkedPage,
    onError: error => useWorkspace.setState({ error })
  })], [id, navigate, createLinkedPage])
  const lineIds = useMemo(() => page.blocks.map(block => block.id), [page.blocks])

  useLayoutEffect(() => {
    if (!active) return
    useWorkspace.setState({ editor: editor.current, headings: headings.current, activeHeading: current.current })
  }, [active, id])
  useEffect(() => {
    if (!active || !jump || jump.blockId !== null) return
    editor.current?.view.dom.closest('.stage-scroll')?.scrollTo({
      top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
    })
  }, [active, jump])

  return <article aria-label={embedded ? '记录正文' : '文档内容'} className="studio-editor"
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || editable || event.key !== 'Enter' ||
        event.target !== editor.current?.view.dom) return
      event.preventDefault()
      run('edit')
    }}
    onClick={event => {
      if (embedded || editable || !editor.current || !window.getSelection()?.isCollapsed ||
        !(event.target instanceof Element) || event.target.closest('a,button,input,[role=link],.ed-database')) return
      const view = editor.current
      const position = view.view.posAtCoords({ left: event.clientX, top: event.clientY })
      useWorkspace.setState({ editing: true })
      requestAnimationFrame(() => {
        if (!view.isDestroyed) view.commands.focus(position?.pos ?? 'end', { scrollIntoView: false })
      })
    }}>
    <BlockEditor docId={id} typewriterMode={typewriterMode} editable={editable} initialContent={page.content} lineIds={lineIds}
      onRequestEdit={active && !embedded ? requestEdit : undefined}
      fallbackMarkdown={page.plainText} extraExtensions={extensions}
      onSaveRichContent={saveRich} onFlush={savePage} onUploadAsset={window.hjmnote.assets.save}
      onOpenExternalUrl={url => void window.hjmnote.window.openExternal(url)}
      onGuideAction={run} scrollToBlockId={jump?.blockId} navigationKey={jump ?? undefined}
      onEditorReady={instance => {
        const previous = editor.current
        editor.current = instance
        setEditorInstance(instance)
        if ((active || embedded) && (instance || useWorkspace.getState().editor === previous)) {
          useWorkspace.setState({ editor: instance })
        }
      }}
      onOutlineChange={next => {
        headings.current = next
        if (active && useWorkspace.getState().activeId === id) useWorkspace.setState({ headings: next })
      }}
      onActiveHeadingChange={blockId => {
        current.current = blockId
        if (active && useWorkspace.getState().activeId === id) useWorkspace.setState({ activeHeading: blockId })
      }} />
    {active && !embedded && editorInstance && window.hjmnote?.ai && <InlineAiEditor
      editor={editorInstance} enabled={aiEnabled} docTitle={page.title}
      api={window.hjmnote.ai} onStreamEvent={window.hjmnote.window.onAiStreamEvent}
      customPresets={aiSettings.customInlinePresets}
      onSavePresets={async presets => {
        const next = await window.hjmnote.ai.updateSettings({ customInlinePresets: presets })
        useCloudAiStore.getState().setAiSettings(next)
      }}
      onHandoffToAgent={({ selectionText, prompt }) => {
        useCloudAiStore.getState().handoffToAgent({
          prompt,
          context: { type: 'selection', docId: page.id, docTitle: page.title, text: selectionText }
        })
      }} />}
  </article>
}
