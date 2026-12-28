import { z } from 'zod'

// Configure before the first shared schema is constructed. Even Zod's feature
// probe for dynamic compilation would trigger a CSP violation in the console.
z.config({ jitless: true })
