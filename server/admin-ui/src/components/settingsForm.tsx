import { useState } from 'react'
import { Check } from 'lucide-react'
import { Button, FormError } from './ui'

function equalDraftValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b)
  }
  return false
}

export function useDraft<T extends object>(defaults: T, setError: (message: string) => void) {
  const [changes, setChanges] = useState<Partial<T>>({})
  const dirty = (Object.keys(changes) as Array<keyof T>).some(key => !equalDraftValue(changes[key], defaults[key]))

  function edit<K extends keyof T>(key: K, value: T[K]) {
    setError('')
    setChanges(current => {
      const next = { ...current, [key]: value }
      if (equalDraftValue(value, defaults[key])) delete next[key]
      return next
    })
  }

  function editMany(patch: Partial<T>) {
    setError('')
    setChanges(current => {
      const next = { ...current }
      for (const key of Object.keys(patch) as Array<keyof T>) {
        const value = patch[key] as T[typeof key]
        if (equalDraftValue(value, defaults[key])) delete next[key]
        else next[key] = value
      }
      return next
    })
  }

  function reset() {
    setChanges({})
    setError('')
  }

  return { draft: { ...defaults, ...changes }, dirty, edit, editMany, reset }
}

export function SaveBar({ dirty, error, pending, reset, label }: {
  dirty: boolean; error: string; pending: boolean; reset: () => void; label: string
}) {
  return <>
    <FormError message={error} />
    <div className="save-bar">
      {dirty && <Button className="secondary" disabled={pending} onClick={reset}>还原</Button>}
      <Button type="submit" className="primary" disabled={!dirty || pending}>
        <Check size={15} />{pending ? '正在保存…' : label}
      </Button>
    </div>
  </>
}
