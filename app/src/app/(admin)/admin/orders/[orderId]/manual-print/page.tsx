import { AdminOrderDetail } from '@/components/admin/order-detail'

export default async function ManualPrintPage({params}:{params:Promise<{orderId:string}>}) {
  const {orderId}=await params
  return <AdminOrderDetail orderId={orderId} staffAssisted />
}
