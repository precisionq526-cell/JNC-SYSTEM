import test from 'node:test'
import assert from 'node:assert/strict'
import {typescriptLoader} from './lib/load-typescript.mjs'
const {otherPrintQueue}=await typescriptLoader()('src/lib/printing/manual-print-state.ts')
const original={file_id:'file',printer_name:'EPSON USB',side:'all',manual_copy:1}
const input={fileId:'file',printerName:'EPSON network',side:'all',manualCopy:1,runs:[original],history:[]}

test('selecting another queue preserves the original attempt instead of allowing an unlinked duplicate',()=>{
  assert.equal(otherPrintQueue(input),'EPSON USB')
  assert.equal(otherPrintQueue({...input,printerName:'EPSON USB'}),undefined)
  assert.equal(otherPrintQueue({...input,printerName:''}),undefined)
  assert.equal(otherPrintQueue({...input,fileId:'another-file'}),undefined)
})

test('a reviewed recovery can choose its target and the newest linked run replaces the old destination',()=>{
  assert.equal(otherPrintQueue({...input,reprintOf:'reviewed-original'}),undefined)
  assert.equal(otherPrintQueue({...input,runs:[original,{...original,printer_name:'EPSON network'}]}),undefined)
})

test('legacy submission receipts and manual duplex copy/side identities are respected',()=>{
  const history=[{metadata:{fileId:'file',printerName:'EPSON USB'}}]
  assert.equal(otherPrintQueue({...input,runs:[],history}),'EPSON USB')
  const front={...original,side:'front',manual_copy:2}
  assert.equal(otherPrintQueue({...input,side:'back',manualCopy:2,runs:[front]}),undefined)
  assert.equal(otherPrintQueue({...input,side:'front',manualCopy:1,runs:[front]}),undefined)
  assert.equal(otherPrintQueue({...input,side:'front',manualCopy:2,runs:[front]}),'EPSON USB')
})
