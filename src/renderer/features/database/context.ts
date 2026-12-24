import { createContext, useContext } from 'react'
import type {
  CellValue, DatabaseDetail, DatabaseProperty, DatabaseView, ViewConfig
} from '../../../shared/contracts/database'
import type { QueryResult } from '../../../shared/formula'
import type { DatabaseSession } from '../../../shared/formula/databaseSession'

export interface DatabaseContextValue {
  session: DatabaseSession
  detail: DatabaseDetail
  related: DatabaseDetail[]
  view: DatabaseView
  result: QueryResult
  visible: DatabaseProperty[]
  configure: (patch: ViewConfig) => void
  peek: (id: string) => void
  create: (values?: Record<string, CellValue>) => void
  manage: (field?: DatabaseProperty) => void
  openUrl?: (url: string) => void
}
export const DatabaseContext = createContext<DatabaseContextValue | null>(null)
export function useDatabase() {
  const context = useContext(DatabaseContext)
  if (!context) throw new Error('请在 DatabaseWorkspace 内使用数据库控件')
  return context
}
