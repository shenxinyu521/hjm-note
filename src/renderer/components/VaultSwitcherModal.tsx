import { useState } from 'react'
import { Check, FolderOpen, FolderPlus, Library, X } from 'lucide-react'
import { useWorkspace } from '../stores/workspaceStore'
import { IconButton } from './common'
import { ModalFrame } from './Modal'

export function VaultSwitcherModal() {
  const { status, switchVault, busy, error, showModal } = useWorkspace()
  const [directory, setDirectory] = useState('')
  const [name, setName] = useState('')

  async function choose(create: boolean) {
    try {
      const path = await window.hjmnote.vault.openDirectoryDialog()
      if (!path) return
      if (create) setDirectory(path)
      else await switchVault(path, false)
    } catch {
      useWorkspace.setState({ error: '无法打开文件夹选择器，请重试' })
    }
  }

  return <ModalFrame title="切换知识库" className="vault-modal">
    <div className="dialog-heading"><Library size={20} className="text-accent" />
      <h2>{directory ? '创建知识库' : '切换知识库'}</h2>
      <IconButton label="关闭弹窗" onClick={() => showModal(null)}><X size={16} /></IconButton>
    </div>
    {directory ? <form onSubmit={event => {
      event.preventDefault()
      void switchVault(directory, true, name.trim() || undefined)
    }}>
      <label className="label" htmlFor="vault-name">知识库名称</label>
      <input autoFocus id="vault-name" className="text-field" value={name} maxLength={100}
        placeholder="默认使用文件夹名称" onChange={event => setName(event.target.value)} />
      <div className="selected-path"><FolderOpen size={15} /><span>{directory}</span></div>
      <div className="mt-5 flex justify-end gap-2">
        <button className="action" type="button" onClick={() => { setDirectory(''); showModal('vault') }}>返回</button>
        <button className="action primary" disabled={busy} type="submit">创建并打开</button>
      </div>
    </form> : <>
      <p className="mb-3 text-secondary">文档和附件保存在本机。切换前会自动保存当前更改。</p>
      <div className="vault-list">
        {status?.recentVaults.map(vault => {
          const active = status.activeVault.path === vault.path
          return <button key={vault.path} aria-current={active} disabled={busy}
            onClick={() => active ? showModal(null) : void switchVault(vault.path, false)}>
            <Library size={17} />
            <div className="min-w-0 grow">
              <strong>{vault.name}</strong>
              <div className="caption mt-1 truncate text-secondary" title={vault.path}>{vault.path}</div>
            </div>
            {active && <Check size={16} className="text-accent" />}
          </button>
        })}
      </div>
      <div className="mt-5 flex gap-2">
        <button className="action grow" disabled={busy} onClick={() => void choose(false)}>
          <FolderOpen size={15} />打开已有知识库
        </button>
        <button className="action primary grow" disabled={busy} onClick={() => void choose(true)}>
          <FolderPlus size={15} />新建知识库
        </button>
      </div>
    </>}
    {error && <p className="mt-3 text-danger" role="alert">{error}</p>}
  </ModalFrame>
}
