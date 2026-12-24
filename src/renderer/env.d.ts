import type { HjmNoteApi } from '../shared/ipc'

declare global {
  interface Window { readonly hjmnote: HjmNoteApi }
}
