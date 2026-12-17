export interface OrderRow {
  id: string;
  wooOrderId: number;
  number: string;
  placedAt: string;
  customer: { id: string; fullName: string; code: string } | null;
  billingName: string | null;
  isGuest: boolean;
  state: string | null;
  itemCount: number;
  lineCount: number;
  total: number;
  refundTotal: number;
  status: string;
  statusLabel: string;
  syncedAt: string | null;
  syncState: 'SYNCED' | 'UNMATCHED';
}

export interface OrderFacets {
  statuses: { value: string; label: string; count: number }[];
  states: { value: string; count: number }[];
  unmatched: number;
  range: { from: string | null; to: string | null; minTotal: number | null; maxTotal: number | null };
}

type Address = Record<string, string | undefined>;

export interface OrderDetailData {
  id: string;
  wooOrderId: number;
  number: string;
  status: string;
  statusLabel: string;
  currency: string;
  placedAt: string;
  paidAt: string | null;
  completedAt: string | null;
  syncedAt: string | null;
  total: number;
  subtotal: number | null;
  shippingTotal: number | null;
  discountTotal: number | null;
  refundTotal: number;
  paymentMethodTitle: string | null;
  isGuest: boolean;
  wooCustomerId: number | null;
  customer: { id: string; code: string; fullName: string; mobile: string | null; status: string } | null;
  billingName: string | null;
  billingPhone: string | null;
  billingPhoneDisplay: string | null;
  billingEmail: string | null;
  billingState: string | null;
  billing: Address;
  shipping: Address;
  shippingSameAsBilling: boolean;
  items: {
    id: string;
    name: string;
    sku: string | null;
    product: { id: string; name: string; sku: string | null } | null;
    variationLabel: string | null;
    quantity: number;
    price: number;
    total: number;
  }[];
  statusHistory: { status: string; label: string; at: string; source: string | null }[];
  refunds: { id: string; amount: number; reason: string | null; refundedAt: string }[];
  salesTreatment: { countedAsSale: boolean; salesStatuses: string[]; refundMode: string; text: string };
  wooAdminUrl: string | null;
}
