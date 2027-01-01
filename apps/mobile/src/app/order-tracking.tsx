import { productLabel } from '@/services/catalog-contract';
import { useCallback, useRef, useState } from 'react';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { decidePrice, getOrder, orderPharmacy, orderStatusLabel, type Order } from '@/services/orders';
import { quoteCurrencyLabel, isNewLira } from '@/services/currency';
import { CustomerPrescriptionCard } from '@/components/prescriptions/prescription-cards';
import { CustomerDeliveryCard } from '@/components/delivery/customer-delivery-card';

export default function OrderTrackingScreen() {
  const { orderId } = useLocalSearchParams<{ orderId?: string }>();
  const [order, setOrder] = useState<Order>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const requestId = useRef(0);
  const load = useCallback(async () => {
    const id = ++requestId.current;
    setLoading(true);
    setError('');
    try {
      if (!orderId) throw new Error('Missing order');
      const result = await getOrder(orderId);
      if (requestId.current === id) setOrder(result);
    } catch {
      if (requestId.current !== id) return;
      setOrder(undefined);
      setError('تعذر تحميل الطلب أو لا تملكين صلاحية عرضه');
    } finally { if (requestId.current === id) setLoading(false); }
  }, [orderId]);
  useFocusEffect(useCallback(() => { void load(); return () => { ++requestId.current; setOrder(undefined); }; }, [load]));

  const respond = async (decision: 'ACCEPT' | 'REJECT') => {
    if (!order || pending.current || order.status !== 'CUSTOMER_CONFIRMATION_PENDING') return;
    if (decision === 'ACCEPT' && (!isNewLira(order.currency, order.currencyUnit) || order.pricingCurrencyUnit !== 'NEW_LIRA')) return;
    pending.current = true;
    setBusy(true);
    setError('');
    const id = ++requestId.current;
    try { const result = await decidePrice(order.id, decision); if (requestId.current === id) setOrder(result); }
    catch {
      if (requestId.current === id) setError('تعذر تأكيد القرار حدّثي الطلب للتحقق من حالته');
    } finally { pending.current = false; setBusy(false); }
  };

  return <ThemedView style={styles.container}>
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={load}/>}>
        <ThemedText style={styles.title}>تتبع طلبك</ThemedText>
        <Pressable accessibilityRole="button" onPress={() => router.replace('/(tabs)/orders')} style={styles.secondary}>
          <ThemedText style={styles.secondaryText}>العودة إلى طلباتي</ThemedText>
        </Pressable>
        {loading && <ThemedText style={styles.body}>جاري تحميل حالة الطلب</ThemedText>}
        {!!error && <><ThemedText style={styles.error}>{error}</ThemedText><Pressable style={styles.secondary} onPress={load}><ThemedText style={styles.secondaryText}>إعادة التحميل</ThemedText></Pressable></>}
        {order && order.id === orderId && <View style={styles.card}>
          <ThemedText style={styles.heading}>{orderStatusLabel(order.status)}</ThemedText>
          <ThemedText style={styles.body}>رقم الطلب {order.id}</ThemedText>
          <ThemedText style={styles.body}>{orderPharmacy(order)}</ThemedText>
          {order.items.map(item => <View key={item.id}>
            <ThemedText style={styles.body}>{item.catalogSnapshot ? productLabel(item.catalogSnapshot) : item.medicineName} × {item.quantity}{item.totalPrice != null ? ` • ${item.totalPrice} ${quoteCurrencyLabel(order.currency, order.currencyUnit, order.pricingCurrencyUnit)}` : ''}</ThemedText>
            {item.medicationSafety?.productName ? <ThemedText style={styles.body}>المنتج الذي راجعه الصيدلي: {item.medicationSafety.productName} · {item.medicationSafety.strength} · {item.medicationSafety.dosageForm} · {item.medicationSafety.packageDescription}</ThemedText> : <ThemedText style={styles.body}>بانتظار التحقق من الدواء</ThemedText>}
            {item.medicationSafety?.decision === 'NOT_PERMITTED' && <ThemedText style={styles.error}>لا يمكن صرف هذا الصنف ضمن الخدمة</ThemedText>}
          </View>)}
          {order.totalAmount != null && <View style={styles.group}>
            <ThemedText style={styles.body}>الأدوية {order.medicineSubtotal} {quoteCurrencyLabel(order.currency, order.currencyUnit, order.pricingCurrencyUnit)}</ThemedText>
            <ThemedText style={styles.body}>التوصيل {order.deliveryFee} {quoteCurrencyLabel(order.currency, order.currencyUnit, order.pricingCurrencyUnit)}</ThemedText>
            <ThemedText style={styles.heading}>الإجمالي {order.totalAmount} {quoteCurrencyLabel(order.currency, order.currencyUnit, order.pricingCurrencyUnit)}</ThemedText>
          </View>}
          {order.status === 'CUSTOMER_CONFIRMATION_PENDING' && order.totalAmount != null && <>
            <ThemedText style={styles.body}>{isNewLira(order.currency, order.currencyUnit) && order.pricingCurrencyUnit === 'NEW_LIRA' ? 'راجعي السعر النهائي بالليرة السورية الجديدة قبل الموافقة' : 'وحدة السعر التاريخية غير مؤكدة لا يمكن الموافقة'}</ThemedText>
            <Pressable accessibilityRole="button" disabled={busy || loading || Boolean(error) || !isNewLira(order.currency, order.currencyUnit) || order.pricingCurrencyUnit !== 'NEW_LIRA'} style={styles.button} onPress={() => void respond('ACCEPT')}><ThemedText style={styles.buttonText}>الموافقة على السعر</ThemedText></Pressable>
            <Pressable accessibilityRole="button" disabled={busy || loading || Boolean(error)} style={styles.secondary} onPress={() => void respond('REJECT')}><ThemedText style={styles.secondaryText}>رفض السعر وإغلاق الطلب</ThemedText></Pressable>
          </>}
          {order.status === 'PAYMENT_PENDING' && <ThemedText style={styles.body}>الدفع الإلكتروني غير متاح حالياً ولن يتغير الطلب قبل تأكيد دفع موثوق</ThemedText>}
          <ThemedText style={styles.heading}>سجل الحالة</ThemedText>
          <ThemedText style={styles.body}>تم إرسال الطلب</ThemedText>
          {order.stateHistory?.map((row, i) => <ThemedText key={`${row.timestamp}-${i}`} style={styles.body}>{orderStatusLabel(row.newState)}</ThemedText>)}
        </View>}
        {order && order.id === orderId && (order.requiresPrescription || order.prescription) && <CustomerPrescriptionCard orderId={order.id} required={order.requiresPrescription}/>}
        {order && order.id === orderId && ['READY_FOR_PICKUP','IN_DELIVERY','DELIVERED','COMPLETED'].includes(order.status) && <CustomerDeliveryCard key={order.id} orderId={order.id}/>}
      </ScrollView>
    </SafeAreaView>
  </ThemedView>;
}
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F1FBFD' },
  content: { padding: 20, gap: 14, paddingBottom: 40 },
  title: { fontSize: 28, fontWeight: '800', color: '#16485C', textAlign: 'right' },
  heading: { fontSize: 17, fontWeight: '700', color: '#16485C', textAlign: 'right' },
  body: { color: '#527F8C', fontSize: 14, textAlign: 'right' },
  card: { padding: 16, borderRadius: 18, backgroundColor: 'white', borderColor: '#BDE8EF', borderWidth: 1, gap: 10 },
  group: { gap: 6, borderTopColor: '#BDE8EF', borderTopWidth: 1, paddingTop: 10 },
  button: { minHeight: 44, backgroundColor: '#087EA4', borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: 'white', fontWeight: '700' },
  secondary: { minHeight: 42, borderRadius: 14, borderColor: '#087EA4', borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  secondaryText: { color: '#087EA4', fontWeight: '700' },
  error: { color: '#B91C1C', textAlign: 'right' },
});
