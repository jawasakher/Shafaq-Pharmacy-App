import { useCallback,useState } from 'react';
import { RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { adminAudit } from '@/services/admin';
import { useAdminResource } from '@/hooks/use-admin-resource';
export default function AdminAuditLogsScreen(){
  const [page,setPage]=useState(1);const load=useCallback((signal:AbortSignal)=>adminAudit(page,signal),[page]);const {value,loading,error,refresh}=useAdminResource(load);
  return <ThemedView style={styles.container}><SafeAreaView style={{flex:1}}><ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh}/>}>
    <ThemedText style={styles.title}>سجل أحداث وتدقيق النظام</ThemedText><ThemedText style={styles.sub}>بيانات الأحداث دون تفاصيل صحية أو رموز تحقق</ThemedText>
    {loading?<ThemedText style={styles.sub}>جارٍ تحميل السجل</ThemedText>:error?<><ThemedText accessibilityRole="alert" style={styles.error}>تعذر تحميل سجل التدقيق</ThemedText><PrimaryButton title="إعادة المحاولة" onPress={refresh}/></>:value?.items.length===0?<ThemedText style={styles.sub}>لا توجد أحداث في هذه الصفحة</ThemedText>:null}
    {value?.items.map(item=><ShafaqCard key={item.id} variant="elevated" style={{gap:8}}><ThemedText style={styles.event}>{item.action}</ThemedText><ThemedText style={styles.sub}>{item.entityType} · {item.entityId?.slice(0,8)||'—'}</ThemedText><ThemedText style={styles.sub}>{item.actor?.name||item.actor?.role||'النظام'} · {new Date(item.createdAt).toLocaleString('ar-SY')}</ThemedText></ShafaqCard>)}
    {value&&<><ThemedText style={styles.sub}>الصفحة {value.pagination.totalPages?value.pagination.page:0} من {value.pagination.totalPages} · {value.pagination.total} حدث</ThemedText><View style={styles.nav}><PrimaryButton title="السابق" disabled={page<=1} onPress={()=>setPage(p=>p-1)}/><PrimaryButton title="التالي" disabled={page>=value.pagination.totalPages} onPress={()=>setPage(p=>p+1)}/></View></>}
  </ScrollView></SafeAreaView></ThemedView>;
}
const styles=StyleSheet.create({container:{flex:1,backgroundColor:'#F4FCFE'},content:{padding:24,gap:12},title:{fontSize:22,fontWeight:'800',color:'#16485C',textAlign:'right'},sub:{fontSize:13,color:'#688795',textAlign:'right'},event:{fontSize:15,fontWeight:'800',color:'#16485C',textAlign:'right'},error:{color:'#A93636',textAlign:'right'},nav:{flexDirection:'row-reverse',gap:12}});
