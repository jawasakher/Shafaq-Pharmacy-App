import { productLabel, type CatalogSnapshot } from '@/services/catalog-contract';
import { quoteCurrencyLabel, isNewLira } from '@/services/currency';
import { useCallback, useRef, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';

import { ShafaqCard } from '@/components/ui/shafaq-card';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { apiRequest } from '@/services/api-client';
import { getCurrentUser } from '@/lib/auth';
import { orderStatusLabel } from '@/services/orders';
import { PrescriptionReviewCard } from '@/components/prescriptions/prescription-cards';

type SafetyDecision = 'UNVERIFIED' | 'NON_PRESCRIPTION' | 'PRESCRIPTION_REQUIRED' | 'NOT_PERMITTED';
type SafetyReview = { revision: number; decision: SafetyDecision; productName?: string | null; strength?: string | null; dosageForm?: string | null; packageDescription?: string | null };
type SafetyDraft = { decision: SafetyDecision; productName: string; strength: string; dosageForm: string; packageDescription: string; evidenceReference: string };
const safetyLabels: Record<SafetyDecision, string> = {
  UNVERIFIED: 'غير متحقق منه', NON_PRESCRIPTION: 'يمكن صرفه دون وصفة حسب المرجع',
  PRESCRIPTION_REQUIRED: 'يتطلب وصفة طبية', NOT_PERMITTED: 'غير مسموح ضمن الخدمة',
};
const canPrice = (item: Item) => ['NON_PRESCRIPTION', 'PRESCRIPTION_REQUIRED'].includes(item.medicationSafety?.decision ?? '');
type Item = { id: string; medicineName: string; quantity: number; status: string; unitPrice: string | null; catalogSnapshot?: CatalogSnapshot | null; medicationSafety?: SafetyReview };
type Assignment = { id: string; orderId: string; status: 'OFFERED' | 'ACTIVE'; order: { id: string; status: string; items: Item[]; totalAmount?: string | null; currency?: string; currencyUnit?: string; pricingCurrencyUnit?: string; deliveries?: { id: string; status: string }[]; } };
type QueueResponse = { success: boolean; data: { items: Assignment[] } };
type QuoteEntry = { available: boolean; price: string };

function normalizePrice(value: string) {
  return value.trim().replace(/[٠-٩]/g, c => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/٫/g, '.');
}

export default function PharmacistDashboardScreen() {
  const [offers, setOffers] = useState<Assignment[]>([]);
  const [reviewing, setReviewing] = useState<Assignment[]>([]);
  const [active, setActive] = useState<Assignment[]>([]);
  const [role, setRole] = useState<string>();
  const [drafts, setDrafts] = useState<Record<string, QuoteEntry>>({});
  const [reviews, setReviews] = useState<Record<string, SafetyDraft>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const inFlight = useRef(false);

  const loadQueue = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [incoming, accepted, activeOrders, user] = await Promise.all([
        apiRequest<QueueResponse>('/pharmacy/assignments/offers'),
        apiRequest<QueueResponse>('/pharmacy/assignments/reviewing'),
        apiRequest<QueueResponse>('/pharmacy/assignments/active'),
        getCurrentUser(),
      ]);
      if (!incoming.success || !accepted.success || !activeOrders.success) throw new Error('Queue unavailable');
      setOffers(incoming.data.items);
      setReviewing(accepted.data.items);
      setActive(activeOrders.data.items);
      setRole(user?.role);
    } catch {
      setOffers([]);
      setReviewing([]);
      setActive([]);
      setError('تعذّر تحميل الطلبات، تحقّق من الاتصال والجلسة ثم حاول مجدداً');
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { void loadQueue(); }, [loadQueue]));

  const runAction = async (action: () => Promise<void>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try { await action(); }
    catch { setError('تعذّر تنفيذ العملية، حدّث الطلبات وتحقّق من حالتها قبل إعادة المحاولة'); }
    finally { inFlight.current = false; setBusy(false); }
  };

  const accept = (offer: Assignment) => runAction(async () => {
    await apiRequest(`/pharmacy/assignments/${offer.id}/accept`, { method: 'POST' });
    setNotice('تم قبول الطلب بانتظار التحقق الدوائي والمراجعة');
    await loadQueue();
  });

  const entry = (item: Item): QuoteEntry => drafts[item.id] ?? {
    available: item.status !== 'UNAVAILABLE', price: item.unitPrice ?? '',
  };
  const changeEntry = (item: Item, changes: Partial<QuoteEntry>) =>
    setDrafts(prev => ({ ...prev, [item.id]: { ...(prev[item.id] ?? {
      available: item.status !== 'UNAVAILABLE', price: item.unitPrice ?? '',
    }), ...changes } }));

  const reviewKey = (assignment: Assignment,item: Item) => `${assignment.id}:${item.id}:${item.medicationSafety?.revision ?? 0}`;
  const safetyDraft = (assignment: Assignment,item: Item): SafetyDraft => reviews[reviewKey(assignment,item)] ?? {
    decision: 'UNVERIFIED', productName: item.catalogSnapshot?.tradeName ?? item.medicationSafety?.productName ?? '',
    strength: item.catalogSnapshot?.strength ?? item.medicationSafety?.strength ?? '', dosageForm: item.catalogSnapshot?.dosageForm ?? item.medicationSafety?.dosageForm ?? '',
    packageDescription: item.catalogSnapshot?.packageDescription ?? item.medicationSafety?.packageDescription ?? '', evidenceReference: '',
  };
  const changeSafety = (assignment: Assignment,item: Item, changes: Partial<SafetyDraft>) => setReviews(prev => ({
    ...prev, [reviewKey(assignment,item)]: { ...(prev[reviewKey(assignment,item)] ?? safetyDraft(assignment,item)), ...changes },
  }));
  const saveSafety = (assignment: Assignment, item: Item) => {
    const draft = safetyDraft(assignment,item);
    if (['NON_PRESCRIPTION','PRESCRIPTION_REQUIRED'].includes(draft.decision) &&
        [draft.productName,draft.strength,draft.dosageForm,draft.packageDescription,draft.evidenceReference].some(value=>!value.trim())) {
      setError('يجب تحديد المنتج بدقة وتوثيق المرجع قبل تأكيد التصنيف'); return;
    }
    return runAction(async () => {
      await apiRequest(`/orders/${assignment.orderId}/items/${item.id}/safety-review`, {
        method: 'POST', body: JSON.stringify({ ...draft, expectedRevision: item.medicationSafety?.revision ?? 0 }),
      });
      setReviews(prev => { const next = {...prev}; delete next[reviewKey(assignment,item)]; return next; });
      setNotice(draft.decision === 'PRESCRIPTION_REQUIRED' ? 'تم تسجيل المراجعة ويلزم اعتماد الوصفة قبل التسعير' : 'تم تسجيل قرار المراجعة الدوائية');
      await loadQueue();
    });
  };

  const quote = (assignment: Assignment) => {
    if (!isNewLira(assignment.order.currency, assignment.order.currencyUnit)) { setError('وحدة عملة الطلب غير مؤكدة'); return; }
    if (assignment.order.items.some(item=>entry(item).available && !canPrice(item))) { setError('يلزم تحقق الصيدلي من كل دواء متوفر قبل التسعير'); return; }
    const items = assignment.order.items.map(item => {
      const current = entry(item);
      const price = normalizePrice(current.price);
      return { orderItemId: item.id, available: current.available,
        ...(current.available ? { unitPrice: price.length > 0 ? Number(price) : NaN } : {}) };
    });
    if (items.some(item => item.available && (!Number.isFinite(item.unitPrice) || item.unitPrice! < 0))) {
      setError('أدخل سعراً صالحاً لكل دواء متوفر');
      return;
    }
    return runAction(async () => {
      const result = await apiRequest<{ status: string; totalAmount?: string | null; currency?: string; currencyUnit?: string; pricingCurrencyUnit?: string }>(`/orders/${assignment.orderId}/quote`, {
        method: 'POST', body: JSON.stringify({ items, currencyUnit: 'NEW_LIRA' }),
      });
      if (result.status === 'CUSTOMER_CONFIRMATION_PENDING') {
        setNotice(`تم إرسال عرض السعر بانتظار موافقة العميل${result.totalAmount != null ? ` • ${result.totalAmount} ${quoteCurrencyLabel(result.currency,result.currencyUnit,result.pricingCurrencyUnit)}` : ''}`);
        setDrafts(prev => { const next = { ...prev }; assignment.order.items.forEach(item => { delete next[item.id]; }); return next; });
      } else {
        setNotice('تم حفظ التوفر والأسعار، لكن الطلب لم يكتمل تسعيره بعد');
      }
      await loadQueue();
    });
  };

  const advance = (path: string, success: string) => runAction(async () => {
    await apiRequest(path, { method: 'POST' });
    setNotice(success);
    await loadQueue();
  });

  const transfer = (assignment: Assignment) => runAction(async () => {
    const result = await apiRequest<{ status: string }>(`/orders/${assignment.orderId}/transfer`, {
      method: 'POST', body: JSON.stringify({}),
    });
    setNotice(result.status === 'NO_PHARMACY_AVAILABLE' ? 'لا توجد صيدلية مؤهلة لاستلام الطلب' : 'تم تقديم عرض التحويل للصيدلية التالية');
    await loadQueue();
  });

  return (
    <ThemedView style={styles.container}>
      <SafeAreaView style={styles.safeArea}>
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={loading} onRefresh={loadQueue} />}>
          <View style={styles.header}>
            <ThemedText style={styles.title}>لوحة تحكم الصيدلية</ThemedText>
            <ThemedText style={styles.subtitle}>استقبال الطلبات ومراجعتها وتسعيرها</ThemedText>
          </View>
          <PrimaryButton title={loading ? 'جاري تحميل الطلبات' : 'تحديث الطلبات'} onPress={loadQueue} disabled={loading || busy} />
          {!!error && <ThemedText style={styles.error}>{error}</ThemedText>}
          {!!notice && <ThemedText style={styles.notice}>{notice}</ThemedText>}
          <View style={styles.metricsGrid}>
            <ShafaqCard variant="tinted" style={styles.metricCard}><ThemedText style={styles.metricNumber}>{offers.length}</ThemedText><ThemedText style={styles.subtitle}>طلبات واردة</ThemedText></ShafaqCard>
            <ShafaqCard variant="tinted" style={styles.metricCard}><ThemedText style={styles.metricNumber}>{reviewing.length}</ThemedText><ThemedText style={styles.subtitle}>بانتظار التسعير</ThemedText></ShafaqCard>
          </View>
          <ThemedText style={styles.heading}>الطلبات الواردة</ThemedText>
          {!loading && !error && offers.length === 0 && <ThemedText style={styles.subtitle}>لا توجد طلبات واردة حالياً</ThemedText>}
          {offers.map(offer => <ShafaqCard key={offer.id} variant="elevated" style={styles.orderCard}>
            <ThemedText style={styles.orderId}>طلب #{offer.orderId.slice(0, 8)}</ThemedText>
            {offer.order.items.map(item => <ThemedText key={item.id} style={styles.item}>{item.catalogSnapshot ? productLabel(item.catalogSnapshot) : item.medicineName} × {item.quantity}</ThemedText>)}
            <PrimaryButton title="قبول الطلب" onPress={() => { void accept(offer); }} disabled={busy || loading} />
          </ShafaqCard>)}
          <ThemedText style={styles.heading}>المراجعة والتسعير</ThemedText>
          {!loading && !error && reviewing.length === 0 && <ThemedText style={styles.subtitle}>لا توجد طلبات بانتظار التسعير</ThemedText>}
          {reviewing.map(assignment => <ShafaqCard key={assignment.id} variant="elevated" style={styles.orderCard}>
            <ThemedText style={styles.orderId}>طلب #{assignment.orderId.slice(0, 8)}</ThemedText>
            {assignment.order.items.map(item => <View key={item.id} style={styles.quoteItem}>
              <ThemedText style={styles.item}>{item.catalogSnapshot ? productLabel(item.catalogSnapshot) : item.medicineName} × {item.quantity}</ThemedText>
              <ThemedText style={styles.item}>المراجعة الدوائية: {safetyLabels[item.medicationSafety?.decision ?? 'UNVERIFIED']}</ThemedText>
              {item.medicationSafety?.productName ? <ThemedText style={styles.item}>{item.medicationSafety.productName} · {item.medicationSafety.strength} · {item.medicationSafety.dosageForm} · {item.medicationSafety.packageDescription}</ThemedText> : null}
              {role === 'PHARMACIST' && <View style={styles.reviewBox}>
                <ThemedText style={styles.item}>{item.catalogSnapshot ? 'هوية المنتج المحدد من الكتالوج ثابتة ولا يجوز استبداله يجب التحقق المستقل من وصفته وتصنيفه' : 'حدد المنتج بعد الرجوع إلى مرجع دوائي رسمي معتمد لا تعتمد على الاسم الذي كتبه العميل وحده'}</ThemedText>
                {item.catalogSnapshot && <ThemedText style={styles.item}>مرجع هوية الكتالوج {item.catalogSnapshot.sourceReference} · {item.catalogSnapshot.sourceVersion}</ThemedText>}
                {(Object.keys(safetyLabels) as SafetyDecision[]).map(decision => <Pressable key={decision} accessibilityRole="radio"
                  accessibilityState={{ checked: safetyDraft(assignment,item).decision === decision, disabled: busy }} disabled={busy}
                  onPress={() => changeSafety(assignment,item,{decision})} style={styles.toggle}>
                  <ThemedText style={styles.item}>{safetyDraft(assignment,item).decision === decision ? '◉' : '○'} {safetyLabels[decision]}</ThemedText>
                </Pressable>)}
                {(['NON_PRESCRIPTION','PRESCRIPTION_REQUIRED'].includes(safetyDraft(assignment,item).decision)) &&
                  ([['productName','اسم المنتج المؤكد',200],['strength','التركيز أو بيان عدم انطباقه',100],['dosageForm','الشكل الصيدلاني',100],['packageDescription','العبوة',100],['evidenceReference','مرجع التصنيف المعتمد دون بيانات مرضى',500]] as const).map(([field,label,maxLength]) =>
                    <TextInput key={field} accessibilityLabel={label} placeholder={label} textAlign="right" maxLength={maxLength} editable={!busy && (!item.catalogSnapshot || field === 'evidenceReference')}
                      value={safetyDraft(assignment,item)[field]} onChangeText={value=>changeSafety(assignment,item,{[field]:value})} style={styles.input}/>)}
                <PrimaryButton title="تسجيل قرار المراجعة الدوائية" disabled={busy || loading} onPress={() => void saveSafety(assignment,item)}/>
              </View>}
              {role === 'OWNER' && !canPrice(item) && <ThemedText style={styles.item}>بانتظار مراجعة صيدلي مخوّل</ThemedText>}
              <Pressable accessibilityRole="checkbox"  accessibilityState={{ checked: entry(item).available, disabled: busy }} disabled={busy}
                onPress={() => changeEntry(item, { available: !entry(item).available })} style={styles.toggle}>
                <ThemedText style={styles.item}>{entry(item).available ? '☑ متوفر' : '☐ غير متوفر'}</ThemedText>
              </Pressable>
              {entry(item).available && canPrice(item) && <TextInput accessibilityLabel={`سعر الوحدة ${item.medicineName}`} placeholder="سعر الوحدة بالليرة السورية الجديدة" keyboardType="decimal-pad"
                textAlign="right" value={entry(item).price} onChangeText={price => changeEntry(item, { price })} editable={!busy} style={styles.input} />}
            </View>)}
            {role === 'PHARMACIST' && <PrescriptionReviewCard orderId={assignment.orderId}/>}
            <PrimaryButton title="تحويل الطلب" onPress={() => void transfer(assignment)} disabled={busy || loading}/>
            <PrimaryButton title="تقديم عرض السعر" onPress={() => { void quote(assignment); }} disabled={busy || loading || !isNewLira(assignment.order.currency, assignment.order.currencyUnit) || assignment.order.items.some(item=>entry(item).available && !canPrice(item))} />
          </ShafaqCard>)}
          <ThemedText style={styles.heading}>طلبات قيد التنفيذ</ThemedText>
          {!loading && !error && !active.length && <ThemedText style={styles.subtitle}>لا توجد طلبات قيد التنفيذ</ThemedText>}
          {active.map(assignment => {
            const status = assignment.order.status;
            const delivery = assignment.order.deliveries?.[0];
            return <ShafaqCard key={assignment.id} variant="elevated" style={styles.orderCard}>
              <ThemedText style={styles.orderId}>طلب #{assignment.orderId.slice(0,8)}</ThemedText>
              <ThemedText style={styles.item}>{orderStatusLabel(status)}</ThemedText>
              {assignment.order.items.map(item => <View key={item.id}>
                <ThemedText style={styles.item}>{item.catalogSnapshot ? productLabel(item.catalogSnapshot) : item.medicineName} × {item.quantity}</ThemedText>
                {item.medicationSafety?.productName ? <ThemedText style={styles.item}>المنتج الذي راجعه الصيدلي: {item.medicationSafety.productName} · {item.medicationSafety.strength} · {item.medicationSafety.dosageForm} · {item.medicationSafety.packageDescription}</ThemedText> : <ThemedText style={styles.error}>لا يوجد تحقق دوائي مثبت</ThemedText>}
              </View>)}
              {assignment.order.totalAmount != null && <ThemedText style={styles.item}>الإجمالي {assignment.order.totalAmount} {quoteCurrencyLabel(assignment.order.currency,assignment.order.currencyUnit,assignment.order.pricingCurrencyUnit)}</ThemedText>}
              {status === 'PAID' && <PrimaryButton title="بدء تجهيز الطلب" disabled={busy || loading} onPress={() => void advance(`/orders/${assignment.orderId}/prepare`, 'بدأ تجهيز الطلب')}/>}
              {status === 'PHARMACY_PREPARING' && <PrimaryButton title="تأكيد اكتمال التجهيز" disabled={busy || loading} onPress={() => void advance(`/orders/${assignment.orderId}/ready`, 'الطلب جاهز للاستلام')}/>}
              {status === 'READY_FOR_PICKUP' && (!delivery || delivery.status === 'SEARCHING_FOR_DRIVER') && <PrimaryButton title={delivery ? "إعادة البحث عن مندوب" : "طلب مندوب التوصيل"} disabled={busy || loading} onPress={() => void advance(`/pharmacy-delivery/orders/${assignment.orderId}/dispatch`, 'تم طلب التوصيل')}/>}
              {delivery?.status === 'ARRIVED_AT_PHARMACY' && <PrimaryButton title="تأكيد تسليم الطلب للمندوب" disabled={busy || loading} onPress={() => void advance(`/pharmacy-delivery/orders/${assignment.orderId}/handover`, 'تم تأكيد تسليم الطلب للمندوب')}/>}
            </ShafaqCard>;
          })}
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F4FCFE' }, safeArea: { flex: 1 },
  scrollContent: { padding: 24, paddingBottom: 40, gap: 14 },
  header: { alignItems: 'flex-end', marginBottom: 6 },
  title: { fontSize: 22, fontWeight: '900', color: '#16485C', textAlign: 'right' },
  subtitle: { fontSize: 13, color: '#688795', textAlign: 'right' },
  heading: { fontSize: 17, fontWeight: '700', color: '#16485C', textAlign: 'right', marginTop: 6 },
  metricsGrid: { flexDirection: 'row-reverse', gap: 12 },
  metricCard: { flex: 1, alignItems: 'center', padding: 14, borderColor: '#BDE8EF' },
  metricNumber: { fontSize: 22, fontWeight: '900', color: '#087EA4' },
  orderCard: { borderColor: '#D9EEF4', gap: 12 },
  orderId: { fontSize: 16, fontWeight: '700', color: '#16485C', textAlign: 'right' },
  item: { fontSize: 14, color: '#16485C', textAlign: 'right' },
  reviewBox: { gap: 6, padding: 10, borderWidth: 1, borderColor: '#BDE8EF', borderRadius: 8 },
  quoteItem: { gap: 8, borderBottomWidth: 1, borderColor: '#D9EEF4', paddingBottom: 10 },
  toggle: { alignSelf: 'flex-end', paddingVertical: 8 },
  input: { borderWidth: 1, borderColor: '#BDE8EF', borderRadius: 8, padding: 12, color: '#16485C', backgroundColor: '#fff' },
  notice: { color: '#047857', textAlign: 'right', paddingVertical: 8 },
  error: { color: '#B91C1C', textAlign: 'right', paddingVertical: 8 },
});
