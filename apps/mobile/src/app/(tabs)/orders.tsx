import { productLabel } from '@/services/catalog-contract';
import { quoteCurrencyLabel } from '@/services/currency';
import { useCallback, useRef, useState } from 'react';
import { router, useFocusEffect } from 'expo-router';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { listOrders, orderPharmacy, orderStatusLabel, type Order } from '@/services/orders';

const closed = new Set(['COMPLETED', 'CLOSED', 'NO_PHARMACY_AVAILABLE', 'FAILED']);

export default function OrdersScreen() {
  const [orders, setOrders] = useState<Order[]>([]);
  const [cursor,setCursor]=useState<string|null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const requestId = useRef(0);

  const load = useCallback(async (next?:string) => {
    const id = ++requestId.current;
    setLoading(true);
    setError('');
    try {
      const result = await listOrders(next);
      if (requestId.current === id) {setOrders(previous=>next?[...previous,...result.items]:result.items);setCursor(result.nextCursor);}
    } catch {
      if (requestId.current !== id) return;
      if(!next){setOrders([]);setCursor(null);}
      setError('تعذر تحميل طلباتك تحققي من الاتصال وأعيدي المحاولة');
    } finally { if (requestId.current === id) setLoading(false); }
  }, []);

  useFocusEffect(useCallback(() => { void load(); return () => { ++requestId.current; setOrders([]);setCursor(null); }; }, [load]));

  const renderOrder = (order: Order) => (
    <View key={order.id} style={styles.card}>
      <ThemedText style={styles.heading}>الطلب #{order.id.slice(0, 8)}</ThemedText>
      <ThemedText style={styles.status}>{orderStatusLabel(order.status)}</ThemedText>
      <ThemedText style={styles.body}>{orderPharmacy(order)}</ThemedText>
      {order.items.map(item => <ThemedText key={item.id} style={styles.body}>{item.catalogSnapshot ? productLabel(item.catalogSnapshot) : item.medicineName} × {item.quantity}</ThemedText>)}
      {order.totalAmount != null && <ThemedText style={styles.body}>الإجمالي {order.totalAmount} {quoteCurrencyLabel(order.currency, order.currencyUnit, order.pricingCurrencyUnit)}</ThemedText>}
      <Pressable accessibilityRole="button" style={styles.button}
        onPress={() => router.push({ pathname: '/order-tracking', params: { orderId: order.id } })}>
        <ThemedText style={styles.buttonText}>متابعة الطلب</ThemedText>
      </Pressable>
    </View>
  );
  return <ThemedView style={styles.container}>
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={()=>void load()}/>}>
        <ThemedText style={styles.title}>طلباتي</ThemedText>
        <ThemedText style={styles.body}>تابعي حالة طلباتك الفعلية</ThemedText>
        {loading && <ThemedText style={styles.body}>جاري تحميل الطلبات</ThemedText>}
        {!!error && <><ThemedText style={styles.error}>{error}</ThemedText><Pressable style={styles.button} onPress={()=>void load()}><ThemedText style={styles.buttonText}>إعادة المحاولة</ThemedText></Pressable></>}
        {!loading && !error && !orders.length && <ThemedText style={styles.body}>لا توجد طلبات بعد</ThemedText>}
        {!error && <><ThemedText style={styles.heading}>الطلبات الحالية</ThemedText>{orders.filter(order => !closed.has(order.status)).map(renderOrder)}
          <ThemedText style={styles.heading}>الطلبات السابقة</ThemedText>{orders.filter(order => closed.has(order.status)).map(renderOrder)}</>}
        {cursor && <Pressable style={styles.button} onPress={()=>void load(cursor)} disabled={loading}><ThemedText style={styles.buttonText}>عرض المزيد</ThemedText></Pressable>}
      </ScrollView>
    </SafeAreaView>
  </ThemedView>;
}
const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#F1FBFD' },
  content: { padding: 20, gap: 14, paddingBottom: 36 },
  title: { fontSize: 28, fontWeight: '800', color: '#16485C', textAlign: 'right' },
  heading: { fontSize: 17, fontWeight: '700', color: '#16485C', textAlign: 'right' },
  body: { color: '#527F8C', fontSize: 14, textAlign: 'right' },
  status: { color: '#087EA4', fontWeight: '700', textAlign: 'right' },
  card: { padding: 16, borderRadius: 18, backgroundColor: 'white', borderColor: '#BDE8EF', borderWidth: 1, gap: 10 },
  button: { minHeight: 44, backgroundColor: '#087EA4', borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  buttonText: { color: 'white', fontWeight: '700' },
  error: { color: '#B91C1C', textAlign: 'right' },
});
