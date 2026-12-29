import './api/validation'
import { createRoot } from 'react-dom/client'
import { MotionConfig } from 'motion/react'
import { App } from './App'
import './styles/admin.css'
import './styles/operations.css'

const root = document.getElementById('root')
if (!root) throw new Error('管理台入口缺失')

createRoot(root).render(<MotionConfig reducedMotion="user"><App /></MotionConfig>)
