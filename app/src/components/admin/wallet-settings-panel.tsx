'use client'
import Image from 'next/image'
import { useState } from 'react'
import { CreditCard, Save, UploadCloud, X } from 'lucide-react'
import toast from 'react-hot-toast'
import { getWalletSettingsAction } from '@/lib/admin/read-client'
import { saveWalletSettingsAction } from '@/lib/actions/wallet-settings'
import type { WalletMethod, WalletSetting } from '@/lib/kiosk/wallet-settings'
import { useAdminData } from './use-admin-data'
import DataStatus from './data-status'

export function WalletSettingsPanel() {
  const state = useAdminData(getWalletSettingsAction,60000)
  const [draft,setDraft] = useState<WalletSetting[] | null>(null)
  const [files,setFiles] = useState<Partial<Record<WalletMethod,File>>>({})
  const [removed,setRemoved] = useState<Partial<Record<WalletMethod,boolean>>>({})
  const [busy,setBusy] = useState(false)
  const accounts = draft ?? state.data?.accounts ?? []
  const change = (method:WalletMethod, patch:Partial<WalletSetting>) => setDraft(accounts.map(account=>account.method===method?{...account,...patch}:account))
  const save = async (event:React.FormEvent<HTMLFormElement>) => {
    event.preventDefault(); setBusy(true)
    try {
      const form = new FormData()
      form.set('accounts',JSON.stringify(accounts.map(({method,name,number,enabled})=>({method,name,number,enabled}))))
      for (const method of ['gcash','maya'] as const) {
        if (files[method]) form.set(method+'-qr',files[method]!)
        if (removed[method]) form.set(method+'-remove-qr','true')
      }
      const result = await saveWalletSettingsAction(form)
      if (!result.ok) { toast.error(result.error); return }
      setDraft(null); setFiles({}); setRemoved({}); await state.refresh()
      toast.success('Payment accounts updated for customer ordering.')
    } catch { toast.error('Payment settings could not be saved. Your edits are kept.') }
    finally { setBusy(false) }
  }
  return <section className="ref-settings-card ref-wallet-settings">
    <div className="ref-section-heading"><div><h2><CreditCard size={22}/>Online payment accounts</h2><p>Customers pay online with GCash or Maya. Save changes here to update the ordering screens automatically.</p></div><DataStatus {...state}/></div>
    <form onSubmit={save}>
      <div className="ref-wallet-grid">{accounts.map(account=><fieldset key={account.method} disabled={busy} className="ref-wallet-card">
        <legend>{account.method==='gcash'?'GCash':'Maya'}</legend>
        <label className="ref-wallet-enabled"><input type="checkbox" checked={account.enabled} onChange={e=>change(account.method,{enabled:e.target.checked})}/>Accept payments with this wallet</label>
        <label className="field">Account name<input value={account.name} maxLength={120} required={account.enabled} onChange={e=>change(account.method,{name:e.target.value})} placeholder="Name shown in the payment app"/></label>
        <label className="field">Mobile wallet number<input value={account.number} maxLength={20} type="tel" onChange={e=>change(account.method,{number:e.target.value})} placeholder="09xx xxx xxxx"/></label>
        <label className="ref-wallet-upload"><UploadCloud size={18}/>Upload payment QR<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{
          const file=e.target.files?.[0]
          if(file){if(file.size>1024*1024){toast.error('Choose a QR image under 1 MB.');return}setFiles(current=>({...current,[account.method]:file}));setRemoved(current=>({...current,[account.method]:false}))}
          e.target.value=''
        }}/></label>
        {files[account.method]?<p className="ref-setting-help">New QR selected: {files[account.method]!.name}</p>:account.qrImage&&!removed[account.method]?<Image src={account.qrImage} width={150} height={150} alt={account.method+' payment QR'} unoptimized className="ref-wallet-qr"/>:<p className="ref-setting-help">No QR image uploaded. Customers can use the account number.</p>}
        {(files[account.method]||account.qrImage&&!removed[account.method])&&<button type="button" className="ref-wallet-remove" onClick={()=>{setRemoved(current=>({...current,[account.method]:true}));setFiles(current=>{const next={...current};delete next[account.method];return next})}}><X size={14}/>Remove QR</button>}
        <p className="ref-setting-help">Provide a number, a QR image, or both. Check the recipient details before enabling the wallet.</p>
      </fieldset>)}</div>
      <button className="button button-primary ref-wallet-save" disabled={busy||!accounts.length}><Save size={17}/>{busy?'Saving…':'Save payment accounts'}</button>
      <p className="ref-setting-help">Saved on this shop server and shared by its customer ordering pages. Open customer checkouts refresh payment details every 30 seconds and when brought back into focus.</p>
    </form>
  </section>
}
