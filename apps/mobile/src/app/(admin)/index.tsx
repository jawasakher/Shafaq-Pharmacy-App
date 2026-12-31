import { RefreshControl, ScrollView, StyleSheet, View, Alert } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { ShafaqCard } from '@/components/ui/shafaq-card';
import { PrimaryButton } from '@/components/ui/primary-button';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { adminMetrics } from '@/services/admin';
import { useAdminResource } from '@/hooks/use-admin-resource';
import { logout } from '@/lib/auth';
export default function AdminDashboardScreen() {
  const {value:metrics,loading,error,refresh}=useAdminResource(adminMetrics);
  const card=(label:string,count:number|undefined)=><ShafaqCard key={label} variant="tinted" style={styles.card}><ThemedText style={styles.number}>{count===undefined?'—':count}</ThemedText><ThemedText style={styles.label}>{label}</ThemedText></ShafaqCard>;
  const exit=async()=>{const result=await logout();router.replace('/');if(!result.revoked)Alert.alert('انتهاء الجلسة','تم مسح الجلسة محلياً وتعذر تأكيد إلغائها على الخادم');};
  return <ThemedView style={styles.container}><SafeAreaView style={{flex:1}}><ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={loading} onRefresh={refresh}/>}>
    <ThemedText style={styles.title}>لوحة إدارة شفق</ThemedText><ThemedText style={styles.subtitle}>مؤشرات مستمدة من الخادم</ThemedText>
    {loading?<ThemedText style={styles.subtitle}>جارٍ تحميل المؤشرات</ThemedText>:error?<><ThemedText accessibilityRole="alert" style={styles.error}>تعذر تحميل المؤشرات لا يمكن اعتبار البيانات صفراً</ThemedText><PrimaryButton title="إعادة المحاولة" onPress={refresh}/></>:null}
    {metrics&&<><ThemedText style={styles.heading}>المستخدمون حسب الدور</ThemedText><View style={styles.grid}>{[['العملاء','CUSTOMER'],['مالكو الصيدليات','OWNER'],['الصيادلة','PHARMACIST'],['السائقون','DRIVER'],['المشرفون','ADMIN']].map(([label,key])=>card(label,metrics.usersByRole[key]??0))}</View>
    <ThemedText style={styles.heading}>المؤشرات التشغيلية</ThemedText><View style={styles.grid}>{card('صيدليات بانتظار الاعتماد',metrics.pharmaciesByApproval.PENDING_APPROVAL??0)}{card('السائقون المتاحون',metrics.driversByAvailability.AVAILABLE??0)}{card('استشارات تنتظر الإسناد',metrics.consultationsByStatus.REQUESTED??0)}{card('إجمالي الطلبات',Object.values(metrics.ordersByStatus).reduce((a,b)=>a+b,0))}</View></>}
    <PrimaryButton title="تسجيل الخروج من الإدارة" onPress={()=>void exit()}/>
  </ScrollView></SafeAreaView></ThemedView>;
}
const styles=StyleSheet.create({container:{flex:1,backgroundColor:'#F4FCFE'},content:{padding:24,gap:16},title:{fontSize:24,fontWeight:'800',color:'#16485C',textAlign:'right'},subtitle:{fontSize:14,color:'#688795',textAlign:'right'},heading:{fontWeight:'800',fontSize:17,color:'#16485C',textAlign:'right'},grid:{flexDirection:'row-reverse',flexWrap:'wrap',gap:12},card:{width:'46%',alignItems:'center',gap:8},number:{fontSize:24,fontWeight:'800',color:'#16485C'},label:{fontSize:13,color:'#688795',textAlign:'center'},error:{color:'#A93636',textAlign:'right'}});
