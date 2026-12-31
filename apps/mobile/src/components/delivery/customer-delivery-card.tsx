import { useCallback, useEffect, useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ThemedText } from '@/components/themed-text';
import { apiRequest } from '@/services/api-client';

const labels: Record<string,string> = {
  SEARCHING_FOR_DRIVER:'البحث عن مندوب', DRIVER_ASSIGNED:'تم تعيين المندوب', GOING_TO_PHARMACY:'المندوب في طريقه للصيدلية',
  ARRIVED_AT_PHARMACY:'وصل إلى الصيدلية', HANDOVER_PENDING:'الدواء جاهز للتسليم للمندوب', PICKED_UP:'تم استلام الدواء',
  ON_THE_WAY:'الدواء في الطريق إليك', ARRIVING_SOON:'المندوب يقترب', OTP_PENDING:'بانتظار رمز التسليم',
  DELIVERED:'تم التسليم', CASH_PENDING:'بانتظار تسوية الأجرة', COMPLETED:'اكتمل الطلب', EXCEPTION:'تحتاج الرحلة إلى مراجعة',
};
type Delivery = {id:string;status:string;updatedAt:string; currentLocations:{latitude:string;longitude:string;recordedAt:string}[]};

export function CustomerDeliveryCard({orderId}:{orderId:string}) {
  const [delivery,setDelivery] = useState<Delivery|null>(null);
  const [error,setError] = useState('');
  const [code,setCode] = useState<{otp:string;expiresAt:string}|null>(null);
  const [busy,setBusy] = useState(false);
  const load = useCallback(async () => {
    try {
      const result = await apiRequest<{data:{delivery:Delivery|null}}>(`/customer-delivery/orders/${encodeURIComponent(orderId)}`);
      setDelivery(result.data.delivery);
      if (result.data.delivery?.status !== 'OTP_PENDING') setCode(null);
      setError('');
    } catch {setError('تعذر تحديث حالة التوصيل');}
  },[orderId]);
  useEffect(() => {void Promise.resolve().then(load);const timer=setInterval(()=>void load(),15000);return()=>clearInterval(timer);},[load]);
  const issue = async () => {
    if (!delivery || busy) return;
    setBusy(true);
    try {
      const result=await apiRequest<{data:{otp:string;expiresAt:string}}>(`/customer-delivery/deliveries/${delivery.id}/otp`,{method:'POST'});
      setCode(result.data);setError('');
    } catch {setError('لم نتمكن من إصدار رمز التسليم حاول لاحقاً');}finally{setBusy(false);}
  };
  if (!delivery && !error) return null;
  return <ShafaqCard><View style={styles.content}>
    <ThemedText style={styles.title}>متابعة المندوب</ThemedText>
    {error ? <ThemedText>{error}</ThemedText>:null}
    {delivery ? <ThemedText>{labels[delivery.status] || delivery.status}</ThemedText>:null}
    {delivery?.status === 'OTP_PENDING' ? <View>
      <ThemedText>أظهر الرمز للمندوب عند استلام الدواء فقط</ThemedText>
      {code && new Date(code.expiresAt)>new Date() ? <ThemedText style={styles.code}>{code.otp}</ThemedText>:null}
      <PrimaryButton title={code ? 'إصدار رمز جديد' : 'إظهار رمز التسليم'} onPress={issue} disabled={busy}/>
    </View>:null}
    <PrimaryButton title="تحديث حالة التوصيل" onPress={load}/>
  </View></ShafaqCard>;
}
export default CustomerDeliveryCard;
const styles=StyleSheet.create({content:{gap:10},title:{fontSize:18,fontWeight:'800',color:'#16485C'},code:{fontSize:26,fontWeight:'900',textAlign:'center',letterSpacing:5}});
