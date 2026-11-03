'use client'

import { Toaster } from 'react-hot-toast'

export function AppToaster() {
  return <Toaster position="top-right" toastOptions={{
    className: 'glass-card text-white border-[hsl(220,15%,20%)]',
    style: {
      background: 'hsl(222, 40%, 15%)',
      color: '#fff',
      border: '1px solid hsl(220, 15%, 20%)',
      backdropFilter: 'blur(10px)',
    },
  }} />
}
