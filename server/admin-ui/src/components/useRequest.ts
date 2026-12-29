import { useEffect, useReducer, useRef, useState, type DependencyList } from 'react'
import { errorMessage } from '../api/adminClient'

export function useResource<T>(load: () => Promise<T>, dependencies: DependencyList) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [version, reload] = useReducer(n => n + 1, 0)

  useEffect(() => {
    let current = true
    setLoading(true)
    setError('')
    // A slow search, refresh or unmounted page may no longer own the result.
    void load().then(
      next => { if (current) setData(next) },
      (cause: unknown) => { if (current) setError(errorMessage(cause)) }
    ).finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [version, ...dependencies])

  return { data, setData, error, setError, loading, reload }
}

export function useAction() {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const locked = useRef(false)

  async function run(work: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    setPending(true)
    setError('')
    try {
      await work()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      locked.current = false
      setPending(false)
    }
  }

  return { pending, error, setError, run }
}
