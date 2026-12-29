import { useCallback, useEffect, useState } from 'react'
import type { AdminClient } from '../api/adminClient'
import { useResource } from './useRequest'

const pageSize = 20

export function usePagedList<Query extends object, Result extends { total: number }>(
  client: AdminClient, initial: Query, load: (query: Query & { page: number; pageSize: number }) => Promise<Result>
) {
  const [query, setQuery] = useState({ ...initial, page: 1 })
  const state = useResource(() => load({ ...query, pageSize }), [client, query])
  const { data, setData, loading, error } = state
  const pages = Math.max(1, Math.ceil((data?.total ?? 0) / pageSize))

  // Keep the current rows on refresh, but never show them under another filter or page.
  const change = useCallback((filters: Partial<Query>, page = 1) => {
    setData(null)
    setQuery(current => ({ ...current, ...filters, page }))
  }, [setData])

  useEffect(() => {
    if (data && query.page > pages) {
      setData(null)
      setQuery(current => ({ ...current, page: pages }))
    }
  }, [data, query.page, pages, setData])

  const pagination = { page: query.page, pages, total: data?.total, loading, error, onChange: (page: number) => change({}, page) }
  return { ...state, query, change, pagination }
}
