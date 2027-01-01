import type { CatalogSnapshot } from './catalog-contract';
import { apiRequest } from './api-client';

export type Order = {
  id: string;
  status: string;
  pharmacy?: { id: string; name: string };
  items: { id: string; medicineName: string; quantity: number; status: string; unitPrice: string | null; totalPrice: string | null; catalogSnapshot?: CatalogSnapshot | null; medicationSafety?: {decision:string;productName?:string|null;strength?:string|null;dosageForm?:string|null;packageDescription?:string|null} }[];
  assignments?: { id: string; status: string; pharmacy?: { id: string; name: string } }[];
  requiresPrescription?: boolean;
  prescription?: { status: string } | null;
  deliveryAddress: string;
  medicineSubtotal?: string | null;
  deliveryFee?: string | null;
  totalAmount?: string | null;
  currency: string;
  currencyUnit?: string;
  pricingCurrencyUnit?: string | null;
  createdAt: string;
  updatedAt: string;
  stateHistory?: { previousState: string; newState: string; timestamp: string }[];
};

export const orderStatusLabels: Record<string, string> = {
  PENDING: 'بانتظار استلام الصيدلية',
  PHARMACY_REVIEWING: 'قيد مراجعة الصيدلية',
  PHARMACY_CONFIRMED: 'أكدت الصيدلية توفر الطلب',
  CUSTOMER_CONFIRMATION_PENDING: 'بانتظار موافقتك على السعر',
  PAYMENT_PENDING: 'بانتظار تأكيد الدفع',
  PAID: 'تم تأكيد الدفع',
  PHARMACY_PREPARING: 'قيد التجهيز',
  READY_FOR_PICKUP: 'جاهز للاستلام من الصيدلية',
  IN_DELIVERY: 'قيد التوصيل',
  DELIVERED: 'تم التسليم',
  COMPLETED: 'طلب مكتمل',
  CLOSED: 'طلب مغلق',
  EXCEPTION: 'تحتاج حالة الطلب إلى متابعة',
  NO_PHARMACY_AVAILABLE: 'لا توجد صيدلية متاحة',
  FAILED: 'تعذر إكمال الطلب',
};

export function orderStatusLabel(status: string) {
  return orderStatusLabels[status] ?? 'حالة غير معروفة';
}

export function orderPharmacy(order: Order) {
  return order.assignments?.find(assignment => assignment.status === 'ACTIVE')?.pharmacy?.name
    ?? order.pharmacy?.name
    ?? 'لم تُحدد الصيدلية';
}

export function listOrders(cursor?:string) {
  return apiRequest<{ items: Order[];nextCursor:string|null }>(`/orders?limit=30${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
}

export function getOrder(orderId: string) {
  return apiRequest<Order>(`/orders/${encodeURIComponent(orderId)}`);
}

export function decidePrice(orderId: string, decision: 'ACCEPT' | 'REJECT') {
  return apiRequest<Order>(`/orders/${encodeURIComponent(orderId)}/price-response`, {
    method: 'POST',
    body: JSON.stringify({ decision, ...(decision === 'ACCEPT' ? { currencyUnit: 'NEW_LIRA' } : {}) }),
  });
}
