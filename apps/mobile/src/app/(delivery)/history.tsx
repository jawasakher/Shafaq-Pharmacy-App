import { useState, useCallback, useRef } from 'react';
import { ScrollView, StyleSheet, RefreshControl } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { apiRequest } from '@/services/api-client';

type Trip = { id: string; orderId: string; completedAt: string };
export default function DeliveryHistoryScreen() {
  const [trips,setTrips] = useState<Trip[]>([]);
  const [loading,setLoading] = useState(false);
  const [error,setError] = useState(false);
  const requestId=useRef(0);
  const load = useCallback(async () => {
    const request=++requestId.current;
    setLoading(true); setError(false);
    try { const data=(await apiRequest<{data:Trip[]}>('/driver/history')).data;if(request===requestId.current)setTrips(data); }
    catch { if(request===requestId.current){setTrips([]);setError(true);} } finally {if(request===requestId.current)setLoading(false);}
  },[]);
  useFocusEffect(useCallback(() => {void load();return()=>{++requestId.current;setTrips([]);};},[load]));
  return <ThemedView style={styles.container}><SafeAreaView style={{flex:1}}>
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={load}/>}>
      <ThemedText style={styles.title}>سجل التوصيل</ThemedText>
      <PrimaryButton title={loading?"جاري التحميل":"تحديث سجل التوصيل"} onPress={load} disabled={loading}/>
      {error ? <ThemedText>تعذر تحميل السجل حاول مجدداً</ThemedText> : trips.length === 0 ?
        <ShafaqCard><ThemedText>لا توجد رحلات مكتملة</ThemedText></ShafaqCard> :
        trips.map(trip => <ShafaqCard key={trip.id}><ThemedText>طلب {trip.orderId.slice(0,8)}</ThemedText>
          <ThemedText>{new Date(trip.completedAt).toLocaleString('ar')}</ThemedText></ShafaqCard>)}
    </ScrollView></SafeAreaView></ThemedView>;
}
const styles = StyleSheet.create({container:{flex:1,backgroundColor:'#F4FCFE'},content:{padding:24,gap:16},title:{fontSize:24,fontWeight:'900',color:'#16485C',textAlign:'right'}});
