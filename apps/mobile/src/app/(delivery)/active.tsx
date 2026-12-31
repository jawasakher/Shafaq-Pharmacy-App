import { useCallback, useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import * as Location from 'expo-location';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { apiRequest } from '@/services/api-client';

type Trip = { id: string; status: string; pickupAddress: string; dropoffAddress: string;
  order: { id: string; deliveryFee: string; currency: string };
  cashCollection: { expectedAmount: string; status: string } | null };
const steps: Record<string, { label: string; target: string }> = {
  DRIVER_ASSIGNED: { label: 'الانطلاق إلى الصيدلية', target: 'GOING_TO_PHARMACY' },
  GOING_TO_PHARMACY: { label: 'وصلت إلى الصيدلية', target: 'ARRIVED_AT_PHARMACY' },
  PICKED_UP: { label: 'الانطلاق إلى العميل', target: 'ON_THE_WAY' },
  ON_THE_WAY: { label: 'اقتربت من العميل', target: 'ARRIVING_SOON' },
  ARRIVING_SOON: { label: 'طلب رمز الاستلام من العميل', target: 'OTP_PENDING' },
};
const labels: Record<string, string> = {
  DRIVER_ASSIGNED: 'تم تعيين السائق', GOING_TO_PHARMACY: 'في الطريق للصيدلية',
  ARRIVED_AT_PHARMACY: 'بانتظار تأكيد الصيدلية', HANDOVER_PENDING: 'جاهز للاستلام',
  PICKED_UP: 'تم الاستلام', ON_THE_WAY: 'في الطريق للعميل',
  ARRIVING_SOON: 'اقترب الوصول', OTP_PENDING: 'بانتظار رمز التسليم',
  CASH_PENDING: 'بانتظار تسوية أجرة التوصيل', EXCEPTION: 'تحتاج الرحلة إلى مراجعة',
};

export default function DeliveryActiveScreen() {
  const [trip, setTrip] = useState<Trip | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [otp, setOtp] = useState('');
  const [cash, setCash] = useState('');
  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await apiRequest<{success: boolean; data: Trip | null}>('/driver/active');
      setTrip(result.data);
    } catch { setError('تعذر جلب الرحلة يرجى إعادة المحاولة'); }
    finally { setLoading(false); }
  }, []);
  useFocusEffect(useCallback(() => { void load(); }, [load]));
  const action = async (path: string, body?: object) => {
    if (!trip || busy) return;
    setBusy(true); setError('');
    try {
      await apiRequest(`/driver/deliveries/${trip.id}/${path}`, {method: 'POST', body: JSON.stringify(body ?? {})});
      setOtp(''); setCash(''); await load();
    } catch { await load(); setError('لم تكتمل العملية تحقق من الحالة وأعد المحاولة'); }
    finally { setBusy(false); }
  };
  const sendLocation = async () => {
    setBusy(true);setError('');
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (!permission.granted) {setError('لم يتم السماح بإرسال الموقع');return;}
      const position = await Location.getCurrentPositionAsync({accuracy:Location.Accuracy.Balanced});
      await apiRequest('/driver/location',{method:'POST',body:JSON.stringify({latitude:position.coords.latitude,longitude:position.coords.longitude})});
    } catch {setError('تعذر إرسال الموقع حاول مجدداً');}
    finally {setBusy(false);}
  };
  return <ThemedView style={styles.container}><SafeAreaView style={{flex:1}}>
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={load}/>}>
      <ThemedText style={styles.title}>التوصيل النشط</ThemedText>
      {error ? <ThemedText style={styles.error}>{error}</ThemedText> : null}
      {!trip ? <ShafaqCard><ThemedText>لا توجد رحلة توصيل نشطة</ThemedText></ShafaqCard> :
        <ShafaqCard><ThemedText style={styles.heading}>{labels[trip.status] || trip.status}</ThemedText>
          <ThemedText>من {trip.pickupAddress}</ThemedText><ThemedText>إلى {trip.dropoffAddress}</ThemedText>
          <ThemedText>أجرة التوصيل {trip.order.deliveryFee} {trip.order.currency}</ThemedText>
          {['ON_THE_WAY','ARRIVING_SOON','OTP_PENDING'].includes(trip.status) && <PrimaryButton title="إرسال موقعي الحالي" disabled={busy} onPress={sendLocation}/>}
          {!['CASH_PENDING','EXCEPTION','DELIVERED','COMPLETED'].includes(trip.status) && <PrimaryButton title="تعذر إكمال التوصيل" disabled={busy} onPress={() => action('exception',{reason:'UNABLE_TO_COMPLETE'})}/>}
          {steps[trip.status] && <PrimaryButton title={steps[trip.status].label} disabled={busy} onPress={() => action('status',{status:steps[trip.status].target})}/>}
          {trip.status === 'HANDOVER_PENDING' && <PrimaryButton title="تأكيد استلام الدواء" disabled={busy} onPress={() => action('pickup')}/>}
          {trip.status === 'ARRIVED_AT_PHARMACY' && <PrimaryButton title="تحديث تأكيد الصيدلية" onPress={load}/>}
          {trip.status === 'OTP_PENDING' && <View>
            <TextInput value={otp} onChangeText={setOtp} maxLength={6} keyboardType="numeric" placeholder="رمز العميل" style={styles.input} />
            <PrimaryButton title="تأكيد التسليم" disabled={busy || !/^\d{6}$/.test(otp)} onPress={() => action('otp/verify', {otp})}/>
          </View>}
          {trip.status === 'CASH_PENDING' && <View>
            <ThemedText>الأجرة المستحقة {trip.cashCollection?.expectedAmount} {trip.order.currency}</ThemedText>
            <TextInput value={cash} onChangeText={setCash} keyboardType="decimal-pad" placeholder="المبلغ المستلم فعلياً" style={styles.input}/>
            <PrimaryButton title="تأكيد الأجرة وإنهاء الرحلة" disabled={busy || !cash.trim() || !Number.isFinite(Number(cash))} onPress={() => action('complete',{receivedAmount:Number(cash)})}/>
            <PrimaryButton title="الإبلاغ عن أجرة غير مكتملة" disabled={busy || !cash.trim() || !Number.isFinite(Number(cash))} onPress={() => action('cash-exception',{receivedAmount:Number(cash)})}/>
          </View>}
        </ShafaqCard>}
    </ScrollView></SafeAreaView></ThemedView>;
}
const styles = StyleSheet.create({
  container: {flex:1, backgroundColor:'#F4FCFE'}, content:{padding:24,gap:16},
  title:{fontSize:24,fontWeight:'900',color:'#16485C',textAlign:'right'}, heading:{fontSize:20,fontWeight:'800',color:'#16485C',marginBottom:12},
  input:{borderWidth:1,borderColor:'#D9EEF4',padding:12,borderRadius:8,marginVertical:12,textAlign:'right'},
  error:{color:'#B42318'},
});
